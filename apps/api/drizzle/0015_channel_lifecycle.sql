-- Migration 0015: channel lifecycle columns (archived_by, description) and archive index

ALTER TABLE channels
  ADD COLUMN IF NOT EXISTS archived_at timestamptz DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS archived_by uuid DEFAULT NULL REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS description varchar(1000);

CREATE INDEX IF NOT EXISTS idx_channels_workspace_archived
  ON channels(workspace_id, archived_at);
