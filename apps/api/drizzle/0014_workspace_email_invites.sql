-- Migration 0014: email, role, and accepted_at columns on workspace_invites

ALTER TABLE workspace_invites
  ADD COLUMN IF NOT EXISTS email text,
  ADD COLUMN IF NOT EXISTS role text NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')),
  ADD COLUMN IF NOT EXISTS accepted_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_workspace_invites_email
  ON workspace_invites(workspace_id, email)
  WHERE email IS NOT NULL;
