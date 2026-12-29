package com.scheduler.kanban.notification;

import static com.scheduler.kanban.api.ApiProblem.invalid;
import static com.scheduler.kanban.api.ApiProblem.missing;

import java.time.OffsetDateTime;
import java.util.List;
import java.util.UUID;

import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

@Service
class NotificationInbox {
    private static final int PAGE_SIZE = 25;
    private final JdbcClient jdbc;

    NotificationInbox(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    Inbox list(UUID account, OffsetDateTime beforeAt, UUID beforeId) {
        if ((beforeAt == null) != (beforeId == null)) throw invalid("INVALID_CURSOR", "Supply both cursor fields or neither.");
        List<Entry> entries = jdbc.sql("""
                SELECT e.id, e.event_type, n.created_at, n.read_at,
                    COALESCE(e.workspace_id, b.workspace_id, h.workspace_id) AS workspace_id, e.board_id, e.handoff_id,
                    COALESCE(c.title, b.title, h.title, w.name) AS title, c.id AS card_id
                FROM notifications n
                JOIN outbox_audience_members a ON a.event_id = n.event_id AND a.recipient_id = n.recipient_id
                JOIN outbox_events e ON e.id = n.event_id
                LEFT JOIN boards b ON b.id = e.board_id
                LEFT JOIN cards c ON c.board_id = e.board_id AND c.id = e.resource_id AND c.archived_at IS NULL
                    AND b.archived_at IS NULL
                    AND e.event_type IN ('CARD_CREATED', 'CARD_UPDATED', 'CARD_MOVED', 'CARD_REQUIREMENTS_CHANGED',
                        'CARD_ATTACHMENT_ADDED', 'COMMENT_ADDED', 'GATE_ATTACHED', 'GATE_REPLACED', 'GATE_WAIVED')
                LEFT JOIN handoffs h ON h.id = e.handoff_id
                LEFT JOIN workspaces w ON w.id = e.workspace_id
                WHERE n.recipient_id = :account
                    AND (CAST(:beforeAt AS timestamptz) IS NULL OR (n.created_at, n.event_id) < (:beforeAt, :beforeId))
                ORDER BY n.created_at DESC, n.event_id DESC LIMIT :limit
                """).param("account", account).param("beforeAt", beforeAt).param("beforeId", beforeId)
                .param("limit", PAGE_SIZE + 1).query(Entry.class).list();
        long unread = jdbc.sql("""
                SELECT count(*) FROM notifications n
                JOIN outbox_audience_members a ON a.event_id = n.event_id AND a.recipient_id = n.recipient_id
                WHERE n.recipient_id = :account AND n.read_at IS NULL
                """).param("account", account).query(Long.class).single();
        if (entries.size() <= PAGE_SIZE) return new Inbox(entries, null, unread);
        Entry last = entries.get(PAGE_SIZE - 1);
        return new Inbox(entries.subList(0, PAGE_SIZE), new Cursor(last.createdAt(), last.id()), unread);
    }

    void markRead(UUID account, UUID event) {
        int updated = jdbc.sql("""
                UPDATE notifications n SET read_at = COALESCE(read_at, clock_timestamp())
                WHERE n.recipient_id = :account AND n.event_id = :event
                    AND EXISTS (SELECT 1 FROM outbox_audience_members a
                        WHERE a.event_id = n.event_id AND a.recipient_id = n.recipient_id)
                """).param("account", account).param("event", event).update();
        if (updated == 0) throw missing();
    }

    record Inbox(List<Entry> items, Cursor next, long unreadCount) {}
    record Cursor(OffsetDateTime beforeAt, UUID beforeId) {}
    record Entry(UUID id, String eventType, OffsetDateTime createdAt, OffsetDateTime readAt,
            UUID workspaceId, UUID boardId, UUID handoffId, String title, UUID cardId) {}
}
