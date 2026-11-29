-- Migration 0016: Message Threads (parent_id, reply_count, last_reply_at, partial thread indexes)

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'messages' AND column_name = 'parent_message_id'
  ) AND NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'messages' AND column_name = 'parent_id'
  ) THEN
    ALTER TABLE messages RENAME COLUMN parent_message_id TO parent_id;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'messages' AND column_name = 'latest_reply_at'
  ) AND NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'messages' AND column_name = 'last_reply_at'
  ) THEN
    ALTER TABLE messages RENAME COLUMN latest_reply_at TO last_reply_at;
  END IF;
END $$;

ALTER TABLE messages ADD COLUMN IF NOT EXISTS parent_id UUID DEFAULT NULL;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS reply_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS last_reply_at TIMESTAMPTZ DEFAULT NULL;

ALTER TABLE messages DROP CONSTRAINT IF EXISTS messages_parent_message_id_fkey;
ALTER TABLE messages DROP CONSTRAINT IF EXISTS messages_parent_id_fkey;
ALTER TABLE messages
  ADD CONSTRAINT messages_parent_id_fkey
  FOREIGN KEY (parent_id) REFERENCES messages(id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS idx_messages_parent_id
  ON messages(parent_id, created_at ASC)
  WHERE parent_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_messages_channel_threads
  ON messages(channel_id, last_reply_at DESC)
  WHERE parent_id IS NULL AND reply_count > 0;
