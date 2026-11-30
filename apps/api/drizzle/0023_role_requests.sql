-- Migration 0023: custom workspace roles, member_roles, role_requests, and permissions_version

ALTER TABLE workspace_members
  ADD COLUMN IF NOT EXISTS permissions_version integer NOT NULL DEFAULT 1;

CREATE TABLE IF NOT EXISTS roles (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name varchar(64) NOT NULL,
  color varchar(16) NOT NULL DEFAULT '#6366f1',
  is_mentionable boolean NOT NULL DEFAULT false,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT roles_workspace_name_unique UNIQUE (workspace_id, name)
);

CREATE INDEX IF NOT EXISTS idx_roles_workspace_name
  ON roles (workspace_id, name);

ALTER TABLE roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE roles FORCE ROW LEVEL SECURITY;

CREATE POLICY roles_tenant_all ON roles
  FOR ALL
  USING (workspace_id = app_current_workspace_id())
  WITH CHECK (workspace_id = app_current_workspace_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE roles TO empulz_app;
REVOKE TRUNCATE, REFERENCES, TRIGGER ON TABLE roles FROM empulz_app;

CREATE TABLE IF NOT EXISTS member_roles (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id uuid NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  assigned_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT member_roles_pkey PRIMARY KEY (workspace_id, user_id, role_id)
);

CREATE INDEX IF NOT EXISTS idx_member_roles_workspace_role
  ON member_roles (workspace_id, role_id);

ALTER TABLE member_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE member_roles FORCE ROW LEVEL SECURITY;

CREATE POLICY member_roles_tenant_all ON member_roles
  FOR ALL
  USING (workspace_id = app_current_workspace_id())
  WITH CHECK (workspace_id = app_current_workspace_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE member_roles TO empulz_app;
REVOKE TRUNCATE, REFERENCES, TRIGGER ON TABLE member_roles FROM empulz_app;

CREATE TABLE IF NOT EXISTS role_requests (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id uuid NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  status varchar(32) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  reason varchar(500),
  reviewed_by uuid REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at timestamp with time zone,
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_role_requests_pending_unique
  ON role_requests (workspace_id, user_id, role_id)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_role_requests_workspace_status_created
  ON role_requests (workspace_id, status, created_at DESC);

ALTER TABLE role_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE role_requests FORCE ROW LEVEL SECURITY;

CREATE POLICY role_requests_tenant_all ON role_requests
  FOR ALL
  USING (workspace_id = app_current_workspace_id())
  WITH CHECK (workspace_id = app_current_workspace_id());

GRANT SELECT, INSERT, UPDATE ON TABLE role_requests TO empulz_app;
REVOKE TRUNCATE, REFERENCES, TRIGGER, DELETE ON TABLE role_requests FROM empulz_app;
