-- Migration 0022: channel_categories table + announcement, default, slow_mode, position columns on channels

CREATE TABLE IF NOT EXISTS channel_categories (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name varchar(64) NOT NULL,
  position integer NOT NULL DEFAULT 0,
  is_collapsed_default boolean NOT NULL DEFAULT false,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT channel_categories_workspace_name_unique UNIQUE (workspace_id, name)
);

CREATE INDEX IF NOT EXISTS idx_channel_categories_workspace_pos
  ON channel_categories (workspace_id, position);

ALTER TABLE channel_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE channel_categories FORCE ROW LEVEL SECURITY;

CREATE POLICY channel_categories_tenant_all ON channel_categories
  FOR ALL
  USING (workspace_id = app_current_workspace_id())
  WITH CHECK (workspace_id = app_current_workspace_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE channel_categories TO empulz_app;
REVOKE TRUNCATE, REFERENCES, TRIGGER ON TABLE channel_categories FROM empulz_app;

ALTER TABLE channels
  ADD COLUMN IF NOT EXISTS category_id uuid REFERENCES channel_categories(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS is_announcement boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS is_default boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS slow_mode_seconds integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS position integer NOT NULL DEFAULT 0;

ALTER TABLE channels
  DROP CONSTRAINT IF EXISTS channels_slow_mode_seconds_check;

ALTER TABLE channels
  ADD CONSTRAINT channels_slow_mode_seconds_check
  CHECK (slow_mode_seconds >= 0 AND slow_mode_seconds <= 21600);

CREATE INDEX IF NOT EXISTS idx_channels_workspace_category_pos
  ON channels (workspace_id, category_id, position);
