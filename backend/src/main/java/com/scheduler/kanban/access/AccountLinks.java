package com.scheduler.kanban.access;

import static com.scheduler.kanban.api.ApiProblem.forbidden;
import static com.scheduler.kanban.api.ApiProblem.invalid;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.util.Base64;
import java.util.HexFormat;
import java.util.Locale;
import java.util.Optional;
import java.util.UUID;

import com.scheduler.kanban.access.AccessPolicy.BoardRole;
import com.scheduler.kanban.access.AccessPolicy.WorkspaceRole;
import com.scheduler.kanban.api.ApiProblem;
import com.scheduler.kanban.notification.Outbox;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
class AccountLinks {

    private final JdbcClient jdbc;
    private final AccessPolicy policy;
    private final Directory directory;
    private final PasswordEncoder passwords;
    private final Outbox outbox;
    private final SecureRandom random = new SecureRandom();

    AccountLinks(JdbcClient jdbc, AccessPolicy policy, Directory directory, PasswordEncoder passwords, Outbox outbox) {
        this.jdbc = jdbc;
        this.policy = policy;
        this.directory = directory;
        this.passwords = passwords;
        this.outbox = outbox;
    }

    @Transactional
    Link issueInvitation(UUID actor, UUID workspace, String email, WorkspaceRole workspaceRole,
            UUID board, BoardRole boardRole, boolean ownerLink) {
        if ((board == null) != (boardRole == null) || (workspaceRole == null && board == null)
                || workspaceRole == WorkspaceRole.OWNER) {
            throw invalid("INVALID_GRANT", "Choose a workspace role, a board and board role, or both.");
        }
        policy.lockWorkspace(workspace);
        if (ownerLink && policy.workspace(actor, workspace) != WorkspaceRole.OWNER) throw forbidden();
        verifyIssuer(actor, workspace, workspaceRole, board);
        if (workspaceRole == null) {
            directory.activeWorkspaceMember(workspace, email);
        } else if (!email.contains("@") && !jdbc.sql("""
                SELECT EXISTS (SELECT 1 FROM users WHERE email_normalized = :login AND status = 'ACTIVE')
                """).param("login", email).query(Boolean.class).single()) {
            throw invalid("INVITE_USERNAME_UNAVAILABLE", "That username does not belong to an active Scheduler account.");
        }
        String token = newToken();
        jdbc.sql("""
                INSERT INTO invitations (id, token_digest, email_normalized, workspace_id, workspace_role,
                    board_id, board_role, issued_by, expires_at)
                VALUES (:id, :digest, :email, :workspace, :workspaceRole,
                    :board, :boardRole, :actor, CURRENT_TIMESTAMP + INTERVAL '24 hours')
                """).param("id", UUID.randomUUID()).param("digest", digest(token)).param("email", email)
                .param("workspace", workspace).param("workspaceRole", workspaceRole == null ? null : workspaceRole.name())
                .param("board", board).param("boardRole", boardRole == null ? null : boardRole.name())
                .param("actor", actor).update();
        return new Link(email, token);
    }

    @Transactional
    void acceptInvitation(String token, String password, AccountPrincipal actor) {
        String digest = digest(token);
        UUID workspace = jdbc.sql("SELECT workspace_id FROM invitations WHERE token_digest = :digest")
                .param("digest", digest).query(UUID.class).optional().orElseThrow(AccountLinks::invalidLink);
        policy.lockWorkspace(workspace);
        Invitation invite = jdbc.sql("""
                SELECT email_normalized AS email, workspace_role, board_id, board_role, issued_by
                FROM invitations WHERE token_digest = :digest AND consumed_at IS NULL AND expires_at > clock_timestamp()
                """).param("digest", digest).query(Invitation.class).optional().orElseThrow(AccountLinks::invalidLink);
        verifyIssuer(invite.issuedBy(), workspace, invite.workspaceRole(), invite.boardId());

        if (actor != null && !invite.email().equals(actor.getUsername())) {
            throw new ApiProblem(HttpStatus.FORBIDDEN, "INVITATION_ACCOUNT_MISMATCH", "Switch to the account that received this invitation.");
        }
        Optional<UUID> existing = jdbc.sql("SELECT id FROM users WHERE email_normalized = :email")
                .param("email", invite.email()).query(UUID.class).optional();
        UUID member;
        if (existing.isPresent()) {
            member = existing.get();
            if (actor == null || !actor.id().equals(member)) {
                throw signInToAccept();
            }
        } else {
            if (invite.workspaceRole() == null || !invite.email().contains("@")) {
                throw invalidLink();
            }
            member = jdbc.sql("""
                    INSERT INTO users (id, email_normalized, password_hash) VALUES (:id, :email, :hash)
                    ON CONFLICT (email_normalized) DO NOTHING RETURNING id
                    """).param("id", UUID.randomUUID()).param("email", invite.email())
                    .param("hash", passwords.encode(requirePassword(password)))
                    .query(UUID.class).optional().orElseThrow(AccountLinks::signInToAccept);
        }

        int granted = 0;
        if (invite.workspaceRole() != null) {
            granted = jdbc.sql("""
                    INSERT INTO workspace_memberships (workspace_id, user_id, role)
                    VALUES (:workspace, :member, :role) ON CONFLICT DO NOTHING
                    """).param("workspace", workspace).param("member", member)
                    .param("role", invite.workspaceRole().name()).update();
            if (granted != 0) outbox.workspaceAdmins(invite.issuedBy(), workspace, "WORKSPACE_MEMBERSHIP_CHANGED");
        }
        policy.workspace(member, workspace);
        if (invite.boardRole() != null && directory.addBoardGrant(workspace, invite.boardId(), member, invite.boardRole()) != 0) {
            granted++;
            outbox.board(invite.issuedBy(), invite.boardId(), invite.boardId(), "BOARD_MEMBERSHIP_CHANGED");
        }
        if (granted != 0) outbox.accountAccess(invite.issuedBy(), member);
        jdbc.sql("UPDATE invitations SET consumed_at = clock_timestamp() WHERE token_digest = :digest")
                .param("digest", digest).update();
    }

    @Transactional
    Optional<Link> issueReset(String email) {
        Optional<UUID> member = jdbc.sql("""
                SELECT id FROM users WHERE email_normalized = :email AND status = 'ACTIVE' FOR UPDATE
                """).param("email", email).query(UUID.class).optional();
        if (member.isEmpty()) {
            return Optional.empty();
        }
        String token = newToken();
        jdbc.sql("""
                INSERT INTO password_reset_tokens (id, user_id, token_digest, expires_at)
                VALUES (:id, :user, :digest, CURRENT_TIMESTAMP + INTERVAL '30 minutes')
                """).param("id", UUID.randomUUID()).param("user", member.get()).param("digest", digest(token)).update();
        return Optional.of(new Link(email, token));
    }

    @Transactional
    void resetPassword(String token, String password) {
        String digest = digest(token);
        UUID member = jdbc.sql("SELECT user_id FROM password_reset_tokens WHERE token_digest = :digest")
                .param("digest", digest).query(UUID.class).optional().orElseThrow(AccountLinks::invalidLink);
        String newHash = passwords.encode(requirePassword(password));
        String email = jdbc.sql("""
                SELECT email_normalized FROM users WHERE id = :user AND status = 'ACTIVE' FOR UPDATE
                """).param("user", member).query(String.class).optional().orElseThrow(AccountLinks::invalidLink);
        boolean valid = jdbc.sql("""
                SELECT EXISTS (SELECT 1 FROM password_reset_tokens WHERE user_id = :user
                    AND token_digest = :digest AND consumed_at IS NULL AND expires_at > clock_timestamp())
                """).param("digest", digest).param("user", member).query(Boolean.class).single();
        if (!valid) {
            throw invalidLink();
        }
        jdbc.sql("UPDATE users SET password_hash = :hash, session_version = session_version + 1 WHERE id = :user")
                .param("hash", newHash).param("user", member).update();
        jdbc.sql("""
                UPDATE password_reset_tokens SET consumed_at = clock_timestamp()
                WHERE user_id = :user AND consumed_at IS NULL
                """).param("user", member).update();
        revokeSessions(email);
    }

    @Transactional
    String replaceRecoveryCode(AccountPrincipal actor, String currentPassword) {
        if (actor.getUsername().contains("@")) {
            throw invalid("RECOVERY_CODE_UNAVAILABLE", "This account uses email password recovery.");
        }
        String passwordHash = jdbc.sql("""
                SELECT password_hash FROM users WHERE id = :actor AND status = 'ACTIVE'
                  AND session_version = :version FOR UPDATE
                """).param("actor", actor.id()).param("version", actor.sessionVersion())
                .query(String.class).optional().orElseThrow(() -> forbidden());
        if (currentPassword.getBytes(StandardCharsets.UTF_8).length > 72 || !passwords.matches(currentPassword, passwordHash)) {
            throw invalid("INCORRECT_CURRENT_PASSWORD", "The current password is incorrect.");
        }
        String code = newToken();
        jdbc.sql("UPDATE users SET recovery_code_digest = :digest WHERE id = :actor")
                .param("digest", digest(code)).param("actor", actor.id()).update();
        return code;
    }

    @Transactional
    String recoverUsername(String username, String code, String password) {
        String newHash = passwords.encode(requirePassword(password));
        String replacement = newToken();
        int changed = jdbc.sql("""
                UPDATE users SET password_hash = :hash, recovery_code_digest = :replacement,
                    session_version = session_version + 1
                WHERE email_normalized = :username AND status = 'ACTIVE' AND recovery_code_digest = :existing
                """).param("hash", newHash).param("replacement", digest(replacement))
                .param("username", username).param("existing", digest(code)).update();
        if (changed != 1) {
            throw invalid("RECOVERY_CODE_INVALID", "The username or recovery code is incorrect, or the code has already been used.");
        }
        revokeSessions(username);
        return replacement;
    }

    private void revokeSessions(String login) {
        jdbc.sql("DELETE FROM spring_session WHERE principal_name = :login").param("login", login).update();
    }

    private void verifyIssuer(UUID actor, UUID workspace, WorkspaceRole role, UUID board) {
        if (role != null && policy.workspaceAdmin(actor, workspace) != WorkspaceRole.OWNER
                && role == WorkspaceRole.ADMIN) {
            throw forbidden();
        }
        if (board != null && !workspace.equals(policy.boardAdmin(actor, board).workspaceId())) {
            throw forbidden();
        }
    }

    static String normalizeLogin(String login) {
        return login.strip().toLowerCase(Locale.ROOT);
    }

    static String requirePassword(String password) {
        if (password == null || password.codePointCount(0, password.length()) < 12
                || password.getBytes(StandardCharsets.UTF_8).length > 72) {
            throw invalid("INVALID_PASSWORD", "Use a password of at least 12 characters and at most 72 UTF-8 bytes.");
        }
        return password;
    }

    static String digest(String token) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256")
                    .digest(token.getBytes(StandardCharsets.US_ASCII)));
        } catch (NoSuchAlgorithmException unavailable) {
            throw new IllegalStateException("SHA-256 is unavailable", unavailable);
        }
    }

    String newToken() {
        byte[] bytes = new byte[32];
        random.nextBytes(bytes);
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
    }

    private static ApiProblem invalidLink() {
        return invalid("LINK_UNAVAILABLE", "This link has expired, was already used, or is invalid. Request a new link.");
    }

    private static ApiProblem signInToAccept() {
        return new ApiProblem(HttpStatus.UNAUTHORIZED, "INVITED_ACCOUNT_REQUIRED", "Sign in with the invited email, then accept the invitation.");
    }

    record Link(String email, String token) {}

    private record Invitation(String email, WorkspaceRole workspaceRole, UUID boardId, BoardRole boardRole, UUID issuedBy) {}
}
