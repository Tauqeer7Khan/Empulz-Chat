-- Migration 0042: Phase 12 Backfill (User Timeout / Mute and Moderation Actions)

ALTER TABLE workspace_members
  ADD COLUMN IF NOT EXISTS timeout_until timestamp with time zone DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS timeout_reason text DEFAULT NULL;

CREATE INDEX IF NOT EXISTS idx_workspace_members_timeout
  ON workspace_members (workspace_id, user_id, timeout_until)
  WHERE timeout_until IS NOT NULL;

CREATE TABLE IF NOT EXISTS moderation_actions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  target_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  actor_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  action_type text NOT NULL,
  duration_seconds integer,
  reason text,
  expires_at timestamp with time zone,
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_moderation_workspace_target
  ON moderation_actions (workspace_id, target_user_id, created_at DESC);

ALTER TABLE moderation_actions ENABLE ROW LEVEL SECURITY;
ALTER TABLE moderation_actions FORCE ROW LEVEL SECURITY;

CREATE POLICY moderation_actions_workspace_all ON moderation_actions
  FOR ALL
  USING (workspace_id = app_current_workspace_id())
  WITH CHECK (workspace_id = app_current_workspace_id());

GRANT SELECT, INSERT, UPDATE, DELETE
  ON moderation_actions
  TO empulz_app;
