-- Migration 0005: channels and channel_members tables with RLS and composite FK

-- 1. Create channels table
CREATE TABLE IF NOT EXISTS channels (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  type text NOT NULL CHECK (type IN ('public', 'private', 'dm')),
  name varchar(80),
  topic varchar(250),
  created_by uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  dm_hash text,
  archived_at timestamp with time zone,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT channels_id_workspace_id_unique UNIQUE (id, workspace_id),
  CONSTRAINT channels_dm_and_name_check CHECK (
    (type = 'dm' AND name IS NULL AND dm_hash IS NOT NULL) OR
    (type <> 'dm' AND name ~ '^[a-z0-9][a-z0-9_-]{0,79}$' AND dm_hash IS NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_channels_workspace_name ON channels (workspace_id, lower(name)) WHERE type <> 'dm';
CREATE UNIQUE INDEX IF NOT EXISTS idx_channels_workspace_dm_hash ON channels (workspace_id, dm_hash) WHERE type = 'dm';
CREATE INDEX IF NOT EXISTS idx_channels_workspace_id ON channels (workspace_id);

-- 2. Create channel_members table
CREATE TABLE IF NOT EXISTS channel_members (
  channel_id uuid NOT NULL,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  joined_at timestamp with time zone NOT NULL DEFAULT now(),
  last_read_message_id uuid,
  PRIMARY KEY (channel_id, user_id),
  FOREIGN KEY (channel_id, workspace_id) REFERENCES channels (id, workspace_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_channel_members_workspace_user ON channel_members (workspace_id, user_id);

-- 3. Enable and FORCE Row Level Security on both tables
ALTER TABLE channels ENABLE ROW LEVEL SECURITY;
ALTER TABLE channels FORCE ROW LEVEL SECURITY;

ALTER TABLE channel_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE channel_members FORCE ROW LEVEL SECURITY;

-- 4. RLS policies: strict tenant isolation by app_current_workspace_id()
CREATE POLICY channels_tenant_all ON channels
  FOR ALL
  USING (workspace_id = app_current_workspace_id())
  WITH CHECK (workspace_id = app_current_workspace_id());

CREATE POLICY channel_members_tenant_all ON channel_members
  FOR ALL
  USING (workspace_id = app_current_workspace_id())
  WITH CHECK (workspace_id = app_current_workspace_id());

-- 5. Minimal role grants for empulz_app (channels: no DELETE, archive instead)
GRANT SELECT, INSERT, UPDATE ON TABLE channels TO empulz_app;
REVOKE DELETE, TRUNCATE ON TABLE channels FROM empulz_app;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE channel_members TO empulz_app;
REVOKE TRUNCATE ON TABLE channel_members FROM empulz_app;
