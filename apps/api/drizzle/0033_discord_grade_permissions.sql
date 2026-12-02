-- Migration 0033: Discord-grade permission bitfield on roles + channel/category permission overwrites

ALTER TABLE roles
  ADD COLUMN IF NOT EXISTS permissions_bitwise text NOT NULL DEFAULT '0';

CREATE TABLE IF NOT EXISTS channel_permission_overwrites (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  channel_id uuid REFERENCES channels(id) ON DELETE CASCADE,
  category_id uuid REFERENCES channel_categories(id) ON DELETE CASCADE,
  target_type text NOT NULL CHECK (target_type IN ('role', 'user')),
  target_id uuid NOT NULL,
  allow_permissions text NOT NULL DEFAULT '0',
  deny_permissions text NOT NULL DEFAULT '0',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT channel_overwrites_target_unique UNIQUE (workspace_id, channel_id, category_id, target_type, target_id)
);

CREATE INDEX IF NOT EXISTS idx_channel_perm_overwrites_channel
  ON channel_permission_overwrites (workspace_id, channel_id);

CREATE INDEX IF NOT EXISTS idx_channel_perm_overwrites_category
  ON channel_permission_overwrites (workspace_id, category_id);

ALTER TABLE channel_permission_overwrites ENABLE ROW LEVEL SECURITY;
ALTER TABLE channel_permission_overwrites FORCE ROW LEVEL SECURITY;

CREATE POLICY channel_permission_overwrites_tenant_all ON channel_permission_overwrites
  FOR ALL
  USING (workspace_id = app_current_workspace_id())
  WITH CHECK (workspace_id = app_current_workspace_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE channel_permission_overwrites TO empulz_app;
