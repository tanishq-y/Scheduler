CREATE TABLE delivery_revisions (
    id uuid PRIMARY KEY,
    handoff_id uuid NOT NULL REFERENCES handoffs(id),
    revision_number integer NOT NULL CHECK (revision_number > 0),
    submitted_by uuid NOT NULL REFERENCES users(id),
    description text NOT NULL CHECK (btrim(description) <> ''),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (handoff_id, revision_number),
    UNIQUE (handoff_id, id)
);

ALTER TABLE handoffs ADD COLUMN current_delivery_id uuid;
ALTER TABLE handoffs ADD FOREIGN KEY (id, current_delivery_id) REFERENCES delivery_revisions(handoff_id, id);

CREATE TABLE handoff_acceptances (
    handoff_id uuid PRIMARY KEY REFERENCES handoffs(id),
    delivery_revision_id uuid NOT NULL,
    approved_by uuid NOT NULL REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY (handoff_id, delivery_revision_id) REFERENCES delivery_revisions(handoff_id, id)
);

ALTER TABLE handoff_activity ADD COLUMN delivery_revision_id uuid;
ALTER TABLE handoff_activity ADD FOREIGN KEY (handoff_id, delivery_revision_id)
    REFERENCES delivery_revisions(handoff_id, id);

CREATE TABLE outbox_events (
    id uuid PRIMARY KEY,
    handoff_id uuid NOT NULL REFERENCES handoffs(id),
    event_type text NOT NULL,
    resource_id uuid NOT NULL,
    resource_version bigint NOT NULL,
    available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    delivered_at timestamptz,
    UNIQUE (handoff_id, event_type, resource_version)
);

CREATE INDEX outbox_pending ON outbox_events (available_at, id) WHERE delivered_at IS NULL;

CREATE TABLE card_handoff_gates (
    id uuid PRIMARY KEY,
    card_id uuid NOT NULL,
    board_id uuid NOT NULL,
    handoff_id uuid NOT NULL,
    target_board_id uuid NOT NULL,
    disposition text NOT NULL DEFAULT 'REQUIRED' CHECK (disposition IN ('REQUIRED', 'WAIVED', 'REPLACED')),
    replacement_gate_id uuid,
    resolution_reason text,
    resolved_by uuid REFERENCES users(id),
    resolved_at timestamptz,
    created_by uuid NOT NULL REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (card_id, handoff_id),
    UNIQUE (card_id, id),
    FOREIGN KEY (board_id, card_id) REFERENCES cards(board_id, id),
    FOREIGN KEY (handoff_id, board_id, target_board_id) REFERENCES handoffs(id, source_board_id, target_board_id),
    FOREIGN KEY (card_id, replacement_gate_id) REFERENCES card_handoff_gates(card_id, id),
    CHECK ((disposition = 'REPLACED') = (replacement_gate_id IS NOT NULL)),
    CHECK (replacement_gate_id IS DISTINCT FROM id),
    CHECK ((disposition = 'REQUIRED' AND resolution_reason IS NULL AND resolved_by IS NULL AND resolved_at IS NULL)
        OR (disposition <> 'REQUIRED' AND resolution_reason IS NOT NULL AND resolved_by IS NOT NULL AND resolved_at IS NOT NULL))
);

CREATE INDEX card_gate_handoff ON card_handoff_gates (handoff_id);

CREATE TABLE files (
    id uuid PRIMARY KEY,
    object_key text NOT NULL UNIQUE,
    uploader_id uuid NOT NULL REFERENCES users(id),
    filename text NOT NULL,
    content_type text NOT NULL CHECK (content_type IN ('application/pdf', 'image/png')),
    byte_size bigint NOT NULL CHECK (byte_size BETWEEN 1 AND 10485760),
    checksum text NOT NULL,
    kind text NOT NULL CHECK (kind IN ('CARD', 'BRIEF', 'EVIDENCE')),
    state text NOT NULL CHECK (state IN ('UPLOADING', 'STAGED', 'ATTACHED', 'DELETING')),
    card_id uuid REFERENCES cards(id),
    handoff_id uuid REFERENCES handoffs(id),
    delivery_id uuid,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    expires_at timestamptz NOT NULL DEFAULT (clock_timestamp() + interval '24 hours'),
    FOREIGN KEY (handoff_id, delivery_id) REFERENCES delivery_revisions(handoff_id, id),
    CHECK ((kind = 'CARD' AND card_id IS NOT NULL AND handoff_id IS NULL)
        OR (kind <> 'CARD' AND card_id IS NULL AND handoff_id IS NOT NULL)),
    CHECK ((kind = 'EVIDENCE' AND state = 'ATTACHED') = (delivery_id IS NOT NULL))
);

CREATE INDEX files_card ON files (card_id, created_at, id) WHERE state = 'ATTACHED';
CREATE INDEX files_handoff ON files (handoff_id, kind, state, created_at, id);
CREATE INDEX files_cleanup ON files (expires_at, id) WHERE state <> 'ATTACHED';
