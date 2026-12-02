-- Migration 0029: per-channel monotonic message seq + append-only channel_events log

ALTER TABLE channels
  ADD COLUMN IF NOT EXISTS last_seq bigint NOT NULL DEFAULT 0;

ALTER TABLE messages
  ADD COLUMN IF NOT EXISTS seq bigint;

WITH numbered AS (
  SELECT
    id,
    channel_id,
    ROW_NUMBER() OVER (PARTITION BY channel_id ORDER BY id ASC) AS seq_num
  FROM messages
)
UPDATE messages m
SET seq = numbered.seq_num
FROM numbered
WHERE m.id = numbered.id
  AND m.seq IS NULL;

WITH channel_max AS (
  SELECT channel_id, COALESCE(MAX(seq), 0) AS max_seq
  FROM messages
  GROUP BY channel_id
)
UPDATE channels c
SET last_seq = GREATEST(c.last_seq, channel_max.max_seq)
FROM channel_max
WHERE c.id = channel_max.channel_id;

ALTER TABLE messages
  ALTER COLUMN seq SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'messages_channel_seq_unique'
  ) THEN
    ALTER TABLE messages
      ADD CONSTRAINT messages_channel_seq_unique UNIQUE (channel_id, seq);
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS channel_events (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  channel_id uuid NOT NULL,
  seq bigint NOT NULL,
  type text NOT NULL,
  message_id uuid REFERENCES messages(id) ON DELETE SET NULL,
  actor_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT channel_events_channel_seq_unique UNIQUE (channel_id, seq),
  CONSTRAINT channel_events_channel_fk FOREIGN KEY (channel_id, workspace_id)
    REFERENCES channels (id, workspace_id) ON DELETE CASCADE,
  CONSTRAINT channel_events_type_check CHECK (
    type IN (
      'message.created',
      'message.edited',
      'message.deleted',
      'reaction.added',
      'reaction.removed',
      'pin.changed'
    )
  ),
  CONSTRAINT channel_events_payload_object_check CHECK (jsonb_typeof(payload) = 'object')
);

CREATE INDEX IF NOT EXISTS idx_channel_events_channel_seq
  ON channel_events (channel_id, seq);

ALTER TABLE channel_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE channel_events FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS channel_events_tenant_isolation ON channel_events;
CREATE POLICY channel_events_tenant_isolation
  ON channel_events
  FOR ALL
  USING (workspace_id = app_current_workspace_id())
  WITH CHECK (workspace_id = app_current_workspace_id());

GRANT SELECT, INSERT ON TABLE channel_events TO empulz_app;
REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLE channel_events FROM empulz_app;
