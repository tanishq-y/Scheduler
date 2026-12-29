package com.scheduler.kanban.board;

import static com.scheduler.kanban.api.ApiProblem.conflict;
import static com.scheduler.kanban.api.ApiProblem.invalid;
import static com.scheduler.kanban.api.ApiProblem.missing;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Objects;
import java.util.UUID;
import java.util.function.Function;

import com.scheduler.kanban.access.AccessPolicy;
import com.scheduler.kanban.access.AccessPolicy.BoardAccess;
import com.scheduler.kanban.board.BoardModel.*;
import com.scheduler.kanban.handoff.CardGates;
import com.scheduler.kanban.notification.Outbox;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.jdbc.support.SqlArrayValue;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

@Service
@Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
class BoardWorkflow {

    private static final String CARD_FIELDS = """
            SELECT c.id, c.column_id, c.title, %s AS description, c.assignee_id, c.priority, c.due_date,
                c.position, c.version, c.archived_at IS NOT NULL AS archived,
                ARRAY(SELECT cl.label_id FROM card_labels cl WHERE cl.card_id = c.id ORDER BY cl.label_id) AS label_ids
            FROM cards c
            """;
    private static final String ACTIVE_ASSIGNEES = """
            FROM board_memberships bm
            JOIN workspace_memberships wm ON wm.workspace_id = bm.workspace_id AND wm.user_id = bm.user_id
            JOIN users u ON u.id = bm.user_id
            WHERE bm.board_id = :board AND bm.status = 'ACTIVE' AND wm.status = 'ACTIVE' AND u.status = 'ACTIVE'
            """;

    private final JdbcClient jdbc;
    private final AccessPolicy policy;
    private final BoardActivity activity;
    private final CardGates gates;
    private final Outbox outbox;

    BoardWorkflow(JdbcClient jdbc, AccessPolicy policy, BoardActivity activity, CardGates gates, Outbox outbox) {
        this.jdbc = jdbc;
        this.policy = policy;
        this.activity = activity;
        this.gates = gates;
        this.outbox = outbox;
    }

    Snapshot snapshot(UUID actor, UUID board, Filters filters) {
        BoardAccess access = policy.board(actor, board);
        if (filters.q() != null && filters.q().length() > 160) {
            throw invalid("INVALID_SEARCH", "Use at most 160 characters for title search.");
        }
        List<Column> columns = jdbc.sql("""
                SELECT id, title, category, position, version FROM board_columns
                WHERE board_id = :board AND archived_at IS NULL ORDER BY position
                """).param("board", board).query(Column.class).list();
        List<Card> cards = jdbc.sql(CARD_FIELDS.formatted("''") + """
                JOIN board_columns col ON col.id = c.column_id AND col.archived_at IS NULL
                WHERE c.board_id = :board AND c.archived_at IS NULL
                    AND (CAST(:q AS text) IS NULL OR strpos(lower(c.title), lower(:q)) > 0)
                    AND (CAST(:assignee AS uuid) IS NULL OR c.assignee_id = :assignee)
                    AND (CAST(:status AS text) IS NULL OR col.category = :status)
                    AND (CAST(:label AS uuid) IS NULL OR EXISTS (
                        SELECT 1 FROM card_labels cl WHERE cl.card_id = c.id AND cl.label_id = :label))
                    AND (CAST(:due AS date) IS NULL OR c.due_date <= :due)
                ORDER BY col.position, c.position
                """).param("board", board).param("q", filters.q()).param("assignee", filters.assignee())
                .param("status", filters.status() == null ? null : filters.status().name())
                .param("label", filters.label()).param("due", filters.dueBefore()).query(this::mapCard).list();
        List<Label> labels = jdbc.sql("SELECT id, name FROM labels WHERE board_id = :board ORDER BY lower(name), id")
                .param("board", board).query(Label.class).list();
        List<Assignee> assignees = jdbc.sql("SELECT u.id, u.email_normalized AS email " + ACTIVE_ASSIGNEES + " ORDER BY email")
                .param("board", board).query(Assignee.class).list();
        return new Snapshot(board(board), access.writesBoard(), access.managesBoard(), columns, cards, labels, assignees,
                gates.summaries(actor, board, cards.stream().map(Card::id).toList()));
    }

    Card card(UUID actor, UUID cardId) {
        UUID board = cardBoard(cardId);
        policy.board(actor, board);
        return cardOnBoard(board, cardId);
    }

    @Transactional
    void renameBoard(UUID actor, UUID board, Name input) {
        BoardAccess access = lockBoard(actor, board, true);
        requireVersion(board(board).version(), input.expectedVersion());
        jdbc.sql("UPDATE boards SET title = :title, version = version + 1 WHERE id = :board")
                .param("title", input.title().strip()).param("board", board).update();
        activity(actor, board, null, "BOARD_RENAMED", "Renamed the board");
        outbox.workspaceAdmins(actor, access.workspaceId(), "BOARD_DIRECTORY_CHANGED");
    }

    @Transactional
    void reorderBoard(UUID actor, UUID board, Reorder input) {
        BoardAccess access = lockBoard(actor, board, true);
        requireVersion(board(board).version(), input.expectedVersion());
        if (input.beforeId() != null && !access.workspaceRole().managesWorkspace()) {
            policy.board(actor, input.beforeId());
        }
        List<UUID> boards = order(Order.BOARDS, access.workspaceId());
        List<UUID> reordered = before(boards, board, input.beforeId());
        if (!boards.equals(reordered)) {
            place(Order.BOARDS, access.workspaceId(), reordered);
            activity(actor, board, null, "BOARD_REORDERED", "Reordered the board");
            outbox.workspaceAdmins(actor, access.workspaceId(), "BOARD_DIRECTORY_CHANGED");
        }
    }

    @Transactional
    void archiveBoard(UUID actor, UUID board, Version input) {
        BoardAccess access = lockBoard(actor, board, true);
        requireVersion(board(board).version(), input.expectedVersion());
        long open = openHandoffCount(board);
        if (open > 0) throw conflict("BOARD_HAS_OPEN_HANDOFFS", archiveHandoffsMessage(open));
        outbox.boardRemoved(actor, board);
        archive(Order.BOARDS, board);
        place(Order.BOARDS, access.workspaceId(), order(Order.BOARDS, access.workspaceId()));
        activity(actor, board, null, "BOARD_ARCHIVED", "Archived the board");
        outbox.workspaceAdmins(actor, access.workspaceId(), "BOARD_DIRECTORY_CHANGED");
    }

    @Transactional(readOnly = true)
    ArchiveImpact archiveImpact(UUID actor, UUID board) {
        policy.boardAdmin(actor, board);
        long open = openHandoffCount(board);
        return new ArchiveImpact(open, open > 0 ? archiveHandoffsMessage(open) : null);
    }

    private long openHandoffCount(UUID board) {
        return jdbc.sql("""
                SELECT count(*) FROM handoffs WHERE (source_board_id = :board OR target_board_id = :board)
                    AND status IN ('AWAITING_AGREEMENT', 'IN_PROGRESS', 'IN_REVIEW')
                """).param("board", board).query(Long.class).single();
    }

    private String archiveHandoffsMessage(long open) {
        return open + (open == 1 ? " open handoff uses" : " open handoffs use") + " this board. "
                + "Ask the participants to complete the handoffs or have the requesters cancel them before archiving.";
    }

    record ArchiveImpact(long openHandoffs, String message) {}

    @Transactional
    Column addColumn(UUID actor, UUID board, ColumnInput input) {
        lockBoard(actor, board, true);
        UUID column = UUID.randomUUID();
        jdbc.sql("""
                INSERT INTO board_columns (id, board_id, title, category, position)
                VALUES (:id, :board, :title, :category, :position)
                """).param("id", column).param("board", board).param("title", input.title().strip())
                .param("category", input.category().name()).param("position", order(Order.COLUMNS, board).size()).update();
        activity(actor, board, null, "COLUMN_CREATED", "Created a column");
        return column(board, column);
    }

    @Transactional
    void renameColumn(UUID actor, UUID board, UUID columnId, Name input) {
        lockBoard(actor, board, true);
        requireVersion(column(board, columnId).version(), input.expectedVersion());
        jdbc.sql("UPDATE board_columns SET title = :title, version = version + 1 WHERE id = :id")
                .param("title", input.title().strip()).param("id", columnId).update();
        activity(actor, board, null, "COLUMN_RENAMED", "Renamed a column");
    }

    @Transactional
    void reorderColumn(UUID actor, UUID board, UUID columnId, Reorder input) {
        lockBoard(actor, board, true);
        requireVersion(column(board, columnId).version(), input.expectedVersion());
        List<UUID> columns = order(Order.COLUMNS, board);
        List<UUID> reordered = before(columns, columnId, input.beforeId());
        if (!columns.equals(reordered)) {
            place(Order.COLUMNS, board, reordered);
            activity(actor, board, null, "COLUMN_REORDERED", "Reordered a column");
        }
    }

    @Transactional
    void archiveColumn(UUID actor, UUID board, UUID columnId, Version input) {
        lockBoard(actor, board, true);
        requireVersion(column(board, columnId).version(), input.expectedVersion());
        if (!order(Order.CARDS, columnId).isEmpty()) {
            throw conflict("COLUMN_NOT_EMPTY", "Move or archive the active cards before archiving this column.");
        }
        archive(Order.COLUMNS, columnId);
        place(Order.COLUMNS, board, order(Order.COLUMNS, board));
        activity(actor, board, null, "COLUMN_ARCHIVED", "Archived a column");
    }

    @Transactional
    Label addLabel(UUID actor, UUID board, LabelInput input) {
        lockBoard(actor, board, true);
        Label label = jdbc.sql("""
                INSERT INTO labels (id, board_id, name) VALUES (:id, :board, :name)
                ON CONFLICT DO NOTHING RETURNING id, name
                """).param("id", UUID.randomUUID()).param("board", board).param("name", input.name().strip())
                .query(Label.class).optional().orElseThrow(() -> conflict("LABEL_EXISTS", "This board already has that label."));
        activity(actor, board, null, "LABEL_CREATED", "Created a label");
        return label;
    }

    @Transactional
    Card addCard(UUID actor, UUID board, UUID columnId, CardInput input) {
        lockBoard(actor, board, false);
        column(board, columnId);
        validateCardInput(board, input, null);
        UUID cardId = UUID.randomUUID();
        cardParams(jdbc.sql("""
                INSERT INTO cards (id, board_id, column_id, title, description, assignee_id, priority, due_date, position)
                VALUES (:id, :board, :column, :title, :description, :assignee, :priority, :due, :position)
                """), input).param("id", cardId).param("board", board).param("column", columnId)
                .param("position", order(Order.CARDS, columnId).size()).update();
        replaceLabels(board, cardId, input.labelIds());
        activity(actor, board, cardId, "CARD_CREATED", "Created the card");
        return cardOnBoard(board, cardId);
    }

    @Transactional
    Card editCard(UUID actor, UUID cardId, CardInput input) {
        UUID board = cardBoard(cardId);
        lockBoard(actor, board, false);
        Card current = activeCard(board, cardId, input.expectedVersion());
        validateCardInput(board, input, current.assigneeId());
        cardParams(jdbc.sql("""
                UPDATE cards SET title = :title, description = :description, assignee_id = :assignee,
                    priority = :priority, due_date = :due, version = version + 1
                WHERE id = :id
                """), input).param("id", cardId).update();
        replaceLabels(board, cardId, input.labelIds());
        activity(actor, board, cardId, "CARD_UPDATED", "Updated the card");
        return cardOnBoard(board, cardId);
    }

    @Transactional
    void moveCard(UUID actor, UUID cardId, Move input) {
        UUID board = cardBoard(cardId);
        lockBoard(actor, board, false);
        Card current = activeCard(board, cardId, input.expectedVersion());
        Column destination = column(board, input.columnId());
        if (destination.category() != Category.TODO) gates.requireClear(cardId);
        List<UUID> target = order(Order.CARDS, destination.id());
        List<UUID> moved = before(target, cardId, input.beforeId());
        if (target.equals(moved)) {
            return;
        }
        place(Order.CARDS, destination.id(), moved);
        if (!current.columnId().equals(destination.id())) {
            place(Order.CARDS, current.columnId(), order(Order.CARDS, current.columnId()));
        }
        activity(actor, board, cardId, "CARD_MOVED", "Moved the card to " + destination.title());
    }

    @Transactional
    void archiveCard(UUID actor, UUID cardId, Version input) {
        UUID board = cardBoard(cardId);
        lockBoard(actor, board, false);
        Card current = activeCard(board, cardId, input.expectedVersion());
        gates.requireClear(cardId);
        jdbc.sql("""
                UPDATE cards SET archived_at = clock_timestamp(), archived_by = :actor, position = NULL,
                    version = version + 1 WHERE id = :id
                """).param("actor", actor).param("id", cardId).update();
        place(Order.CARDS, current.columnId(), order(Order.CARDS, current.columnId()));
        activity(actor, board, cardId, "CARD_ARCHIVED", "Archived the card");
    }

    @Transactional
    Comment addComment(UUID actor, UUID cardId, CommentInput input) {
        UUID board = cardBoard(cardId);
        lockBoard(actor, board, false);
        if (cardOnBoard(board, cardId).archived()) {
            throw conflict("CARD_ARCHIVED", "This card has been archived.");
        }
        Comment comment = jdbc.sql("""
                INSERT INTO card_comments (id, board_id, card_id, author_id, body)
                VALUES (:id, :board, :card, :actor, :body)
                RETURNING id, (SELECT email_normalized FROM users WHERE id = :actor) AS author, body, created_at
                """).param("id", UUID.randomUUID()).param("board", board).param("card", cardId)
                .param("actor", actor).param("body", input.body().strip()).query(Comment.class).single();
        activity(actor, board, cardId, "COMMENT_ADDED", "Added a comment");
        return comment;
    }

    Page<Comment> comments(UUID actor, UUID cardId, Cursor cursor) {
        policy.board(actor, cardBoard(cardId));
        List<Comment> rows = historyParams(jdbc.sql("""
                SELECT h.id, u.email_normalized AS author, h.body, h.created_at
                FROM card_comments h JOIN users u ON u.id = h.author_id
                WHERE h.card_id = :card
                """ + HISTORY_ORDER), cursor).param("card", cardId).query(Comment.class).list();
        return page(rows, row -> new Cursor(row.createdAt(), row.id()));
    }

    Page<Activity> cardActivity(UUID actor, UUID card, Cursor cursor) {
        return activityPage(actor, cardBoard(card), card, cursor);
    }

    Page<Activity> activityPage(UUID actor, UUID board, UUID card, Cursor cursor) {
        policy.board(actor, board);
        List<Activity> rows = historyParams(jdbc.sql("""
                SELECT h.id, u.email_normalized AS actor, h.action, h.summary, h.created_at
                FROM board_activity h JOIN users u ON u.id = h.actor_id
                WHERE h.board_id = :board AND (CAST(:card AS uuid) IS NULL OR h.card_id = :card)
                """ + HISTORY_ORDER), cursor).param("board", board).param("card", card).query(Activity.class).list();
        return page(rows, row -> new Cursor(row.createdAt(), row.id()));
    }

    private static final int PAGE_SIZE = 25;
    private static final String HISTORY_ORDER = """
            AND (CAST(:beforeAt AS timestamptz) IS NULL OR (h.created_at, h.id) < (:beforeAt, :beforeId))
            ORDER BY h.created_at DESC, h.id DESC LIMIT :limit
            """;

    private JdbcClient.StatementSpec historyParams(JdbcClient.StatementSpec query, Cursor cursor) {
        if ((cursor.beforeAt() == null) != (cursor.beforeId() == null)) {
            throw invalid("INVALID_CURSOR", "Supply both cursor fields or neither.");
        }
        return query.param("beforeAt", cursor.beforeAt()).param("beforeId", cursor.beforeId()).param("limit", PAGE_SIZE + 1);
    }

    private <T> Page<T> page(List<T> rows, Function<T, Cursor> cursor) {
        if (rows.size() <= PAGE_SIZE) {
            return new Page<>(rows, null);
        }
        return new Page<>(rows.subList(0, PAGE_SIZE), cursor.apply(rows.get(PAGE_SIZE - 1)));
    }

    private BoardAccess lockBoard(UUID actor, UUID board, boolean admin) {
        policy.lockWorkspace(policy.boardWorkspace(board));
        return admin ? policy.boardAdmin(actor, board) : policy.boardWriter(actor, board);
    }

    private Board board(UUID board) {
        return jdbc.sql("SELECT id, title, version FROM boards WHERE id = :id AND archived_at IS NULL")
                .param("id", board).query(Board.class).optional().orElseThrow(() -> missing());
    }

    private Column column(UUID board, UUID columnId) {
        return jdbc.sql("""
                SELECT id, title, category, position, version FROM board_columns
                WHERE board_id = :board AND id = :id AND archived_at IS NULL
                """).param("board", board).param("id", columnId).query(Column.class)
                .optional().orElseThrow(() -> missing());
    }

    private UUID cardBoard(UUID cardId) {
        return policy.cardBoard(cardId);
    }

    private Card cardOnBoard(UUID board, UUID card) {
        return jdbc.sql(CARD_FIELDS.formatted("c.description") + " WHERE c.board_id = :board AND c.id = :id")
                .param("board", board).param("id", card).query(this::mapCard)
                .optional().orElseThrow(() -> missing());
    }

    private Card mapCard(ResultSet row, int ignored) throws SQLException {
        List<UUID> labels = Arrays.stream((Object[]) row.getArray("label_ids").getArray())
                .map(UUID.class::cast).toList();
        return new Card(row.getObject("id", UUID.class), row.getObject("column_id", UUID.class),
                row.getString("title"), row.getString("description"), row.getObject("assignee_id", UUID.class),
                Priority.valueOf(row.getString("priority")), row.getObject("due_date", LocalDate.class),
                row.getObject("position", Integer.class), row.getLong("version"), row.getBoolean("archived"), labels);
    }

    private Card activeCard(UUID board, UUID id, Long expectedVersion) {
        Card card = cardOnBoard(board, id);
        if (card.archived()) {
            throw conflict("CARD_ARCHIVED", "This card has been archived.");
        }
        requireVersion(card.version(), expectedVersion);
        return card;
    }

    private void requireVersion(long current, Long expected) {
        if (expected == null) {
            throw invalid("VERSION_REQUIRED", "Supply the version you opened.");
        }
        if (current != expected) {
            throw conflict("STALE_VERSION", "This item changed. Reload it and try again.");
        }
    }

    private void validateCardInput(UUID board, CardInput input, UUID currentAssignee) {
        if (input.assigneeId() != null && !Objects.equals(input.assigneeId(), currentAssignee)
                && !jdbc.sql("SELECT EXISTS (SELECT 1 " + ACTIVE_ASSIGNEES + " AND u.id = :assignee)")
                    .param("board", board).param("assignee", input.assigneeId()).query(Boolean.class).single()) {
            throw invalid("INVALID_ASSIGNEE", "Choose an active member of this board.");
        }
        int validLabels = jdbc.sql("SELECT count(*) FROM labels WHERE board_id = :board AND id = ANY(:labels)")
                .param("board", board).param("labels", new SqlArrayValue("uuid", input.labelIds().toArray()))
                .query(Integer.class).single();
        if (validLabels != input.labelIds().size()) {
            throw invalid("INVALID_LABELS", "Choose distinct labels from this board.");
        }
    }

    private JdbcClient.StatementSpec cardParams(JdbcClient.StatementSpec query, CardInput input) {
        return query.param("title", input.title().strip()).param("description", input.description())
                .param("assignee", input.assigneeId()).param("priority", input.priority().name()).param("due", input.dueDate());
    }

    private void replaceLabels(UUID board, UUID card, List<UUID> labels) {
        jdbc.sql("DELETE FROM card_labels WHERE card_id = :card").param("card", card).update();
        jdbc.sql("""
                INSERT INTO card_labels (board_id, card_id, label_id)
                SELECT :board, :card, label FROM unnest(CAST(:labels AS uuid[])) AS label
                """).param("board", board).param("card", card).param("labels", new SqlArrayValue("uuid", labels.toArray())).update();
    }

    private void activity(UUID actor, UUID board, UUID card, String action, String summary) {
        activity.record(actor, board, card, action, summary);
    }

    private enum Order {
        BOARDS("boards", "workspace_id"), COLUMNS("board_columns", "board_id"), CARDS("cards", "column_id");

        final String table;
        final String parent;

        Order(String table, String parent) {
            this.table = table;
            this.parent = parent;
        }
    }

    private List<UUID> order(Order scope, UUID parent) {
        return jdbc.sql(("SELECT id FROM %s WHERE %s = :parent AND archived_at IS NULL ORDER BY position")
                .formatted(scope.table, scope.parent)).param("parent", parent).query(UUID.class).list();
    }

    private List<UUID> before(List<UUID> ordered, UUID id, UUID neighbor) {
        var result = new ArrayList<>(ordered);
        result.remove(id);
        int index = neighbor == null ? result.size() : result.indexOf(neighbor);
        if (index < 0) {
            throw conflict("STALE_NEIGHBOR", "That destination changed. Reload the order and choose a position again.");
        }
        result.add(index, id);
        return result;
    }

    private void place(Order scope, UUID parent, List<UUID> ordered) {
        jdbc.sql("""
                UPDATE %1$s AS item SET %2$s = :parent, position = ordered.ordinality - 1, version = version + 1
                FROM unnest(CAST(:items AS uuid[])) WITH ORDINALITY AS ordered(id, ordinality)
                WHERE item.id = ordered.id AND (item.%2$s <> :parent OR item.position IS DISTINCT FROM ordered.ordinality - 1)
                """.formatted(scope.table, scope.parent)).param("parent", parent)
                .param("items", new SqlArrayValue("uuid", ordered.toArray())).update();
    }

    private void archive(Order scope, UUID item) {
        jdbc.sql(("UPDATE %s SET archived_at = clock_timestamp(), position = NULL, version = version + 1 WHERE id = :id")
                .formatted(scope.table)).param("id", item).update();
    }
}
