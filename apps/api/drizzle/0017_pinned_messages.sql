-- Migration 0017: Pinned Messages (pinned_at, pinned_by, partial index)

ALTER TABLE messages ADD COLUMN IF NOT EXISTS pinned_at TIMESTAMPTZ DEFAULT NULL;
ALTER TABLE messages
  ADD COLUMN IF NOT EXISTS pinned_by UUID DEFAULT NULL REFERENCES users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_messages_channel_pins
  ON messages(channel_id, pinned_at DESC)
  WHERE pinned_at IS NOT NULL;
