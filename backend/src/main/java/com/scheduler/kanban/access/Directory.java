package com.scheduler.kanban.access;

import static com.scheduler.kanban.api.ApiProblem.conflict;
import static com.scheduler.kanban.api.ApiProblem.forbidden;
import static com.scheduler.kanban.api.ApiProblem.invalid;
import static com.scheduler.kanban.api.ApiProblem.missing;

import java.time.DateTimeException;
import java.time.ZoneId;
import java.util.List;
import java.util.UUID;

import com.scheduler.kanban.access.AccessPolicy.BoardRole;
import com.scheduler.kanban.access.AccessPolicy.MembershipStatus;
import com.scheduler.kanban.access.AccessPolicy.WorkspaceRole;
import com.scheduler.kanban.board.BoardActivity;
import com.scheduler.kanban.notification.Outbox;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

@Service
@Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
class Directory {

    private final JdbcClient jdbc;
    private final AccessPolicy policy;
    private final BoardActivity activity;
    private final Outbox outbox;

    Directory(JdbcClient jdbc, AccessPolicy policy, BoardActivity activity, Outbox outbox) {
        this.jdbc = jdbc;
        this.policy = policy;
        this.activity = activity;
        this.outbox = outbox;
    }

    List<WorkspaceView> workspaces(UUID actor) {
        return jdbc.sql("""
                SELECT w.id, w.name, w.time_zone, wm.role FROM workspaces w
                JOIN workspace_memberships wm ON wm.workspace_id = w.id
                JOIN users u ON u.id = wm.user_id AND u.status = 'ACTIVE'
                WHERE wm.user_id = :actor AND wm.status = 'ACTIVE' AND w.archived_at IS NULL
                ORDER BY w.name, w.id
                """).param("actor", actor).query(WorkspaceView.class).list();
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    WorkspaceView createWorkspace(UUID actor, UUID workspace, String name, String timeZone) {
        jdbc.sql("""
                SELECT wm.workspace_id FROM workspace_memberships wm
                JOIN users u ON u.id = wm.user_id AND u.status = 'ACTIVE'
                JOIN workspaces w ON w.id = wm.workspace_id AND w.archived_at IS NULL
                WHERE wm.user_id = :actor AND wm.role = 'OWNER' AND wm.status = 'ACTIVE'
                ORDER BY wm.workspace_id LIMIT 1 FOR SHARE OF wm
                """).param("actor", actor).query(UUID.class).optional().orElseThrow(() -> forbidden());
        String zone = workspaceZone(timeZone);
        if (!insertWorkspace(workspace, name, zone)) {
            boolean same = jdbc.sql("""
                    SELECT EXISTS (SELECT 1 FROM workspaces w JOIN active_workspace_members wm ON wm.workspace_id = w.id
                    WHERE w.id = :workspace AND w.name = :name AND w.time_zone = :zone
                      AND wm.user_id = :actor AND wm.role = 'OWNER')
                    """).param("workspace", workspace).param("name", name).param("zone", zone)
                    .param("actor", actor).query(Boolean.class).single();
            if (!same) throw conflict("WORKSPACE_ID_CONFLICT", "This workspace could not be created with that request.");
        } else {
            addWorkspaceOwner(workspace, actor);
            outbox.accountAccess(actor, actor);
        }
        return new WorkspaceView(workspace, name, zone, WorkspaceRole.OWNER);
    }

    @Transactional
    void createInitialWorkspace(UUID owner, String name, String timeZone) {
        UUID workspace = UUID.randomUUID();
        if (!insertWorkspace(workspace, name, workspaceZone(timeZone))) {
            throw conflict("WORKSPACE_ID_CONFLICT", "Try creating your account again.");
        }
        addWorkspaceOwner(workspace, owner);
    }

    private static String workspaceZone(String timeZone) {
        try {
            return ZoneId.of(timeZone).getId();
        } catch (DateTimeException exception) {
            throw invalid("INVALID_TIME_ZONE", "Enter a valid time zone, such as UTC or Asia/Kolkata.");
        }
    }

    private boolean insertWorkspace(UUID workspace, String name, String zone) {
        return jdbc.sql("""
                INSERT INTO workspaces (id, name, time_zone) VALUES (:workspace, :name, :zone)
                ON CONFLICT (id) DO NOTHING
                """).param("workspace", workspace).param("name", name).param("zone", zone).update() == 1;
    }

    private void addWorkspaceOwner(UUID workspace, UUID actor) {
        jdbc.sql("""
                INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES (:workspace, :actor, 'OWNER')
                """).param("workspace", workspace).param("actor", actor).update();
    }

    List<BoardView> boards(UUID actor, UUID workspace) {
        WorkspaceRole role = policy.workspace(actor, workspace);
        return jdbc.sql("""
                SELECT b.id, b.title, b.workspace_id, bm.user_id IS NOT NULL AS can_read,
                    COALESCE(bm.role IN ('ADMIN', 'MEMBER') AND :mayWrite, false) AS can_write,
                    COALESCE(bm.role = 'ADMIN' AND :mayWrite, false) AS can_manage_members
                FROM boards b
                LEFT JOIN board_memberships bm ON bm.board_id = b.id
                    AND bm.user_id = :actor AND bm.status = 'ACTIVE'
                WHERE b.workspace_id = :workspace AND b.archived_at IS NULL
                    AND (:canSeeMetadata OR bm.user_id IS NOT NULL)
                ORDER BY b.position, b.id
                """).param("actor", actor).param("workspace", workspace)
                .param("mayWrite", role != WorkspaceRole.VIEWER).param("canSeeMetadata", role.managesWorkspace())
                .query(BoardView.class).list();
    }

    BoardView board(UUID actor, UUID board) {
        AccessPolicy.BoardAccess access = policy.board(actor, board);
        return jdbc.sql("SELECT title FROM boards WHERE id = :board").param("board", board)
                .query(String.class).optional()
                .map(title -> new BoardView(board, title, access.workspaceId(), true, access.writesBoard(), access.managesBoard()))
                .orElseThrow(() -> missing());
    }

    @Transactional
    BoardView createBoard(UUID actor, UUID workspace, String title) {
        policy.lockWorkspace(workspace);
        policy.workspaceAdmin(actor, workspace);
        UUID board = UUID.randomUUID();
        jdbc.sql("""
                INSERT INTO boards (id, workspace_id, title, position)
                SELECT :board, :workspace, :title, COALESCE(MAX(position) + 1, 0)
                FROM boards WHERE workspace_id = :workspace AND archived_at IS NULL
                """)
                .param("board", board).param("workspace", workspace).param("title", title).update();
        jdbc.sql("SELECT add_default_board_columns(:board)").param("board", board).query().singleRow();
        addBoardGrant(workspace, board, actor, BoardRole.ADMIN);
        activity.record(actor, board, null, "BOARD_CREATED", "Created the board");
        outbox.workspaceAdmins(actor, workspace, "BOARD_DIRECTORY_CHANGED");
        return new BoardView(board, title, workspace, true, true, true);
    }

    List<WorkspaceMember> workspaceMembers(UUID actor, UUID workspace) {
        policy.workspaceAdmin(actor, workspace);
        return jdbc.sql("""
                SELECT u.id AS user_id, u.email_normalized AS email, wm.role, wm.status
                FROM workspace_memberships wm JOIN users u ON u.id = wm.user_id
                WHERE wm.workspace_id = :workspace ORDER BY u.email_normalized
                """).param("workspace", workspace).query(WorkspaceMember.class).list();
    }

    List<BoardMember> boardMembers(UUID actor, UUID board) {
        policy.boardAdmin(actor, board);
        return jdbc.sql("""
                SELECT u.id AS user_id, u.email_normalized AS email, bm.role, bm.status,
                    wm.status = 'ACTIVE' AND u.status = 'ACTIVE' AS workspace_active,
                    wm.role AS workspace_role
                FROM board_memberships bm JOIN users u ON u.id = bm.user_id
                JOIN workspace_memberships wm ON wm.workspace_id = bm.workspace_id AND wm.user_id = bm.user_id
                WHERE bm.board_id = :board ORDER BY u.email_normalized
                """).param("board", board).query(BoardMember.class).list();
    }

    @Transactional
    void changeWorkspaceMember(UUID actor, UUID workspace, UUID member, WorkspaceRole role, MembershipStatus status,
            WorkspaceRole expectedRole, MembershipStatus expectedStatus) {
        policy.lockWorkspace(workspace);
        WorkspaceRole actorRole = policy.workspaceAdmin(actor, workspace);
        MemberState saved = jdbc.sql("""
                SELECT role, status FROM workspace_memberships WHERE workspace_id = :workspace AND user_id = :member
                """).param("workspace", workspace).param("member", member).query(MemberState.class)
                .optional().orElseThrow(() -> missing());
        WorkspaceRole current = WorkspaceRole.valueOf(saved.role());
        if (current == WorkspaceRole.OWNER || role == WorkspaceRole.OWNER
                || (actorRole != WorkspaceRole.OWNER && (current == WorkspaceRole.ADMIN || role == WorkspaceRole.ADMIN))) {
            throw forbidden();
        }
        requireMemberState(saved, expectedRole, expectedStatus);
        if (status == MembershipStatus.SUSPENDED || role == WorkspaceRole.VIEWER) {
            preserveBoardAdmins(workspace, null, member);
        }
        updateWorkspaceMembership(workspace, member, role, status);
        outbox.accountAccess(actor, member);
        outbox.workspaceAdmins(actor, workspace, "WORKSPACE_MEMBERSHIP_CHANGED");
    }

    @Transactional
    void transferOwnership(UUID actor, UUID workspace, UUID successor) {
        policy.lockWorkspace(workspace);
        if (policy.workspace(actor, workspace) != WorkspaceRole.OWNER) {
            throw forbidden();
        }
        if (actor.equals(successor)) {
            throw conflict("ALREADY_OWNER", "Choose another active workspace member.");
        }
        policy.workspace(successor, workspace);
        updateWorkspaceMembership(workspace, actor, WorkspaceRole.ADMIN, MembershipStatus.ACTIVE);
        updateWorkspaceMembership(workspace, successor, WorkspaceRole.OWNER, MembershipStatus.ACTIVE);
        outbox.accountAccess(actor, actor);
        outbox.accountAccess(actor, successor);
        outbox.workspaceAdmins(actor, workspace, "WORKSPACE_MEMBERSHIP_CHANGED");
    }

    @Transactional
    void grantBoardMembership(UUID actor, UUID board, String email, BoardRole role) {
        UUID workspace = policy.boardWorkspace(board);
        policy.lockWorkspace(workspace);
        policy.boardAdmin(actor, board);
        UUID member = activeWorkspaceMember(workspace, email);
        if (addBoardGrant(workspace, board, member, role) == 0) {
            throw conflict("MEMBERSHIP_EXISTS", "This person already has a board membership. Update the existing membership.");
        }
        outbox.accountAccess(actor, member);
        outbox.board(actor, board, board, "BOARD_MEMBERSHIP_CHANGED");
    }

    @Transactional
    void changeBoardMember(UUID actor, UUID board, UUID member, BoardRole role, MembershipStatus status,
            BoardRole expectedRole, MembershipStatus expectedStatus) {
        UUID workspace = policy.boardWorkspace(board);
        policy.lockWorkspace(workspace);
        policy.boardAdmin(actor, board);
        if (expectedRole != null || expectedStatus != null) {
            MemberState saved = jdbc.sql("""
                    SELECT role, status FROM board_memberships WHERE board_id = :board AND user_id = :member
                    """).param("board", board).param("member", member).query(MemberState.class)
                    .optional().orElseThrow(() -> missing());
            requireMemberState(saved, expectedRole, expectedStatus);
        }
        if (status == MembershipStatus.SUSPENDED || role != BoardRole.ADMIN) {
            preserveBoardAdmins(workspace, board, member);
        }
        int changed = jdbc.sql("""
                UPDATE board_memberships SET role = :role, status = :status
                WHERE board_id = :board AND user_id = :member
                """).param("role", role.name()).param("status", status.name())
                .param("board", board).param("member", member).update();
        if (changed == 0) {
            throw missing();
        }
        outbox.accountAccess(actor, member);
        outbox.board(actor, board, board, "BOARD_MEMBERSHIP_CHANGED");
    }

    private static void requireMemberState(MemberState saved, Enum<?> expectedRole, MembershipStatus expectedStatus) {
        if ((expectedRole != null && !expectedRole.name().equals(saved.role()))
                || (expectedStatus != null && expectedStatus != saved.status())) {
            throw conflict("STALE_MEMBERSHIP", "This membership changed. Review the saved access before applying your edits.");
        }
    }

    UUID activeWorkspaceMember(UUID workspace, String email) {
        return jdbc.sql("""
                SELECT u.id FROM users u JOIN workspace_memberships wm ON wm.user_id = u.id
                WHERE u.email_normalized = :email AND u.status = 'ACTIVE'
                    AND wm.workspace_id = :workspace AND wm.status = 'ACTIVE'
                """).param("email", email).param("workspace", workspace).query(UUID.class)
                .optional().orElseThrow(() -> invalid("WORKSPACE_MEMBER_REQUIRED",
                        "Board invitations require an active workspace membership. A workspace admin can invite this person and include this board."));
    }

    int addBoardGrant(UUID workspace, UUID board, UUID member, BoardRole role) {
        return jdbc.sql("""
                INSERT INTO board_memberships (workspace_id, board_id, user_id, role)
                VALUES (:workspace, :board, :member, :role) ON CONFLICT DO NOTHING
                """).param("workspace", workspace).param("board", board)
                .param("member", member).param("role", role.name()).update();
    }

    private void updateWorkspaceMembership(UUID workspace, UUID member, WorkspaceRole role, MembershipStatus status) {
        jdbc.sql("""
                UPDATE workspace_memberships SET role = :role, status = :status
                WHERE workspace_id = :workspace AND user_id = :member
                """).param("workspace", workspace).param("member", member)
                .param("role", role.name()).param("status", status.name()).update();
    }

    private void preserveBoardAdmins(UUID workspace, UUID board, UUID member) {
        boolean orphaned = jdbc.sql("""
                SELECT EXISTS (
                    SELECT 1 FROM boards b JOIN board_memberships bm ON bm.board_id = b.id
                    JOIN workspace_memberships wm ON wm.workspace_id = b.workspace_id AND wm.user_id = bm.user_id
                    JOIN users current_admin ON current_admin.id = bm.user_id AND current_admin.status = 'ACTIVE'
                    WHERE b.workspace_id = :workspace AND b.archived_at IS NULL
                        AND (CAST(:board AS uuid) IS NULL OR b.id = :board)
                        AND bm.user_id = :member AND bm.role = 'ADMIN' AND bm.status = 'ACTIVE'
                        AND wm.status = 'ACTIVE' AND wm.role <> 'VIEWER'
                        AND NOT EXISTS (
                            SELECT 1 FROM board_memberships other
                            JOIN workspace_memberships ow ON ow.workspace_id = b.workspace_id AND ow.user_id = other.user_id
                            JOIN users successor ON successor.id = other.user_id AND successor.status = 'ACTIVE'
                            WHERE other.board_id = b.id AND other.user_id <> :member
                                AND other.role = 'ADMIN' AND other.status = 'ACTIVE'
                                AND ow.status = 'ACTIVE' AND ow.role <> 'VIEWER'
                        )
                )
                """).param("workspace", workspace).param("board", board).param("member", member)
                .query(Boolean.class).single();
        if (orphaned) {
            throw conflict("LAST_BOARD_ADMIN", "Appoint another eligible board admin before changing this membership.");
        }
    }

    record WorkspaceView(UUID id, String name, String timeZone, WorkspaceRole role) {}
    record BoardView(UUID id, String title, UUID workspaceId, boolean canRead, boolean canWrite, boolean canManageMembers) {}
    record WorkspaceMember(UUID userId, String email, WorkspaceRole role, MembershipStatus status) {}
    record BoardMember(UUID userId, String email, BoardRole role, MembershipStatus status,
            boolean workspaceActive, WorkspaceRole workspaceRole) {}
    private record MemberState(String role, MembershipStatus status) {}
}
