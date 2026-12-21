package com.scheduler.kanban.handoff;

import static com.scheduler.kanban.api.ApiProblem.conflict;
import static com.scheduler.kanban.api.ApiProblem.forbidden;
import static com.scheduler.kanban.api.ApiProblem.missing;

import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.Collectors;

import com.scheduler.kanban.access.AccessPolicy;
import com.scheduler.kanban.board.BoardActivity;
import com.scheduler.kanban.handoff.HandoffAccess.Row;
import com.scheduler.kanban.handoff.HandoffModel.Side;
import com.scheduler.kanban.handoff.HandoffModel.Status;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.jdbc.support.SqlArrayValue;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

@Service
public class CardGates {
    private static final String BLOCKING = "g.disposition = 'REQUIRED' AND h.status <> 'ACCEPTED'";
    private final JdbcClient jdbc;
    private final AccessPolicy policy;
    private final HandoffAccess access;
    private final BoardActivity activity;

    CardGates(JdbcClient jdbc, AccessPolicy policy, HandoffAccess access, BoardActivity activity) {
        this.jdbc = jdbc;
        this.policy = policy;
        this.access = access;
        this.activity = activity;
    }

    public void requireClear(UUID card) {
        if (blockers(card) > 0) throw conflict("CARD_BLOCKED", "Resolve every required handoff before moving this card to an active or done column or archiving it.");
    }

    public Map<UUID, Summary> summaries(UUID actor, UUID board, List<UUID> cardIds) {
        if (cardIds.isEmpty()) return Map.of();
        return jdbc.sql("""
                SELECT g.card_id, COUNT(*) FILTER (WHERE %1$s) AS blocking_count,
                    (array_agg(h.id ORDER BY (%1$s) DESC, g.created_at, g.id)
                        FILTER (WHERE p.user_id IS NOT NULL AND g.disposition = 'REQUIRED'))[1] AS review_handoff_id
                FROM card_handoff_gates g JOIN handoffs h ON h.id = g.handoff_id
                LEFT JOIN active_handoff_participants p ON p.handoff_id = h.id
                    AND p.side = 'REQUESTER' AND p.user_id = :actor
                WHERE g.board_id = :board AND g.card_id = ANY(:cards)
                GROUP BY g.card_id
                """.formatted(BLOCKING)).param("board", board).param("actor", actor)
                .param("cards", new SqlArrayValue("uuid", cardIds.toArray()))
                .query((row, index) -> Map.entry(row.getObject("card_id", UUID.class),
                        new Summary(row.getInt("blocking_count"), row.getObject("review_handoff_id", UUID.class))))
                .list().stream().collect(Collectors.toMap(Map.Entry::getKey, Map.Entry::getValue));
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    GateList list(UUID actor, UUID card) {
        var local = policy.board(actor, policy.cardBoard(card));
        int blocking = blockers(card);
        if (!local.writesBoard()) return new GateList(blocking, List.of());
        List<Gate> entries = jdbc.sql("""
                SELECT g.id, g.disposition, (%s) AS blocking,
                    (g.disposition = 'REQUIRED' AND h.status = 'CANCELLED') AS cancellation_review,
                    CASE WHEN p.user_id = :actor THEN h.id END AS shared_handoff_id
                FROM card_handoff_gates g JOIN handoffs h ON h.id = g.handoff_id
                LEFT JOIN handoff_participants p ON p.handoff_id = h.id AND p.side = 'REQUESTER'
                WHERE g.card_id = :card AND (:admin OR p.user_id = :actor)
                ORDER BY g.created_at, g.id
                """.formatted(BLOCKING)).param("card", card).param("actor", actor).param("admin", local.managesBoard())
                .query(Gate.class).list();
        return new GateList(blocking, entries);
    }

    @Transactional
    void attach(UUID actor, UUID card, UUID handoff) {
        UUID board = lockCard(card);
        policy.boardWriter(actor, board);
        Row shared = onBoard(handoff, board);
        if (access.sharedSide(actor, shared) != Side.REQUESTER) throw forbidden();
        access.requireOpen(shared);
        insert(actor, card, shared);
        audit(actor, card, board, "GATE_ATTACHED", "Added a required handoff.");
    }

    void attachOnPublish(UUID actor, UUID card, Row draft) {
        insert(actor, card, draft);
        audit(actor, card, draft.sourceBoardId(), "GATE_ATTACHED", "Added a required handoff.");
    }

    @Transactional
    void resolve(UUID actor, UUID card, UUID gate, UUID replacement, String reason) {
        UUID board = lockCard(card);
        policy.boardAdmin(actor, board);
        boolean cancelled = jdbc.sql("""
                SELECT g.disposition = 'REQUIRED' AND h.status = 'CANCELLED'
                FROM card_handoff_gates g JOIN handoffs h ON h.id = g.handoff_id
                WHERE g.id = :gate AND g.card_id = :card
                """).param("gate", gate).param("card", card).query(Boolean.class).optional().orElseThrow(() -> missing());
        if (!cancelled) throw conflict("GATE_NOT_CANCELLED", "Only an unresolved cancelled handoff can be waived or replaced.");
        UUID newGate = null;
        if (replacement != null) {
            Row shared = onBoard(replacement, board);
            access.requireOpen(shared);
            newGate = insert(actor, card, shared);
        }
        boolean waived = newGate == null;
        jdbc.sql("""
                UPDATE card_handoff_gates SET disposition = :disposition, replacement_gate_id = :replacement,
                    resolution_reason = :reason, resolved_by = :actor, resolved_at = clock_timestamp()
                WHERE id = :id
                """).param("disposition", waived ? "WAIVED" : "REPLACED").param("replacement", newGate)
                .param("reason", reason.strip()).param("actor", actor).param("id", gate).update();
        audit(actor, card, board, waived ? "GATE_WAIVED" : "GATE_REPLACED",
                (waived ? "Waived the cancelled handoff. " : "Replaced the cancelled handoff. ") + reason.strip());
    }

    private UUID lockCard(UUID card) {
        UUID board = policy.cardBoard(card);
        policy.lockWorkspace(policy.boardWorkspace(board));
        return board;
    }

    private Row onBoard(UUID handoff, UUID board) {
        Row row = access.find(handoff);
        if (!row.sourceBoardId().equals(board) || row.status() == Status.DRAFT) throw missing();
        return row;
    }

    private UUID insert(UUID actor, UUID card, Row handoff) {
        boolean eligible = jdbc.sql("""
                SELECT c.archived_at IS NULL AND col.category = 'TODO'
                FROM cards c JOIN board_columns col ON col.id = c.column_id
                WHERE c.id = :card AND c.board_id = :board
                """).param("card", card).param("board", handoff.sourceBoardId()).query(Boolean.class)
                .optional().orElseThrow(() -> missing());
        if (!eligible) throw conflict("GATE_CARD_INELIGIBLE", "Choose an unarchived To do card on the requester board.");
        UUID gate = UUID.randomUUID();
        int inserted = jdbc.sql("""
                INSERT INTO card_handoff_gates (id, card_id, board_id, handoff_id, target_board_id, created_by)
                VALUES (:id, :card, :board, :handoff, :target, :actor) ON CONFLICT (card_id, handoff_id) DO NOTHING
                """).param("id", gate).param("card", card).param("board", handoff.sourceBoardId())
                .param("handoff", handoff.id()).param("target", handoff.targetBoardId()).param("actor", actor).update();
        if (inserted == 0) throw conflict("GATE_EXISTS", "This card already has a gate for the handoff.");
        return gate;
    }

    private int blockers(UUID card) {
        return jdbc.sql("""
                SELECT count(*) FROM card_handoff_gates g JOIN handoffs h ON h.id = g.handoff_id
                WHERE g.card_id = :card AND %s
                """.formatted(BLOCKING)).param("card", card).query(Integer.class).single();
    }

    private void audit(UUID actor, UUID card, UUID board, String action, String summary) {
        activity.record(actor, board, card, action, summary);
    }

    record GateList(int blockingCount, List<Gate> gates) {}
    record Gate(UUID id, String disposition, boolean blocking, boolean cancellationReview, UUID sharedHandoffId) {}
    public record Summary(int blockingCount, UUID reviewHandoffId) {}
}
