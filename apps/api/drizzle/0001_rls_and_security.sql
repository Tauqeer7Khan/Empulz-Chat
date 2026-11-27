-- Custom SQL migration: RLS functions, policies, and minimal role grants

-- 1. SQL helper functions for RLS tenant context
-- NULLIF ensures an empty/unset string evaluates safely to NULL instead of throwing on UUID cast
CREATE OR REPLACE FUNCTION app_current_workspace_id() RETURNS uuid AS $$
  SELECT NULLIF(current_setting('app.current_workspace_id', true), '')::uuid;
$$ LANGUAGE sql STABLE;

CREATE OR REPLACE FUNCTION app_current_user_id() RETURNS uuid AS $$
  SELECT NULLIF(current_setting('app.current_user_id', true), '')::uuid;
$$ LANGUAGE sql STABLE;

-- 2. Enable and FORCE Row Level Security on tenant tables
-- FORCE ensures RLS is applied even if a query is run as table owner without BYPASSRLS
ALTER TABLE workspaces ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspaces FORCE ROW LEVEL SECURITY;

ALTER TABLE workspace_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_members FORCE ROW LEVEL SECURITY;

ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_logs FORCE ROW LEVEL SECURITY;

-- 3. Row Level Security Policies
-- Workspaces policies:
CREATE POLICY workspaces_select ON workspaces
  FOR SELECT
  USING (
    id = app_current_workspace_id()
    OR EXISTS (
      SELECT 1 FROM workspace_members m
      WHERE m.workspace_id = workspaces.id
        AND m.user_id = app_current_user_id()
    )
  );

CREATE POLICY workspaces_insert ON workspaces
  FOR INSERT
  WITH CHECK (
    id = app_current_workspace_id()
  );

CREATE POLICY workspaces_update ON workspaces
  FOR UPDATE
  USING (
    id = app_current_workspace_id()
  )
  WITH CHECK (
    id = app_current_workspace_id()
  );

CREATE POLICY workspaces_delete ON workspaces
  FOR DELETE
  USING (
    id = app_current_workspace_id()
  );

-- Workspace members policies:
CREATE POLICY workspace_members_select ON workspace_members
  FOR SELECT
  USING (
    workspace_id = app_current_workspace_id()
    OR user_id = app_current_user_id()
  );

CREATE POLICY workspace_members_insert ON workspace_members
  FOR INSERT
  WITH CHECK (
    workspace_id = app_current_workspace_id()
  );

CREATE POLICY workspace_members_update ON workspace_members
  FOR UPDATE
  USING (
    workspace_id = app_current_workspace_id()
  )
  WITH CHECK (
    workspace_id = app_current_workspace_id()
  );

CREATE POLICY workspace_members_delete ON workspace_members
  FOR DELETE
  USING (
    workspace_id = app_current_workspace_id()
  );

-- Audit logs policies:
CREATE POLICY audit_logs_select ON audit_logs
  FOR SELECT
  USING (
    workspace_id = app_current_workspace_id()
  );

CREATE POLICY audit_logs_insert ON audit_logs
  FOR INSERT
  WITH CHECK (
    workspace_id = app_current_workspace_id()
  );
-- Note: NO update or delete policy is defined for audit_logs (append-only table)

-- 4. Explicit minimal grants to empulz_app
GRANT USAGE ON SCHEMA public TO empulz_app;

GRANT EXECUTE ON FUNCTION app_current_workspace_id() TO empulz_app;
GRANT EXECUTE ON FUNCTION app_current_user_id() TO empulz_app;

GRANT SELECT, INSERT, UPDATE, DELETE ON workspaces TO empulz_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON workspace_members TO empulz_app;

-- audit_logs: append-only table (REVOKE UPDATE, DELETE, TRUNCATE)
GRANT SELECT, INSERT ON audit_logs TO empulz_app;
REVOKE UPDATE, DELETE, TRUNCATE ON audit_logs FROM empulz_app;

-- users: global table (no workspace_id in Phase 0). empulz_app is granted only SELECT, INSERT, UPDATE (NO DELETE)
GRANT SELECT, INSERT, UPDATE ON users TO empulz_app;
REVOKE DELETE, TRUNCATE ON users FROM empulz_app;
