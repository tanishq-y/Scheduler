package com.scheduler.kanban.handoff;

import static com.scheduler.kanban.api.ApiProblem.conflict;
import static com.scheduler.kanban.api.ApiProblem.missing;

import java.util.UUID;

import com.scheduler.kanban.access.AccessPolicy;
import com.scheduler.kanban.handoff.HandoffModel.Side;
import com.scheduler.kanban.handoff.HandoffModel.Status;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;

@Component
class HandoffAccess {
    private final JdbcClient jdbc;
    private final AccessPolicy policy;
    private final HandoffRoutes routes;

    HandoffAccess(JdbcClient jdbc, AccessPolicy policy, HandoffRoutes routes) {
        this.jdbc = jdbc;
        this.policy = policy;
        this.routes = routes;
    }

    Row find(UUID id) {
        return jdbc.sql("""
                SELECT id, workspace_id, route_id, source_board_id, target_board_id, title, brief,
                    status, version, committed_proposal_id, current_delivery_id
                FROM handoffs WHERE id = :id
                """).param("id", id).query(Row.class).optional().orElseThrow(() -> missing());
    }

    Row lock(UUID id) {
        UUID workspace = jdbc.sql("SELECT workspace_id FROM handoffs WHERE id = :id")
                .param("id", id).query(UUID.class).optional().orElseThrow(() -> missing());
        policy.lockWorkspace(workspace);
        return find(id);
    }

    Side side(UUID actor, Row handoff) {
        Membership member = jdbc.sql("""
                SELECT side, board_id FROM handoff_participants
                WHERE handoff_id = :handoff AND user_id = :actor
                """).param("handoff", handoff.id()).param("actor", actor).query(Membership.class)
                .optional().orElseThrow(() -> missing());
        if (!routes.eligible(member.boardId(), actor)) throw missing();
        return member.side();
    }

    Side sharedSide(UUID actor, Row handoff) {
        if (handoff.status() == Status.DRAFT) throw missing();
        return side(actor, handoff);
    }

    void requireDraft(UUID actor, Row handoff) {
        if (side(actor, handoff) != Side.REQUESTER || handoff.status() != Status.DRAFT) throw missing();
    }

    void requireOpen(Row handoff) {
        if (!handoff.status().open()) throw conflict("HANDOFF_CLOSED", "This handoff is no longer open.");
    }

    void version(Row handoff, long expected) {
        if (handoff.version() != expected) {
            throw conflict("STALE_VERSION", "The handoff changed. Reload it and try again.");
        }
    }

    record Row(UUID id, UUID workspaceId, UUID routeId, UUID sourceBoardId, UUID targetBoardId, String title, String brief,
            Status status, long version, UUID committedProposalId, UUID currentDeliveryId) {}
    private record Membership(Side side, UUID boardId) {}
}
