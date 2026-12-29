package com.scheduler.kanban.handoff;

import static com.scheduler.kanban.api.ApiProblem.conflict;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.Optional;
import java.util.UUID;

import com.scheduler.kanban.handoff.HandoffAccess.Row;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;

@Component
class HandoffCommands {
    private final JdbcClient jdbc;

    HandoffCommands(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    static String fingerprint(String value) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException unavailable) {
            throw new IllegalStateException(unavailable);
        }
    }

    Optional<UUID> replay(Row handoff, UUID actor, String operation, UUID key, String fingerprint) {
        return scope(jdbc.sql("""
                SELECT request_fingerprint, result_id FROM idempotency_records
                WHERE workspace_id = :workspace AND actor_id = :actor AND operation = :operation AND command_key = :key
                """), handoff, actor, operation, key).query(Outcome.class).optional().map(result -> {
            if (!fingerprint.equals(result.requestFingerprint())) {
                throw conflict("IDEMPOTENCY_CONFLICT", "This command key was already used for a different request.");
            }
            return result.resultId();
        });
    }

    void record(Row handoff, UUID actor, String operation, UUID key, String fingerprint, UUID result) {
        scope(jdbc.sql("""
                INSERT INTO idempotency_records (workspace_id, actor_id, operation, command_key, request_fingerprint, result_id)
                VALUES (:workspace, :actor, :operation, :key, :fingerprint, :result)
                """), handoff, actor, operation, key).param("fingerprint", fingerprint).param("result", result).update();
    }

    private JdbcClient.StatementSpec scope(JdbcClient.StatementSpec query, Row handoff, UUID actor, String operation, UUID key) {
        return query.param("workspace", handoff.workspaceId()).param("actor", actor).param("operation", operation).param("key", key);
    }

    private record Outcome(String requestFingerprint, UUID resultId) {}
}
