package com.scheduler.kanban.handoff;

import static com.scheduler.kanban.api.ApiProblem.conflict;
import static com.scheduler.kanban.api.ApiProblem.invalid;
import static com.scheduler.kanban.api.ApiProblem.missing;

import java.util.List;
import java.util.UUID;

import com.scheduler.kanban.access.AccessPolicy;
import com.scheduler.kanban.handoff.HandoffModel.*;
import com.scheduler.kanban.notification.Outbox;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

@Service
@Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
class HandoffRoutes {
    private static final String ROUTE_FIELDS = "SELECT id, source_board_id, target_board_id, alias, coordinator_id, enabled, version FROM handoff_routes ";
    private static final String WRITES_BOARD = "board_role IN ('ADMIN', 'MEMBER') AND workspace_role <> 'VIEWER'";
    static final String ELIGIBLE_MEMBERS = """
            FROM active_board_members
            WHERE board_id = :board AND %s
            """.formatted(WRITES_BOARD);

    private final JdbcClient jdbc;
    private final AccessPolicy policy;
    private final Outbox outbox;

    HandoffRoutes(JdbcClient jdbc, AccessPolicy policy, Outbox outbox) {
        this.jdbc = jdbc;
        this.policy = policy;
        this.outbox = outbox;
    }

    List<RouteReadiness> adminRoutes(UUID actor, UUID workspace) {
        policy.workspaceAdmin(actor, workspace);
        return jdbc.sql("""
                SELECT r.id, r.source_board_id, r.target_board_id, r.alias, r.coordinator_id, r.enabled, r.version,
                    source.archived_at IS NULL AS source_active, target.archived_at IS NULL AS target_active,
                    coordinator.email_normalized AS active_coordinator_email
                FROM handoff_routes r
                JOIN boards source ON source.id = r.source_board_id
                JOIN boards target ON target.id = r.target_board_id
                LEFT JOIN active_board_members coordinator ON coordinator.board_id = r.target_board_id
                    AND coordinator.user_id = r.coordinator_id AND %s
                WHERE r.workspace_id = :workspace ORDER BY lower(r.alias), r.id
                """.formatted(WRITES_BOARD)).param("workspace", workspace).query(RouteReadiness.class).list();
    }

    List<RouteAlias> aliases(UUID actor, UUID board) {
        policy.boardWriter(actor, board);
        return jdbc.sql("""
                SELECT r.id, r.alias FROM handoff_routes r
                JOIN boards b ON b.id = r.target_board_id AND b.archived_at IS NULL
                WHERE r.source_board_id = :board AND r.enabled ORDER BY lower(r.alias), r.id
                """).param("board", board).query(RouteAlias.class).list();
    }

    List<Candidate> adminCandidates(UUID actor, UUID workspace, UUID board) {
        policy.workspaceAdmin(actor, workspace);
        if (!workspace.equals(policy.boardWorkspace(board))) throw missing();
        return candidates(board);
    }

    List<Candidate> recoveryCandidates(UUID actor, UUID board) {
        policy.boardAdmin(actor, board);
        return candidates(board);
    }

    @Transactional
    RouteAdmin create(UUID actor, UUID workspace, RouteInput input) {
        policy.lockWorkspace(workspace);
        policy.workspaceAdmin(actor, workspace);
        if (input.sourceBoardId().equals(input.targetBoardId())
                || !inWorkspace(workspace, input.sourceBoardId()) || !inWorkspace(workspace, input.targetBoardId())) {
            throw invalid("INVALID_ROUTE", "Choose two different active boards in this workspace.");
        }
        requireCoordinator(input.targetBoardId(), input.coordinatorId());
        RouteAdmin created = jdbc.sql("""
                INSERT INTO handoff_routes (id, workspace_id, source_board_id, target_board_id, alias, coordinator_id)
                VALUES (:id, :workspace, :source, :target, :alias, :coordinator)
                ON CONFLICT DO NOTHING RETURNING id, source_board_id, target_board_id, alias, coordinator_id, enabled, version
                """).param("id", UUID.randomUUID()).param("workspace", workspace).param("source", input.sourceBoardId())
                .param("target", input.targetBoardId()).param("alias", input.alias().strip())
                .param("coordinator", input.coordinatorId()).query(RouteAdmin.class).optional()
                .orElseThrow(() -> conflict("ROUTE_EXISTS", "This source already has that alias or a route to the destination."));
        routeChanged(actor, workspace, created.sourceBoardId());
        return created;
    }

    @Transactional
    RouteAdmin edit(UUID actor, UUID workspace, UUID route, RouteChange input) {
        policy.lockWorkspace(workspace);
        policy.workspaceAdmin(actor, workspace);
        RouteAdmin current = jdbc.sql(ROUTE_FIELDS + "WHERE id = :route AND workspace_id = :workspace")
                .param("route", route).param("workspace", workspace).query(RouteAdmin.class).optional().orElseThrow(() -> missing());
        if (current.version() != input.expectedVersion()) {
            throw conflict("STALE_VERSION", "The route changed. Reload routes and try again.");
        }
        if (input.enabled() || !current.coordinatorId().equals(input.coordinatorId())) {
            requireCoordinator(current.targetBoardId(), input.coordinatorId());
        }
        if (input.enabled() && !inWorkspace(workspace, current.sourceBoardId())) {
            throw conflict("ROUTE_UNAVAILABLE", "The source board must be active before the route can be enabled.");
        }
        String alias = input.alias().strip();
        if (jdbc.sql("""
                SELECT EXISTS (SELECT 1 FROM handoff_routes WHERE source_board_id = :source
                    AND id <> :route AND lower(alias) = lower(:alias))
                """).param("source", current.sourceBoardId()).param("route", route).param("alias", alias)
                .query(Boolean.class).single()) {
            throw conflict("ROUTE_EXISTS", "This source already has a route with that alias.");
        }
        RouteAdmin updated = jdbc.sql("""
                UPDATE handoff_routes SET alias = :alias, coordinator_id = :coordinator, enabled = :enabled, version = version + 1
                WHERE id = :route RETURNING id, source_board_id, target_board_id, alias, coordinator_id, enabled, version
                """).param("alias", alias).param("coordinator", input.coordinatorId()).param("enabled", input.enabled())
                .param("route", route).query(RouteAdmin.class).single();
        routeChanged(actor, workspace, updated.sourceBoardId());
        return updated;
    }

    private void routeChanged(UUID actor, UUID workspace, UUID source) {
        outbox.board(actor, source, source, "HANDOFF_ROUTES_CHANGED");
        outbox.workspaceAdmins(actor, workspace, "HANDOFF_ROUTES_CHANGED");
    }

    RouteAdmin sourceRoute(UUID board, UUID route) {
        return jdbc.sql(ROUTE_FIELDS + "WHERE id = :route AND source_board_id = :board")
                .param("route", route).param("board", board).query(RouteAdmin.class).optional().orElseThrow(() -> missing());
    }

    boolean eligible(UUID board, UUID user) {
        return jdbc.sql("SELECT EXISTS (SELECT 1 " + ELIGIBLE_MEMBERS + " AND user_id = :user)")
                .param("board", board).param("user", user).query(Boolean.class).single();
    }

    private boolean inWorkspace(UUID workspace, UUID board) {
        return jdbc.sql("SELECT EXISTS (SELECT 1 FROM boards WHERE id = :board AND workspace_id = :workspace AND archived_at IS NULL)")
                .param("board", board).param("workspace", workspace).query(Boolean.class).single();
    }

    private void requireCoordinator(UUID board, UUID user) {
        if (!eligible(board, user)) {
            throw invalid("INELIGIBLE_COORDINATOR", "Choose a receiving coordinator who can write on the destination board.");
        }
    }

    private List<Candidate> candidates(UUID board) {
        return jdbc.sql("SELECT user_id AS id, email_normalized AS email " + ELIGIBLE_MEMBERS + " ORDER BY email")
                .param("board", board).query(Candidate.class).list();
    }
}
