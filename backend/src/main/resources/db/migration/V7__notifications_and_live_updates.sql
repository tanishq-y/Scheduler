ALTER TABLE outbox_events
    ALTER COLUMN handoff_id DROP NOT NULL,
    ALTER COLUMN resource_version DROP NOT NULL,
    ADD COLUMN board_id uuid REFERENCES boards(id),
    ADD COLUMN workspace_id uuid REFERENCES workspaces(id),
    ADD COLUMN recipient_id uuid REFERENCES users(id),
    ADD COLUMN actor_id uuid REFERENCES users(id),
    ADD CONSTRAINT outbox_audience CHECK (num_nonnulls(handoff_id, board_id, workspace_id, recipient_id) = 1);

CREATE TABLE notifications (
    recipient_id uuid NOT NULL REFERENCES users(id),
    event_id uuid NOT NULL REFERENCES outbox_events(id),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    read_at timestamptz,
    PRIMARY KEY (recipient_id, event_id)
);

CREATE INDEX notification_history ON notifications (recipient_id, created_at DESC, event_id DESC);
CREATE INDEX notification_unread ON notifications (recipient_id) WHERE read_at IS NULL;

CREATE VIEW active_workspace_members AS
SELECT wm.workspace_id, wm.user_id, wm.role, u.email_normalized
FROM workspace_memberships wm
JOIN workspaces w ON w.id = wm.workspace_id AND w.archived_at IS NULL
JOIN users u ON u.id = wm.user_id AND u.status = 'ACTIVE'
WHERE wm.status = 'ACTIVE';

CREATE VIEW active_board_members AS
SELECT b.id AS board_id, b.workspace_id, wm.user_id, wm.role AS workspace_role,
    bm.role AS board_role, wm.email_normalized
FROM boards b
JOIN board_memberships bm ON bm.board_id = b.id AND bm.status = 'ACTIVE'
JOIN active_workspace_members wm ON wm.workspace_id = b.workspace_id AND wm.user_id = bm.user_id
WHERE b.archived_at IS NULL;

CREATE VIEW active_handoff_participants AS
SELECT h.id AS handoff_id, p.user_id, p.side
FROM handoffs h
JOIN handoff_participants p ON p.handoff_id = h.id
JOIN active_board_members bm ON bm.board_id = p.board_id AND bm.user_id = p.user_id
WHERE h.status <> 'DRAFT' AND bm.workspace_role <> 'VIEWER' AND bm.board_role IN ('ADMIN', 'MEMBER');

CREATE VIEW outbox_audience_members AS
SELECT e.id AS event_id, bm.user_id AS recipient_id
FROM outbox_events e JOIN active_board_members bm ON bm.board_id = e.board_id
WHERE (e.event_type <> 'BOARD_MEMBERSHIP_CHANGED' OR
    (bm.board_role = 'ADMIN' AND bm.workspace_role <> 'VIEWER'))
    AND (e.event_type <> 'HANDOFF_ROUTES_CHANGED' OR
    (bm.board_role IN ('ADMIN', 'MEMBER') AND bm.workspace_role <> 'VIEWER'))
UNION ALL
SELECT e.id, p.user_id
FROM outbox_events e JOIN active_handoff_participants p ON p.handoff_id = e.handoff_id
UNION ALL
SELECT e.id, wm.user_id
FROM outbox_events e JOIN active_workspace_members wm ON wm.workspace_id = e.workspace_id
WHERE wm.role IN ('OWNER', 'ADMIN')
UNION ALL
SELECT e.id, u.id
FROM outbox_events e JOIN users u ON u.id = e.recipient_id AND u.status = 'ACTIVE';
