package com.scheduler.kanban.board;

import java.util.UUID;

import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;

@Component
public class BoardActivity {
    private final JdbcClient jdbc;

    BoardActivity(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    public void record(UUID actor, UUID board, UUID card, String action, String summary) {
        jdbc.sql("""
                INSERT INTO board_activity (id, board_id, card_id, actor_id, action, summary)
                VALUES (:id, :board, :card, :actor, :action, :summary)
                """).param("id", UUID.randomUUID()).param("board", board).param("card", card)
                .param("actor", actor).param("action", action).param("summary", summary).update();
    }
}
