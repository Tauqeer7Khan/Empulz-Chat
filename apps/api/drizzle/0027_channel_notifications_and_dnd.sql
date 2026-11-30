CREATE TABLE IF NOT EXISTS channel_notification_preferences (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  channel_id uuid NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  level text NOT NULL DEFAULT 'all'
    CONSTRAINT chk_channel_notif_level CHECK (level IN ('all', 'mentions_only', 'nothing', 'muted')),
  muted_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_channel_notif_pref_user_channel
  ON channel_notification_preferences (user_id, channel_id);

CREATE INDEX IF NOT EXISTS idx_channel_notif_pref_workspace_user
  ON channel_notification_preferences (workspace_id, user_id);

ALTER TABLE channel_notification_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE channel_notification_preferences FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS channel_notif_pref_tenant_isolation ON channel_notification_preferences;
CREATE POLICY channel_notif_pref_tenant_isolation
  ON channel_notification_preferences
  USING (
    workspace_id = app_current_workspace_id()
    AND user_id = app_current_user_id()
  )
  WITH CHECK (
    workspace_id = app_current_workspace_id()
    AND user_id = app_current_user_id()
  );

CREATE TABLE IF NOT EXISTS user_dnd_schedules (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  start_time text NOT NULL,
  end_time text NOT NULL,
  timezone text NOT NULL DEFAULT 'UTC',
  is_enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_dnd_schedule
  ON user_dnd_schedules (user_id, workspace_id);

ALTER TABLE user_dnd_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_dnd_schedules FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS user_dnd_schedule_tenant_isolation ON user_dnd_schedules;
CREATE POLICY user_dnd_schedule_tenant_isolation
  ON user_dnd_schedules
  USING (
    workspace_id = app_current_workspace_id()
    AND user_id = app_current_user_id()
  )
  WITH CHECK (
    workspace_id = app_current_workspace_id()
    AND user_id = app_current_user_id()
  );

GRANT SELECT, INSERT, UPDATE, DELETE ON channel_notification_preferences, user_dnd_schedules TO empulz_app;
