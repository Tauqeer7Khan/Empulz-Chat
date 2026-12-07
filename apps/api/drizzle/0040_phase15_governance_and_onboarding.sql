-- Migration 0040: Phase 15 Governance (Domain Auto-Join, Invite Allowlist, Guest Expiry) & Onboarding

CREATE TABLE IF NOT EXISTS email_domain_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  domain text NOT NULL,
  auto_join_enabled boolean NOT NULL DEFAULT true,
  default_role_id uuid REFERENCES roles(id) ON DELETE SET NULL,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  UNIQUE(workspace_id, domain)
);

CREATE INDEX IF NOT EXISTS idx_email_domain_rules_domain
  ON email_domain_rules (domain)
  WHERE auto_join_enabled = true;

ALTER TABLE email_domain_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_domain_rules FORCE ROW LEVEL SECURITY;

CREATE POLICY email_domain_rules_workspace_all ON email_domain_rules
  FOR ALL
  USING (workspace_id = app_current_workspace_id())
  WITH CHECK (workspace_id = app_current_workspace_id());

GRANT SELECT, INSERT, UPDATE, DELETE
  ON email_domain_rules
  TO empulz_app;

CREATE TABLE IF NOT EXISTS invite_allowlist (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  domain_or_email text NOT NULL,
  created_by uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  UNIQUE(workspace_id, domain_or_email)
);

CREATE INDEX IF NOT EXISTS idx_invite_allowlist_workspace
  ON invite_allowlist (workspace_id);

ALTER TABLE invite_allowlist ENABLE ROW LEVEL SECURITY;
ALTER TABLE invite_allowlist FORCE ROW LEVEL SECURITY;

CREATE POLICY invite_allowlist_workspace_all ON invite_allowlist
  FOR ALL
  USING (workspace_id = app_current_workspace_id())
  WITH CHECK (workspace_id = app_current_workspace_id());

GRANT SELECT, INSERT, UPDATE, DELETE
  ON invite_allowlist
  TO empulz_app;

ALTER TABLE workspace_members
  ADD COLUMN IF NOT EXISTS guest_expires_at timestamp with time zone DEFAULT NULL;

CREATE INDEX IF NOT EXISTS idx_workspace_members_guest_expiry
  ON workspace_members (guest_expires_at)
  WHERE guest_expires_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS workspace_onboarding_steps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  step_key text NOT NULL,
  title text NOT NULL,
  description text NOT NULL,
  target_url text,
  sort_order integer NOT NULL DEFAULT 0,
  is_required boolean NOT NULL DEFAULT false,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  UNIQUE(workspace_id, step_key)
);

CREATE INDEX IF NOT EXISTS idx_workspace_onboarding_steps_workspace_order
  ON workspace_onboarding_steps (workspace_id, sort_order);

ALTER TABLE workspace_onboarding_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_onboarding_steps FORCE ROW LEVEL SECURITY;

CREATE POLICY workspace_onboarding_steps_workspace_all ON workspace_onboarding_steps
  FOR ALL
  USING (workspace_id = app_current_workspace_id())
  WITH CHECK (workspace_id = app_current_workspace_id());

GRANT SELECT, INSERT, UPDATE, DELETE
  ON workspace_onboarding_steps
  TO empulz_app;

CREATE TABLE IF NOT EXISTS user_onboarding_progress (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  step_key text NOT NULL,
  completed_at timestamp with time zone NOT NULL DEFAULT now(),
  UNIQUE(workspace_id, user_id, step_key)
);

CREATE INDEX IF NOT EXISTS idx_user_onboarding_progress_workspace_user
  ON user_onboarding_progress (workspace_id, user_id);

ALTER TABLE user_onboarding_progress ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_onboarding_progress FORCE ROW LEVEL SECURITY;

CREATE POLICY user_onboarding_progress_workspace_all ON user_onboarding_progress
  FOR ALL
  USING (workspace_id = app_current_workspace_id())
  WITH CHECK (workspace_id = app_current_workspace_id());

GRANT SELECT, INSERT, UPDATE, DELETE
  ON user_onboarding_progress
  TO empulz_app;

CREATE OR REPLACE FUNCTION revoke_expired_guest_memberships()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  revoked_count integer;
BEGIN
  DELETE FROM workspace_members
  WHERE guest_expires_at IS NOT NULL
    AND guest_expires_at < now();
  GET DIAGNOSTICS revoked_count = ROW_COUNT;
  RETURN revoked_count;
END;
$$;

GRANT EXECUTE ON FUNCTION revoke_expired_guest_memberships() TO empulz_app;

CREATE OR REPLACE FUNCTION find_auto_join_workspaces_by_domain(target_domain text)
RETURNS TABLE(workspace_id uuid, default_role_id uuid)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT workspace_id, default_role_id
  FROM email_domain_rules
  WHERE domain = lower(target_domain)
    AND auto_join_enabled = true;
$$;

GRANT EXECUTE ON FUNCTION find_auto_join_workspaces_by_domain(text) TO empulz_app;

CREATE OR REPLACE FUNCTION find_workspaces_with_expired_guests()
RETURNS TABLE(workspace_id uuid)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT DISTINCT workspace_id
  FROM workspace_members
  WHERE guest_expires_at IS NOT NULL
    AND guest_expires_at < now();
$$;

GRANT EXECUTE ON FUNCTION find_workspaces_with_expired_guests() TO empulz_app;
