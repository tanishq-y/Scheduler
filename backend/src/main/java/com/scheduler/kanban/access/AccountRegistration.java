package com.scheduler.kanban.access;

import static com.scheduler.kanban.api.ApiProblem.conflict;

import java.util.UUID;

import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
class AccountRegistration {

    static final String USERNAME = "[A-Za-z][A-Za-z0-9_-]{2,31}";

    private final JdbcClient jdbc;
    private final PasswordEncoder passwords;
    private final Directory directory;
    private final AccountLinks links;

    AccountRegistration(JdbcClient jdbc, PasswordEncoder passwords, Directory directory, AccountLinks links) {
        this.jdbc = jdbc;
        this.passwords = passwords;
        this.directory = directory;
        this.links = links;
    }

    @Transactional
    String register(String username, String password, String workspaceName, String timeZone) {
        String recoveryCode = links.newToken();
        // The existing unique identity column supports both email addresses and usernames without an @ sign.
        UUID account = jdbc.sql("""
                INSERT INTO users (id, email_normalized, password_hash, recovery_code_digest) VALUES (:id, :login, :hash, :digest)
                ON CONFLICT (email_normalized) DO NOTHING RETURNING id
                """).param("id", UUID.randomUUID()).param("login", AccountLinks.normalizeLogin(username))
                .param("hash", passwords.encode(AccountLinks.requirePassword(password)))
                .param("digest", AccountLinks.digest(recoveryCode))
                .query(UUID.class).optional().orElseThrow(() -> conflict("USERNAME_UNAVAILABLE",
                        "That username is already in use. If it belongs to you, sign in."));
        directory.createInitialWorkspace(account, workspaceName, timeZone);
        return recoveryCode;
    }
}
