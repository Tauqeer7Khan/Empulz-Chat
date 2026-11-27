-- Migration 0003: sessions table, nullable audit_logs.workspace_id, and updated audit RLS policies

-- 1. Make audit_logs.workspace_id nullable for account-level events (signup, login, logout)
ALTER TABLE audit_logs ALTER COLUMN workspace_id DROP NOT NULL;

-- 2. Drop legacy audit_logs RLS policies and apply dual workspace/account-level policies
DROP POLICY IF EXISTS audit_logs_select ON audit_logs;
DROP POLICY IF EXISTS audit_logs_insert ON audit_logs;

CREATE POLICY audit_logs_select ON audit_logs
  FOR SELECT
  USING (
    workspace_id = app_current_workspace_id()
    OR (workspace_id IS NULL AND actor_id = app_current_user_id())
  );

CREATE POLICY audit_logs_insert ON audit_logs
  FOR INSERT
  WITH CHECK (
    workspace_id = app_current_workspace_id()
    OR workspace_id IS NULL
  );

-- 3. Create sessions table for token-hash session tracking (account-level, no tenant RLS)
CREATE TABLE IF NOT EXISTS sessions (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  refresh_token_hash text NOT NULL,
  prev_refresh_token_hash text,
  ip_address text,
  user_agent text,
  mfa_verified_at timestamp with time zone,
  revoked_at timestamp with time zone,
  expires_at timestamp with time zone NOT NULL,
  last_seen_at timestamp with time zone NOT NULL DEFAULT now(),
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_sessions_refresh_token_hash ON sessions(refresh_token_hash);
CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);

-- 4. Minimal grants for empulz_app on sessions (SELECT, INSERT, UPDATE only; NO DELETE)
GRANT SELECT, INSERT, UPDATE ON TABLE sessions TO empulz_app;
REVOKE DELETE, TRUNCATE ON TABLE sessions FROM empulz_app;
