CREATE TABLE users (
    id uuid PRIMARY KEY,
    email_normalized text NOT NULL UNIQUE CHECK (btrim(email_normalized) <> ''),
    password_hash text NOT NULL,
    status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUSPENDED')),
    session_version bigint NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE workspace_memberships (
    workspace_id uuid NOT NULL REFERENCES workspaces(id),
    user_id uuid NOT NULL REFERENCES users(id),
    role text NOT NULL CHECK (role IN ('OWNER', 'ADMIN', 'MEMBER', 'VIEWER')),
    status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUSPENDED')),
    PRIMARY KEY (workspace_id, user_id)
);

CREATE UNIQUE INDEX workspace_active_owner ON workspace_memberships (workspace_id)
    WHERE role = 'OWNER' AND status = 'ACTIVE';
CREATE INDEX workspace_active_memberships_by_user ON workspace_memberships (user_id, workspace_id)
    WHERE status = 'ACTIVE';

CREATE TABLE boards (
    id uuid PRIMARY KEY,
    workspace_id uuid NOT NULL REFERENCES workspaces(id),
    title text NOT NULL CHECK (btrim(title) <> ''),
    archived_at timestamptz,
    version bigint NOT NULL DEFAULT 0,
    UNIQUE (workspace_id, id)
);

CREATE TABLE board_memberships (
    board_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    user_id uuid NOT NULL,
    role text NOT NULL CHECK (role IN ('ADMIN', 'MEMBER', 'VIEWER')),
    status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUSPENDED')),
    PRIMARY KEY (board_id, user_id),
    FOREIGN KEY (workspace_id, board_id) REFERENCES boards(workspace_id, id),
    FOREIGN KEY (workspace_id, user_id) REFERENCES workspace_memberships(workspace_id, user_id)
);

CREATE INDEX board_active_memberships_by_user ON board_memberships (user_id, board_id)
    WHERE status = 'ACTIVE';

CREATE TABLE invitations (
    id uuid PRIMARY KEY,
    token_digest varchar(64) NOT NULL UNIQUE,
    email_normalized text NOT NULL,
    workspace_id uuid NOT NULL REFERENCES workspaces(id),
    workspace_role text CHECK (workspace_role IN ('ADMIN', 'MEMBER', 'VIEWER')),
    board_id uuid,
    board_role text CHECK (board_role IN ('ADMIN', 'MEMBER', 'VIEWER')),
    issued_by uuid NOT NULL REFERENCES users(id),
    expires_at timestamptz NOT NULL,
    consumed_at timestamptz,
    FOREIGN KEY (workspace_id, board_id) REFERENCES boards(workspace_id, id),
    CHECK ((board_id IS NULL) = (board_role IS NULL)),
    CHECK (workspace_role IS NOT NULL OR board_role IS NOT NULL)
);

CREATE TABLE password_reset_tokens (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users(id),
    token_digest varchar(64) NOT NULL UNIQUE,
    expires_at timestamptz NOT NULL,
    consumed_at timestamptz
);

CREATE INDEX active_reset_tokens_by_user ON password_reset_tokens (user_id) WHERE consumed_at IS NULL;
