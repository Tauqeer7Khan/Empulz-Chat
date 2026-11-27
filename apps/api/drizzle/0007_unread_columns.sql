-- Migration 0007: Unread state tracking columns on channels & channel_members + backfill

-- 1. Add last_message_id and last_message_at to channels
ALTER TABLE channels
  ADD COLUMN IF NOT EXISTS last_message_id uuid,
  ADD COLUMN IF NOT EXISTS last_message_at timestamp with time zone;

-- 2. Ensure last_read_message_id exists and add unread_mention_count on channel_members
ALTER TABLE channel_members
  ADD COLUMN IF NOT EXISTS last_read_message_id uuid,
  ADD COLUMN IF NOT EXISTS unread_mention_count integer NOT NULL DEFAULT 0;

-- 3. Backfill channels.last_message_id/at from latest non-system ('user') message
UPDATE channels c
SET
  last_message_id = sub.max_id,
  last_message_at = sub.max_created_at
FROM (
  SELECT DISTINCT ON (channel_id)
    channel_id,
    id AS max_id,
    created_at AS max_created_at
  FROM messages
  WHERE kind = 'user'
  ORDER BY channel_id, id DESC
) sub
WHERE c.id = sub.channel_id;

-- 4. Backfill existing members' last_read_message_id so pre-existing backlog starts as read
UPDATE channel_members cm
SET last_read_message_id = c.last_message_id
FROM channels c
WHERE cm.channel_id = c.id
  AND c.last_message_id IS NOT NULL
  AND (cm.last_read_message_id IS NULL OR cm.last_read_message_id < c.last_message_id);
