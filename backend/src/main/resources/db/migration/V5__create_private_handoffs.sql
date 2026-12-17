CREATE TABLE handoff_routes (
    id uuid PRIMARY KEY,
    workspace_id uuid NOT NULL,
    source_board_id uuid NOT NULL,
    target_board_id uuid NOT NULL,
    alias text NOT NULL CHECK (btrim(alias) <> ''),
    coordinator_id uuid NOT NULL,
    enabled boolean NOT NULL DEFAULT true,
    version bigint NOT NULL DEFAULT 0,
    UNIQUE (source_board_id, target_board_id),
    UNIQUE (id, workspace_id, source_board_id, target_board_id),
    CHECK (source_board_id <> target_board_id),
    FOREIGN KEY (workspace_id, source_board_id) REFERENCES boards(workspace_id, id),
    FOREIGN KEY (workspace_id, target_board_id) REFERENCES boards(workspace_id, id),
    FOREIGN KEY (target_board_id, coordinator_id) REFERENCES board_memberships(board_id, user_id)
);

CREATE UNIQUE INDEX handoff_route_source_alias ON handoff_routes (source_board_id, lower(alias));

CREATE TABLE handoffs (
    id uuid PRIMARY KEY,
    workspace_id uuid NOT NULL,
    route_id uuid NOT NULL,
    source_board_id uuid NOT NULL,
    target_board_id uuid NOT NULL,
    title text NOT NULL CHECK (btrim(title) <> ''),
    brief text NOT NULL CHECK (btrim(brief) <> ''),
    initial_deadline timestamptz NOT NULL,
    initial_time_zone text NOT NULL,
    initial_reason text NOT NULL,
    status text NOT NULL CHECK (status IN ('DRAFT', 'AWAITING_AGREEMENT', 'IN_PROGRESS', 'IN_REVIEW', 'ACCEPTED', 'CANCELLED')),
    committed_proposal_id uuid,
    version bigint NOT NULL DEFAULT 0,
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    published_at timestamptz,
    closed_at timestamptz,
    UNIQUE (id, source_board_id, target_board_id),
    FOREIGN KEY (route_id, workspace_id, source_board_id, target_board_id)
        REFERENCES handoff_routes(id, workspace_id, source_board_id, target_board_id),
    CHECK ((status = 'DRAFT') = (published_at IS NULL)),
    CHECK ((status IN ('ACCEPTED', 'CANCELLED')) = (closed_at IS NOT NULL))
);

CREATE TABLE handoff_participants (
    handoff_id uuid NOT NULL,
    side text NOT NULL CHECK (side IN ('REQUESTER', 'FULFILLER')),
    source_board_id uuid NOT NULL,
    target_board_id uuid NOT NULL,
    board_id uuid GENERATED ALWAYS AS (CASE WHEN side = 'REQUESTER' THEN source_board_id ELSE target_board_id END) STORED,
    user_id uuid NOT NULL,
    PRIMARY KEY (handoff_id, side),
    UNIQUE (handoff_id, user_id),
    FOREIGN KEY (handoff_id, source_board_id, target_board_id) REFERENCES handoffs(id, source_board_id, target_board_id),
    FOREIGN KEY (board_id, user_id) REFERENCES board_memberships(board_id, user_id)
);

CREATE INDEX handoff_participant_inbox ON handoff_participants (user_id, handoff_id);
CREATE INDEX handoff_participant_board ON handoff_participants (board_id, handoff_id);

CREATE TABLE deadline_proposals (
    id uuid PRIMARY KEY,
    handoff_id uuid NOT NULL REFERENCES handoffs(id),
    revision integer NOT NULL CHECK (revision > 0),
    proposer_side text NOT NULL CHECK (proposer_side IN ('REQUESTER', 'FULFILLER')),
    proposer_id uuid NOT NULL REFERENCES users(id),
    deadline timestamptz NOT NULL,
    time_zone text NOT NULL,
    reason text NOT NULL,
    status text NOT NULL CHECK (status IN ('PENDING', 'ACCEPTED', 'DECLINED', 'SUPERSEDED', 'CANCELLED')),
    decision_actor_id uuid REFERENCES users(id),
    decided_at timestamptz,
    UNIQUE (handoff_id, revision),
    UNIQUE (handoff_id, id),
    CHECK ((status = 'PENDING') = (decided_at IS NULL)),
    CHECK ((decided_at IS NULL) = (decision_actor_id IS NULL))
);

CREATE UNIQUE INDEX one_pending_deadline ON deadline_proposals (handoff_id) WHERE status = 'PENDING';
ALTER TABLE handoffs ADD FOREIGN KEY (id, committed_proposal_id) REFERENCES deadline_proposals(handoff_id, id);

CREATE TABLE handoff_messages (
    id uuid PRIMARY KEY,
    handoff_id uuid NOT NULL REFERENCES handoffs(id),
    actor_id uuid NOT NULL REFERENCES users(id),
    body text NOT NULL CHECK (btrim(body) <> ''),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX handoff_message_history ON handoff_messages (handoff_id, created_at DESC, id DESC);

CREATE TABLE handoff_activity (
    id uuid PRIMARY KEY,
    handoff_id uuid NOT NULL REFERENCES handoffs(id),
    actor_id uuid NOT NULL REFERENCES users(id),
    action text NOT NULL,
    proposal_id uuid,
    previous_participant_id uuid REFERENCES users(id),
    replacement_participant_id uuid REFERENCES users(id),
    details text,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY (handoff_id, proposal_id) REFERENCES deadline_proposals(handoff_id, id)
);

CREATE INDEX handoff_activity_history ON handoff_activity (handoff_id, created_at DESC, id DESC);
CREATE INDEX handoff_workspace_inbox ON handoffs (workspace_id, updated_at DESC, id DESC);

CREATE TABLE idempotency_records (
    workspace_id uuid NOT NULL REFERENCES workspaces(id),
    actor_id uuid NOT NULL REFERENCES users(id),
    operation text NOT NULL,
    command_key uuid NOT NULL,
    request_fingerprint text NOT NULL,
    result_id uuid NOT NULL,
    PRIMARY KEY (workspace_id, actor_id, operation, command_key)
);
