-- Migration 0039: Phase 14 Ephemeral Messages, One-Time View Secrets & Channel Briefs

ALTER TABLE messages
  ADD COLUMN IF NOT EXISTS ephemeral_expires_at timestamp with time zone,
  ADD COLUMN IF NOT EXISTS is_one_time_view boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS one_time_viewed_at timestamp with time zone,
  ADD COLUMN IF NOT EXISTS encrypted_secret_payload text,
  ADD COLUMN IF NOT EXISTS forwarded_from_message_id uuid REFERENCES messages(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_messages_ephemeral_expires_at
  ON messages (ephemeral_expires_at)
  WHERE ephemeral_expires_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS channel_briefs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  channel_id uuid NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  content text NOT NULL,
  created_by_user_id uuid NOT NULL REFERENCES users(id),
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  UNIQUE(workspace_id, channel_id)
);

CREATE INDEX IF NOT EXISTS idx_channel_briefs_workspace_channel
  ON channel_briefs (workspace_id, channel_id);

ALTER TABLE channel_briefs ENABLE ROW LEVEL SECURITY;
ALTER TABLE channel_briefs FORCE ROW LEVEL SECURITY;

CREATE POLICY channel_briefs_workspace_all ON channel_briefs
  FOR ALL
  USING (workspace_id = app_current_workspace_id())
  WITH CHECK (workspace_id = app_current_workspace_id());

GRANT SELECT, INSERT, UPDATE, DELETE
  ON channel_briefs
  TO empulz_app;

CREATE OR REPLACE FUNCTION purge_expired_ephemeral_messages()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  deleted_count integer;
BEGIN
  DELETE FROM messages
  WHERE ephemeral_expires_at IS NOT NULL
    AND ephemeral_expires_at <= now();
  GET DIAGNOSTICS deleted_count = ROW_COUNT;
  RETURN deleted_count;
END;
$$;

GRANT EXECUTE ON FUNCTION purge_expired_ephemeral_messages() TO empulz_app;
