-- Migration 0009: Google Calendar integration provider and member custom status columns

-- 1. Allow 'google_calendar' in oauth_connections.provider
ALTER TABLE oauth_connections
  DROP CONSTRAINT IF EXISTS oauth_connections_provider_check;

ALTER TABLE oauth_connections
  ADD CONSTRAINT oauth_connections_provider_check
  CHECK (provider IN ('github', 'google_calendar'));

-- 2. Add custom status & calendar sync columns to workspace_members
ALTER TABLE workspace_members
  ADD COLUMN IF NOT EXISTS custom_status_text varchar(100),
  ADD COLUMN IF NOT EXISTS custom_status_emoji varchar(32),
  ADD COLUMN IF NOT EXISTS custom_status_source varchar(32) NOT NULL DEFAULT 'manual'
    CHECK (custom_status_source IN ('manual', 'calendar')),
  ADD COLUMN IF NOT EXISTS custom_status_expires_at timestamp with time zone,
  ADD COLUMN IF NOT EXISTS calendar_sync_enabled boolean NOT NULL DEFAULT true;
