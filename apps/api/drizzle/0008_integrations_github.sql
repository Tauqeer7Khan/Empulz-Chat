-- Migration 0008: oauth_connections and link_unfurls for GitHub integration with RLS and minimal grants

-- 1. Create oauth_connections table
CREATE TABLE IF NOT EXISTS oauth_connections (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('github')),
  external_user_id text NOT NULL,
  external_username text NOT NULL,
  access_token_ciphertext text NOT NULL,
  refresh_token_ciphertext text,
  token_expires_at timestamp with time zone,
  scopes text,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT oauth_connections_workspace_user_provider_unique UNIQUE (workspace_id, user_id, provider)
);

CREATE INDEX IF NOT EXISTS idx_oauth_connections_workspace_user
  ON oauth_connections (workspace_id, user_id);

-- 2. Create link_unfurls table
CREATE TABLE IF NOT EXISTS link_unfurls (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  message_id uuid NOT NULL,
  channel_id uuid NOT NULL,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  url text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('github_issue', 'github_pr', 'github_repo')),
  title text NOT NULL,
  subtitle text,
  state text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  fetched_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT link_unfurls_message_url_unique UNIQUE (message_id, url),
  FOREIGN KEY (message_id, workspace_id) REFERENCES messages (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (channel_id, workspace_id) REFERENCES channels (id, workspace_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_link_unfurls_message_id ON link_unfurls (message_id);

-- 3. Enable and FORCE Row Level Security
ALTER TABLE oauth_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE oauth_connections FORCE ROW LEVEL SECURITY;

ALTER TABLE link_unfurls ENABLE ROW LEVEL SECURITY;
ALTER TABLE link_unfurls FORCE ROW LEVEL SECURITY;

-- 4. Tenant isolation policies
CREATE POLICY oauth_connections_tenant_all ON oauth_connections
  FOR ALL
  USING (workspace_id = app_current_workspace_id())
  WITH CHECK (workspace_id = app_current_workspace_id());

CREATE POLICY link_unfurls_tenant_all ON link_unfurls
  FOR ALL
  USING (workspace_id = app_current_workspace_id())
  WITH CHECK (workspace_id = app_current_workspace_id());

-- 5. Minimal privileges for empulz_app
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE oauth_connections TO empulz_app;
REVOKE TRUNCATE, REFERENCES, TRIGGER ON TABLE oauth_connections FROM empulz_app;

GRANT SELECT, INSERT, UPDATE ON TABLE link_unfurls TO empulz_app;
REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLE link_unfurls FROM empulz_app;
