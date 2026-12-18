package com.scheduler.kanban.board;

import java.util.UUID;

import com.scheduler.kanban.notification.Outbox;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;

@Component
public class BoardActivity {
    private final JdbcClient jdbc;
    private final Outbox outbox;

    BoardActivity(JdbcClient jdbc, Outbox outbox) {
        this.jdbc = jdbc;
        this.outbox = outbox;
    }

    public void record(UUID actor, UUID board, UUID card, String action, String summary) {
        jdbc.sql("""
                INSERT INTO board_activity (id, board_id, card_id, actor_id, action, summary)
                VALUES (:id, :board, :card, :actor, :action, :summary)
                """).param("id", UUID.randomUUID()).param("board", board).param("card", card)
                .param("actor", actor).param("action", action).param("summary", summary).update();
        outbox.board(actor, board, card == null ? board : card, action);
    }
}
