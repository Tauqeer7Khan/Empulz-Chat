-- Migration 0004: workspace_members.role column, workspace_invites table, RLS policies and grants

-- 1. Add temporary role column to workspace_members (replaced in Phase 2)
ALTER TABLE workspace_members ADD COLUMN IF NOT EXISTS role text NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'admin', 'member'));

-- 2. Create workspace_invites table
CREATE TABLE IF NOT EXISTS workspace_invites (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  created_by uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamp with time zone NOT NULL,
  max_uses integer,
  use_count integer NOT NULL DEFAULT 0,
  revoked_at timestamp with time zone,
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_workspace_invites_workspace_id ON workspace_invites(workspace_id);
CREATE INDEX IF NOT EXISTS idx_workspace_invites_lookup ON workspace_invites(token_hash, revoked_at, expires_at);

-- 3. Enable and FORCE RLS on workspace_invites
ALTER TABLE workspace_invites ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_invites FORCE ROW LEVEL SECURITY;

-- 4. RLS policies on workspace_invites
-- Standard tenant access: full access inside active tenant context
CREATE POLICY workspace_invites_tenant_all ON workspace_invites
  FOR ALL
  USING (
    workspace_id = app_current_workspace_id()
  )
  WITH CHECK (
    workspace_id = app_current_workspace_id()
  );

-- Invite lookup access: SELECT single row by token_hash when setting app.invite_token_hash GUC
CREATE POLICY workspace_invites_lookup_select ON workspace_invites
  FOR SELECT
  USING (
    token_hash = NULLIF(current_setting('app.invite_token_hash', true), '')
  );

-- 5. Minimal privileges for empulz_app
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE workspace_invites TO empulz_app;
REVOKE TRUNCATE ON TABLE workspace_invites FROM empulz_app;
