package com.scheduler.kanban.handoff;

import static com.scheduler.kanban.api.ApiProblem.invalid;

import java.util.List;
import java.util.UUID;
import java.util.function.Function;

import com.scheduler.kanban.access.AccessPolicy;
import com.scheduler.kanban.handoff.HandoffAccess.Row;
import com.scheduler.kanban.handoff.HandoffModel.*;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

@Service
@Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
class HandoffViews {
    private static final int PAGE_SIZE = 25;
    static final String DRAFT_FIELDS = """
            SELECT h.id, h.route_id, r.alias AS route_alias, h.title, h.brief, h.initial_deadline AS deadline,
                h.initial_time_zone AS time_zone, h.initial_reason AS reason, h.version
            FROM handoffs h JOIN handoff_routes r ON r.id = h.route_id
            """;
    private static final String PROPOSAL_FIELDS = """
            SELECT d.id, d.revision, d.proposer_side, u.email_normalized AS proposer,
                d.deadline, d.time_zone, d.reason, d.status, d.proposer_id
            FROM deadline_proposals d JOIN users u ON u.id = d.proposer_id
            WHERE d.handoff_id = :handoff
            """;

    private final JdbcClient jdbc;
    private final AccessPolicy policy;
    private final HandoffAccess access;

    HandoffViews(JdbcClient jdbc, AccessPolicy policy, HandoffAccess access) {
        this.jdbc = jdbc;
        this.policy = policy;
        this.access = access;
    }

    List<Draft> drafts(UUID actor, UUID board) {
        policy.boardWriter(actor, board);
        return jdbc.sql(DRAFT_FIELDS + """
                JOIN handoff_participants p ON p.handoff_id = h.id AND p.side = 'REQUESTER'
                WHERE h.source_board_id = :board AND h.status = 'DRAFT' AND p.user_id = :actor
                ORDER BY h.updated_at DESC, h.id DESC
                """).param("board", board).param("actor", actor).query(Draft.class).list();
    }

    Draft draft(UUID actor, UUID id) {
        access.requireDraft(actor, access.find(id));
        return jdbc.sql(DRAFT_FIELDS + "WHERE h.id = :id").param("id", id).query(Draft.class).single();
    }

    Page<InboxItem> inbox(UUID actor, UUID workspace, InboxGroup group, Cursor cursor) {
        policy.workspace(actor, workspace);
        List<InboxItem> rows = cursor(jdbc.sql("""
                WITH inbox AS (
                    SELECT h.id, h.title, h.status, p.side AS your_side, h.updated_at,
                        proposal.proposer_id,
                        CASE WHEN h.status IN ('ACCEPTED', 'CANCELLED') THEN NULL
                             WHEN proposal.proposer_side = 'REQUESTER' THEN 'FULFILLER'
                             WHEN proposal.proposer_side = 'FULFILLER' THEN 'REQUESTER'
                             WHEN h.status = 'IN_REVIEW' THEN 'REQUESTER'
                             WHEN h.status = 'IN_PROGRESS' THEN 'FULFILLER'
                        END AS next_side,
                        agreed.deadline AS agreed_deadline, agreed.time_zone AS agreed_time_zone,
                        proposal.deadline AS proposed_deadline, proposal.time_zone AS proposed_time_zone
                    FROM handoffs h JOIN active_handoff_participants p ON p.handoff_id = h.id
                    LEFT JOIN deadline_proposals agreed ON agreed.id = h.committed_proposal_id
                    LEFT JOIN deadline_proposals proposal ON proposal.handoff_id = h.id AND proposal.status = 'PENDING'
                    WHERE h.workspace_id = :workspace AND p.user_id = :actor
                        AND (CAST(:beforeAt AS timestamptz) IS NULL OR (h.updated_at, h.id) < (:beforeAt, :beforeId))
                )
                SELECT i.id, i.title, i.status, i.your_side, i.updated_at, u.email_normalized AS next_actor,
                    i.agreed_deadline, i.agreed_time_zone, i.proposed_deadline, i.proposed_time_zone
                FROM inbox i LEFT JOIN handoff_participants p ON p.handoff_id = i.id AND p.side = i.next_side
                LEFT JOIN users u ON u.id = p.user_id
                WHERE CAST(:group AS text) IS NULL OR :group = CASE
                    WHEN i.status IN ('ACCEPTED', 'CANCELLED') THEN 'CLOSED'
                    WHEN (i.next_side IS NULL OR i.next_side = i.your_side) AND i.proposer_id IS DISTINCT FROM :actor
                        THEN 'NEEDS_YOU' ELSE 'WAITING' END
                ORDER BY i.updated_at DESC, i.id DESC LIMIT :limit
                """), cursor).param("workspace", workspace).param("actor", actor)
                .param("group", group == null ? null : group.name()).query(InboxItem.class).list();
        return page(rows, item -> new Cursor(item.updatedAt(), item.id()));
    }

    Shared shared(UUID actor, UUID id) {
        Row handoff = access.find(id);
        Side side = access.sharedSide(actor, handoff);
        List<Participant> participants = jdbc.sql("""
                SELECT p.side, u.email_normalized AS email FROM handoff_participants p JOIN users u ON u.id = p.user_id
                WHERE p.handoff_id = :handoff ORDER BY CASE WHEN p.side = 'REQUESTER' THEN 0 ELSE 1 END
                """).param("handoff", id).query(Participant.class).list();
        Proposal pending = jdbc.sql(PROPOSAL_FIELDS + " AND d.status = 'PENDING'").param("handoff", id)
                .query(Proposal.class).optional().orElse(null);
        Proposal committed = jdbc.sql(PROPOSAL_FIELDS + " AND d.id = :proposal")
                .param("handoff", id).param("proposal", handoff.committedProposalId()).query(Proposal.class).optional().orElse(null);
        Side next = pending == null ? null : pending.proposerSide().opposite();
        boolean canDecide = next == side && !jdbc.sql("""
                SELECT proposer_id FROM deadline_proposals WHERE id = :id
                """).param("id", pending.id()).query(UUID.class).single().equals(actor);
        return new Shared(id, handoff.workspaceId(), handoff.title(), handoff.brief(), handoff.status(), side, next, handoff.version(),
                participants, pending, committed, canDecide);
    }

    List<Recovery> recovery(UUID actor, UUID board) {
        policy.boardAdmin(actor, board);
        return jdbc.sql("""
                SELECT h.id, p.side, h.status, p.user_id, u.email_normalized AS email, h.version
                FROM handoff_participants p JOIN handoffs h ON h.id = p.handoff_id JOIN users u ON u.id = p.user_id
                WHERE p.board_id = :board AND h.status IN ('AWAITING_AGREEMENT', 'IN_PROGRESS', 'IN_REVIEW')
                ORDER BY h.updated_at DESC, h.id DESC
                """).param("board", board).query(Recovery.class).list();
    }

    Page<Event> history(UUID actor, UUID id, Cursor cursor) {
        access.sharedSide(actor, access.find(id));
        List<Event> rows = cursor(jdbc.sql("""
                SELECT event.id, u.email_normalized AS actor, event.action, event.details,
                    d.revision AS proposal_revision, r.revision_number AS delivery_revision, d.deadline, d.time_zone, d.reason, event.created_at
                FROM (
                    SELECT id, actor_id, action, details, proposal_id, delivery_revision_id, created_at
                    FROM handoff_activity WHERE handoff_id = :handoff
                    UNION ALL
                    SELECT id, actor_id, 'MESSAGE_POSTED', body, NULL::uuid, NULL::uuid, created_at
                    FROM handoff_messages WHERE handoff_id = :handoff
                ) event JOIN users u ON u.id = event.actor_id
                LEFT JOIN deadline_proposals d ON d.id = event.proposal_id
                LEFT JOIN delivery_revisions r ON r.id = event.delivery_revision_id
                WHERE (CAST(:beforeAt AS timestamptz) IS NULL OR (event.created_at, event.id) < (:beforeAt, :beforeId))
                ORDER BY event.created_at DESC, event.id DESC LIMIT :limit
                """), cursor).param("handoff", id).query(Event.class).list();
        return page(rows, event -> new Cursor(event.createdAt(), event.id()));
    }

    private JdbcClient.StatementSpec cursor(JdbcClient.StatementSpec query, Cursor cursor) {
        if ((cursor.beforeAt() == null) != (cursor.beforeId() == null)) {
            throw invalid("INVALID_CURSOR", "Supply both cursor fields or neither.");
        }
        return query.param("beforeAt", cursor.beforeAt()).param("beforeId", cursor.beforeId()).param("limit", PAGE_SIZE + 1);
    }

    private <T> Page<T> page(List<T> rows, Function<T, Cursor> cursor) {
        return rows.size() <= PAGE_SIZE ? new Page<>(rows, null)
                : new Page<>(rows.subList(0, PAGE_SIZE), cursor.apply(rows.get(PAGE_SIZE - 1)));
    }
}
