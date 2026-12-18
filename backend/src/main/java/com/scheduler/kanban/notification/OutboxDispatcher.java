package com.scheduler.kanban.notification;

import java.util.Optional;
import java.util.UUID;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

@Component
@ConditionalOnProperty(name = "kanban.notifications.enabled", havingValue = "true", matchIfMissing = true)
class OutboxDispatcher {
    private static final Logger LOG = LoggerFactory.getLogger(OutboxDispatcher.class);
    private final JdbcClient jdbc;
    private final TransactionTemplate transactions;
    private final LiveStreams streams;

    OutboxDispatcher(JdbcClient jdbc, PlatformTransactionManager manager, LiveStreams streams) {
        this.jdbc = jdbc;
        this.transactions = new TransactionTemplate(manager);
        this.streams = streams;
    }

    @Scheduled(fixedDelay = 500)
    void dispatch() {
        for (int index = 0; index < 25; index++) {
            var pending = claim();
            if (pending.isEmpty()) return;
            var attempt = pending.get();
            try {
                if (Boolean.TRUE.equals(transactions.execute(status -> deliver(attempt)))) streams.refresh(attempt.id());
            } catch (RuntimeException failure) {
                LOG.warn("Notification event {} attempt {} failed ({})",
                        attempt.id(), attempt.attempts(), failure.getClass().getSimpleName());
            }
        }
    }

    private Optional<Attempt> claim() {
        return jdbc.sql("""
                UPDATE outbox_events e SET attempts = e.attempts + 1,
                    available_at = clock_timestamp() + LEAST(60, 1 << LEAST(e.attempts, 6)) * interval '1 second'
                FROM (
                    SELECT id FROM outbox_events WHERE delivered_at IS NULL AND available_at <= clock_timestamp()
                    ORDER BY available_at, id LIMIT 1 FOR UPDATE SKIP LOCKED
                ) pending
                WHERE e.id = pending.id RETURNING e.id, e.attempts
                """).query(Attempt.class).optional();
    }

    private boolean deliver(Attempt attempt) {
        if (jdbc.sql("""
                SELECT id FROM outbox_events WHERE id = :id AND attempts = :attempt AND delivered_at IS NULL FOR UPDATE
                """).param("id", attempt.id()).param("attempt", attempt.attempts()).query(UUID.class).optional().isEmpty()) return false;
        jdbc.sql("""
                INSERT INTO notifications (recipient_id, event_id, read_at)
                SELECT a.recipient_id, e.id,
                    CASE WHEN a.recipient_id = e.actor_id AND e.recipient_id IS NULL THEN clock_timestamp() END
                FROM outbox_audience_members a JOIN outbox_events e ON e.id = a.event_id
                WHERE e.id = :id
                ON CONFLICT (recipient_id, event_id) DO NOTHING
                """).param("id", attempt.id()).update();
        jdbc.sql("UPDATE outbox_events SET delivered_at = clock_timestamp() WHERE id = :id")
                .param("id", attempt.id()).update();
        return true;
    }

    private record Attempt(UUID id, int attempts) {}
}
