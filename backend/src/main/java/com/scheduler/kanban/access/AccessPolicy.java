package com.scheduler.kanban.access;

import static com.scheduler.kanban.api.ApiProblem.forbidden;
import static com.scheduler.kanban.api.ApiProblem.missing;

import java.util.UUID;

import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;

@Component
public class AccessPolicy {

    private final JdbcClient jdbc;

    AccessPolicy(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    public WorkspaceRole workspace(UUID actor, UUID workspace) {
        return jdbc.sql("""
                SELECT wm.role FROM workspace_memberships wm
                JOIN workspaces w ON w.id = wm.workspace_id AND w.archived_at IS NULL
                JOIN users u ON u.id = wm.user_id AND u.status = 'ACTIVE'
                WHERE wm.workspace_id = :workspace AND wm.user_id = :actor AND wm.status = 'ACTIVE'
                """).param("workspace", workspace).param("actor", actor)
                .query(WorkspaceRole.class).optional().orElseThrow(() -> missing());
    }

    public WorkspaceRole workspaceAdmin(UUID actor, UUID workspace) {
        WorkspaceRole role = workspace(actor, workspace);
        if (!role.managesWorkspace()) {
            throw forbidden();
        }
        return role;
    }

    public BoardAccess board(UUID actor, UUID board) {
        return jdbc.sql("""
                SELECT b.workspace_id, wm.role AS workspace_role, bm.role AS board_role
                FROM boards b
                JOIN workspaces w ON w.id = b.workspace_id AND w.archived_at IS NULL
                JOIN board_memberships bm ON bm.board_id = b.id AND bm.status = 'ACTIVE'
                JOIN workspace_memberships wm ON wm.workspace_id = b.workspace_id
                    AND wm.user_id = bm.user_id AND wm.status = 'ACTIVE'
                JOIN users u ON u.id = bm.user_id AND u.status = 'ACTIVE'
                WHERE b.id = :board AND b.archived_at IS NULL AND bm.user_id = :actor
                """).param("board", board).param("actor", actor)
                .query((rs, row) -> new BoardAccess(rs.getObject("workspace_id", UUID.class),
                        WorkspaceRole.valueOf(rs.getString("workspace_role")),
                        BoardRole.valueOf(rs.getString("board_role"))))
                .optional().orElseThrow(() -> missing());
    }

    public BoardAccess boardAdmin(UUID actor, UUID board) {
        BoardAccess access = board(actor, board);
        if (!access.managesBoard()) {
            throw forbidden();
        }
        return access;
    }

    public BoardAccess boardWriter(UUID actor, UUID board) {
        BoardAccess access = board(actor, board);
        if (!access.writesBoard()) {
            throw forbidden();
        }
        return access;
    }

    public UUID boardWorkspace(UUID board) {
        return jdbc.sql("SELECT workspace_id FROM boards WHERE id = :board AND archived_at IS NULL")
                .param("board", board).query(UUID.class).optional().orElseThrow(() -> missing());
    }

    public UUID cardBoard(UUID card) {
        return jdbc.sql("SELECT board_id FROM cards WHERE id = :id").param("id", card)
                .query(UUID.class).optional().orElseThrow(() -> missing());
    }

    public void lockWorkspace(UUID workspace) {
        jdbc.sql("SELECT id FROM workspaces WHERE id = :workspace AND archived_at IS NULL FOR UPDATE")
                .param("workspace", workspace).query(UUID.class).optional().orElseThrow(() -> missing());
    }

    public enum WorkspaceRole {
        OWNER, ADMIN, MEMBER, VIEWER;

        public boolean managesWorkspace() {
            return this == OWNER || this == ADMIN;
        }
    }

    public enum BoardRole { ADMIN, MEMBER, VIEWER }

    public enum MembershipStatus { ACTIVE, SUSPENDED }

    public record BoardAccess(UUID workspaceId, WorkspaceRole workspaceRole, BoardRole boardRole) {
        public boolean writesBoard() {
            return workspaceRole != WorkspaceRole.VIEWER && boardRole != BoardRole.VIEWER;
        }

        public boolean managesBoard() {
            return writesBoard() && boardRole == BoardRole.ADMIN;
        }
    }
}
