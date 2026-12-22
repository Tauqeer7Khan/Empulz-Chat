-- Migration 0046: Indexes for recurring BullMQ cron queries (account purge, calendar digest, analytics rollup)

CREATE INDEX IF NOT EXISTS idx_users_deleted_at_not_null
  ON users (deleted_at)
  WHERE deleted_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_user_calendar_connections_digest_enabled
  ON user_calendar_connections (user_id)
  WHERE daily_digest_enabled = true;

CREATE INDEX IF NOT EXISTS idx_messages_workspace_created_at
  ON messages (workspace_id, created_at);
