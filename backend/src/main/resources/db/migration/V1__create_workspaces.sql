CREATE TABLE workspaces (
    id uuid PRIMARY KEY,
    name text NOT NULL CHECK (btrim(name) <> ''),
    time_zone text NOT NULL CHECK (btrim(time_zone) <> ''),
    archived_at timestamptz
);
