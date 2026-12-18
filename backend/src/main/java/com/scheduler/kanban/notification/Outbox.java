package com.scheduler.kanban.notification;

import java.util.UUID;

import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

@Component
@Transactional(propagation = Propagation.MANDATORY)
public class Outbox {
    private final JdbcClient jdbc;

    Outbox(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    public void board(UUID actor, UUID board, UUID resource, String type) {
        insert(actor, board, null, null, null, resource, type, null);
    }

    public void handoff(UUID actor, UUID handoff, UUID resource, String type, Long version) {
        insert(actor, null, handoff, null, null, resource, type, version);
    }

    public void workspaceAdmins(UUID actor, UUID workspace, String type) {
        insert(actor, null, null, workspace, null, workspace, type, null);
    }

    public void accountAccess(UUID actor, UUID account) {
        insert(actor, null, null, null, account, account, "ACCESS_CHANGED", null);
    }

    public void boardRemoved(UUID actor, UUID board) {
        jdbc.sql("""
                INSERT INTO outbox_events (id, actor_id, recipient_id, event_type, resource_id)
                SELECT gen_random_uuid(), :actor, user_id, 'ACCESS_CHANGED', user_id
                FROM active_board_members WHERE board_id = :board
                """).param("actor", actor).param("board", board).update();
    }

    public void gatedCards(UUID actor, UUID handoff) {
        jdbc.sql("""
                INSERT INTO outbox_events (id, actor_id, board_id, event_type, resource_id)
                SELECT gen_random_uuid(), :actor, board_id, 'CARD_REQUIREMENTS_CHANGED', card_id
                FROM card_handoff_gates WHERE handoff_id = :handoff AND disposition = 'REQUIRED'
                """).param("actor", actor).param("handoff", handoff).update();
    }

    private void insert(UUID actor, UUID board, UUID handoff, UUID workspace, UUID account, UUID resource,
            String type, Long version) {
        jdbc.sql("""
                INSERT INTO outbox_events (id, actor_id, board_id, handoff_id, workspace_id, recipient_id,
                    event_type, resource_id, resource_version)
                VALUES (:id, :actor, :board, :handoff, :workspace, :account, :type, :resource, :version)
                """).param("id", UUID.randomUUID()).param("actor", actor).param("board", board).param("handoff", handoff)
                .param("workspace", workspace).param("account", account).param("type", type)
                .param("resource", resource).param("version", version).update();
    }
}
