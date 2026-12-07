-- Migration 0038: Phase 13 Smart Workflows (Keyword Alerts, Notification Schedules, Out of Office, In-App Notifications)

CREATE TABLE IF NOT EXISTS user_keyword_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  keyword text NOT NULL,
  is_case_sensitive boolean NOT NULL DEFAULT false,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  UNIQUE(user_id, workspace_id, keyword)
);

CREATE TABLE IF NOT EXISTS notification_schedules (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT false,
  timezone text NOT NULL DEFAULT 'UTC',
  schedule jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS user_out_of_office (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT false,
  message text NOT NULL DEFAULT 'I am currently out of office.',
  start_time timestamp with time zone,
  end_time timestamp with time zone,
  status_emoji text NOT NULL DEFAULT '🌴',
  auto_sync_gcal boolean NOT NULL DEFAULT true,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  channel_id uuid REFERENCES channels(id) ON DELETE CASCADE,
  message_id uuid,
  reason text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  read_at timestamp with time zone,
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_keyword_alerts_user
  ON user_keyword_alerts (workspace_id, user_id);

CREATE INDEX IF NOT EXISTS idx_keyword_alerts_lookup
  ON user_keyword_alerts (workspace_id, keyword);

CREATE INDEX IF NOT EXISTS idx_notifications_user_created
  ON notifications (user_id, created_at DESC);

ALTER TABLE user_keyword_alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_keyword_alerts FORCE ROW LEVEL SECURITY;

CREATE POLICY user_keyword_alerts_user_all ON user_keyword_alerts
  FOR ALL
  USING (user_id = app_current_user_id())
  WITH CHECK (user_id = app_current_user_id());

ALTER TABLE notification_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_schedules FORCE ROW LEVEL SECURITY;

CREATE POLICY notification_schedules_user_all ON notification_schedules
  FOR ALL
  USING (user_id = app_current_user_id())
  WITH CHECK (user_id = app_current_user_id());

ALTER TABLE user_out_of_office ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_out_of_office FORCE ROW LEVEL SECURITY;

CREATE POLICY user_out_of_office_user_all ON user_out_of_office
  FOR ALL
  USING (user_id = app_current_user_id())
  WITH CHECK (user_id = app_current_user_id());

ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE notifications FORCE ROW LEVEL SECURITY;

CREATE POLICY notifications_user_all ON notifications
  FOR ALL
  USING (user_id = app_current_user_id())
  WITH CHECK (user_id = app_current_user_id());

-- Tenant-scoped lookup for keyword alert matching during message send
CREATE OR REPLACE FUNCTION find_workspace_keyword_alerts(p_workspace_id uuid)
RETURNS TABLE (
  id uuid,
  user_id uuid,
  keyword text,
  is_case_sensitive boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT uka.id, uka.user_id, uka.keyword, uka.is_case_sensitive
  FROM user_keyword_alerts uka
  WHERE uka.workspace_id = p_workspace_id
    AND uka.workspace_id = app_current_workspace_id();
$$;

GRANT SELECT, INSERT, UPDATE, DELETE
  ON user_keyword_alerts, notification_schedules, user_out_of_office, notifications
  TO empulz_app;

GRANT EXECUTE ON FUNCTION find_workspace_keyword_alerts(uuid) TO empulz_app;
