package com.scheduler.kanban.notification;

import java.io.IOException;
import java.time.Duration;
import java.util.HashMap;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

import com.scheduler.kanban.access.AccountPrincipal;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

@Component
class LiveStreams {
    private final JdbcClient jdbc;
    private final Set<Connection> connections = ConcurrentHashMap.newKeySet();

    LiveStreams(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    SseEmitter open(AccountPrincipal account, String sessionId) {
        var emitter = new SseEmitter(Duration.ofMinutes(5).toMillis());
        var connection = new Connection(account.id(), account.sessionVersion(), sessionId, emitter);
        emitter.onCompletion(() -> connections.remove(connection));
        emitter.onTimeout(() -> close(connection));
        emitter.onError(error -> connections.remove(connection));
        connections.add(connection);
        send(connection, SseEmitter.event().comment("connected").reconnectTime(1000));
        return emitter;
    }

    void refresh(UUID event) {
        if (connections.isEmpty()) return;
        Map<UUID, String> scopesByRecipient = new HashMap<>();
        jdbc.sql("""
                SELECT n.recipient_id, CASE
                    WHEN e.recipient_id IS NOT NULL OR e.event_type IN ('BOARD_MEMBERSHIP_CHANGED',
                        'WORKSPACE_MEMBERSHIP_CHANGED') THEN 'access'
                    WHEN e.handoff_id IS NOT NULL AND e.event_type = 'MESSAGE_POSTED' THEN 'message'
                    WHEN e.handoff_id IS NOT NULL OR e.event_type = 'HANDOFF_ROUTES_CHANGED' THEN 'handoff'
                    ELSE 'board'
                END AS scope
                FROM notifications n JOIN outbox_audience_members a
                    ON a.event_id = n.event_id AND a.recipient_id = n.recipient_id
                JOIN outbox_events e ON e.id = n.event_id
                WHERE n.event_id = :id
                """).param("id", event).query(rs -> {
                    scopesByRecipient.put(rs.getObject("recipient_id", UUID.class), rs.getString("scope"));
                });
        for (Connection connection : connections) {
            String scope = scopesByRecipient.get(connection.account());
            if (scope != null && valid(connection, event)) {
                send(connection, SseEmitter.event().name("refresh").id(event.toString()).data(scope));
            }
        }
    }

    @Scheduled(fixedDelay = 5000)
    void heartbeat() {
        for (Connection connection : connections) {
            if (valid(connection, null)) send(connection, SseEmitter.event().comment("heartbeat"));
            else close(connection);
        }
    }

    private boolean valid(Connection connection, UUID event) {
        return jdbc.sql("""
                SELECT EXISTS (
                    SELECT 1 FROM spring_session s JOIN users u ON u.email_normalized = s.principal_name
                    WHERE s.session_id = :session AND s.expiry_time > :now
                        AND u.id = :account AND u.status = 'ACTIVE' AND u.session_version = :version
                        AND (CAST(:event AS uuid) IS NULL OR EXISTS (
                            SELECT 1 FROM outbox_audience_members a WHERE a.event_id = :event AND a.recipient_id = u.id
                        ))
                )
                """).param("session", connection.sessionId()).param("now", System.currentTimeMillis())
                .param("account", connection.account()).param("version", connection.version()).param("event", event)
                .query(Boolean.class).single();
    }

    private void send(Connection connection, SseEmitter.SseEventBuilder frame) {
        try {
            connection.emitter().send(frame);
        } catch (IOException | IllegalStateException closed) {
            close(connection);
        }
    }

    private void close(Connection connection) {
        if (connections.remove(connection)) connection.emitter().complete();
    }

    private record Connection(UUID account, long version, String sessionId, SseEmitter emitter) {}
}
