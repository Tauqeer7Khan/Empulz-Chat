-- Migration 0037: Google Calendar Integration (user_calendar_connections & calendar_events_cache)

CREATE TABLE IF NOT EXISTS user_calendar_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id uuid REFERENCES workspaces(id) ON DELETE CASCADE,
  google_email text NOT NULL,
  encrypted_refresh_token text NOT NULL,
  encrypted_access_token text,
  token_expires_at timestamp with time zone,
  sync_token text,
  last_synced_at timestamp with time zone,
  reminders_enabled boolean NOT NULL DEFAULT true,
  reminder_lead_minutes integer NOT NULL DEFAULT 60,
  reminder_sound_enabled boolean NOT NULL DEFAULT true,
  daily_digest_enabled boolean NOT NULL DEFAULT true,
  daily_digest_time text NOT NULL DEFAULT '08:00',
  daily_digest_timezone text NOT NULL DEFAULT 'UTC',
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  UNIQUE(user_id, google_email)
);

CREATE TABLE IF NOT EXISTS calendar_events_cache (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  connection_id uuid NOT NULL REFERENCES user_calendar_connections(id) ON DELETE CASCADE,
  google_event_id text NOT NULL,
  summary text NOT NULL,
  description text,
  location text,
  meeting_link text,
  start_time timestamp with time zone NOT NULL,
  end_time timestamp with time zone NOT NULL,
  is_all_day boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'confirmed',
  attendees jsonb DEFAULT '[]'::jsonb,
  reminder_sent_at timestamp with time zone,
  last_digest_date text,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  UNIQUE(user_id, google_event_id)
);

CREATE INDEX IF NOT EXISTS idx_calendar_events_cache_user_start
  ON calendar_events_cache (user_id, start_time);

CREATE INDEX IF NOT EXISTS idx_calendar_events_cache_start_reminder
  ON calendar_events_cache (start_time, reminder_sent_at);

CREATE INDEX IF NOT EXISTS idx_calendar_events_cache_connection
  ON calendar_events_cache (connection_id);

ALTER TABLE user_calendar_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_calendar_connections FORCE ROW LEVEL SECURITY;

CREATE POLICY user_calendar_connections_user_all ON user_calendar_connections
  FOR ALL
  USING (user_id = app_current_user_id())
  WITH CHECK (user_id = app_current_user_id());

ALTER TABLE calendar_events_cache ENABLE ROW LEVEL SECURITY;
ALTER TABLE calendar_events_cache FORCE ROW LEVEL SECURITY;

CREATE POLICY calendar_events_cache_user_all ON calendar_events_cache
  FOR ALL
  USING (user_id = app_current_user_id())
  WITH CHECK (user_id = app_current_user_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON user_calendar_connections, calendar_events_cache TO empulz_app;
