ALTER TABLE boards ADD COLUMN position integer;

WITH ordered AS (
    SELECT id, row_number() OVER (PARTITION BY workspace_id ORDER BY title, id) - 1 AS position
    FROM boards WHERE archived_at IS NULL
)
UPDATE boards SET position = ordered.position FROM ordered WHERE boards.id = ordered.id;

ALTER TABLE boards ADD CONSTRAINT board_position_valid
    CHECK ((archived_at IS NULL) = (position IS NOT NULL) AND position >= 0);
ALTER TABLE boards ADD CONSTRAINT board_position_unique
    UNIQUE (workspace_id, position) DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE board_columns (
    id uuid PRIMARY KEY,
    board_id uuid NOT NULL REFERENCES boards(id),
    title text NOT NULL CHECK (btrim(title) <> ''),
    category text NOT NULL CHECK (category IN ('TODO', 'ACTIVE', 'DONE')),
    position integer,
    version bigint NOT NULL DEFAULT 0,
    archived_at timestamptz,
    UNIQUE (board_id, id),
    UNIQUE (board_id, position) DEFERRABLE INITIALLY DEFERRED,
    CHECK ((archived_at IS NULL) = (position IS NOT NULL) AND position >= 0)
);

CREATE FUNCTION add_default_board_columns(target_board uuid) RETURNS void LANGUAGE sql AS $$
    INSERT INTO board_columns (id, board_id, title, category, position) VALUES
        (gen_random_uuid(), target_board, 'To do', 'TODO', 0),
        (gen_random_uuid(), target_board, 'In progress', 'ACTIVE', 1),
        (gen_random_uuid(), target_board, 'Done', 'DONE', 2);
$$;

SELECT add_default_board_columns(id) FROM boards WHERE archived_at IS NULL;

CREATE TABLE cards (
    id uuid PRIMARY KEY,
    board_id uuid NOT NULL,
    column_id uuid NOT NULL,
    title text NOT NULL CHECK (btrim(title) <> ''),
    description text NOT NULL DEFAULT '',
    assignee_id uuid,
    priority text NOT NULL CHECK (priority IN ('LOW', 'NORMAL', 'HIGH', 'URGENT')),
    due_date date,
    position integer,
    version bigint NOT NULL DEFAULT 0,
    archived_at timestamptz,
    archived_by uuid REFERENCES users(id),
    UNIQUE (board_id, id),
    UNIQUE (column_id, position) DEFERRABLE INITIALLY DEFERRED,
    FOREIGN KEY (board_id, column_id) REFERENCES board_columns(board_id, id),
    FOREIGN KEY (board_id, assignee_id) REFERENCES board_memberships(board_id, user_id),
    CHECK ((archived_at IS NULL) = (position IS NOT NULL) AND position >= 0)
);

CREATE TABLE labels (
    id uuid PRIMARY KEY,
    board_id uuid NOT NULL REFERENCES boards(id),
    name text NOT NULL CHECK (btrim(name) <> ''),
    UNIQUE (board_id, id)
);

CREATE UNIQUE INDEX label_name_per_board ON labels (board_id, lower(name));

CREATE TABLE card_labels (
    board_id uuid NOT NULL,
    card_id uuid NOT NULL,
    label_id uuid NOT NULL,
    PRIMARY KEY (card_id, label_id),
    FOREIGN KEY (board_id, card_id) REFERENCES cards(board_id, id),
    FOREIGN KEY (board_id, label_id) REFERENCES labels(board_id, id)
);

CREATE TABLE card_comments (
    id uuid PRIMARY KEY,
    board_id uuid NOT NULL,
    card_id uuid NOT NULL,
    author_id uuid NOT NULL REFERENCES users(id),
    body text NOT NULL CHECK (btrim(body) <> ''),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY (board_id, card_id) REFERENCES cards(board_id, id)
);

CREATE INDEX card_comments_history ON card_comments (card_id, created_at DESC, id DESC);

CREATE TABLE board_activity (
    id uuid PRIMARY KEY,
    board_id uuid NOT NULL REFERENCES boards(id),
    card_id uuid,
    actor_id uuid NOT NULL REFERENCES users(id),
    action text NOT NULL,
    summary text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY (board_id, card_id) REFERENCES cards(board_id, id)
);

CREATE INDEX board_activity_history ON board_activity (board_id, created_at DESC, id DESC);
CREATE INDEX board_card_activity_history ON board_activity (card_id, created_at DESC, id DESC) WHERE card_id IS NOT NULL;
