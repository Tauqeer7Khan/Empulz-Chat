-- Migration 0025: incoming_webhooks table + messages.metadata jsonb column

ALTER TABLE messages
  ADD COLUMN IF NOT EXISTS metadata jsonb;

CREATE TABLE IF NOT EXISTS incoming_webhooks (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  channel_id uuid NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  name varchar(64) NOT NULL,
  avatar_url text,
  token_hash text NOT NULL,
  token_prefix varchar(16) NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  last_used_at timestamp with time zone,
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_webhooks_workspace
  ON incoming_webhooks (workspace_id);

CREATE UNIQUE INDEX IF NOT EXISTS idx_webhooks_token_hash
  ON incoming_webhooks (token_hash);

ALTER TABLE incoming_webhooks ENABLE ROW LEVEL SECURITY;
ALTER TABLE incoming_webhooks FORCE ROW LEVEL SECURITY;

CREATE POLICY incoming_webhooks_tenant_all ON incoming_webhooks
  FOR ALL
  USING (workspace_id = app_current_workspace_id())
  WITH CHECK (workspace_id = app_current_workspace_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE incoming_webhooks TO empulz_app;
REVOKE TRUNCATE, REFERENCES, TRIGGER ON TABLE incoming_webhooks FROM empulz_app;

-- Controlled lookup function for unauthenticated public webhook ingestion (returns active webhook only)
CREATE OR REPLACE FUNCTION resolve_incoming_webhook_by_token_hash(p_token_hash text)
RETURNS TABLE (
  id uuid,
  workspace_id uuid,
  channel_id uuid,
  created_by uuid,
  name varchar(64),
  avatar_url text
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT w.id, w.workspace_id, w.channel_id, w.created_by, w.name, w.avatar_url
  FROM incoming_webhooks w
  WHERE w.token_hash = p_token_hash
    AND w.is_active = true
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION resolve_incoming_webhook_by_token_hash(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION resolve_incoming_webhook_by_token_hash(text) TO empulz_app;
