-- Migration 0043: Phase 18 Slash Commands Registry & Block Kit Interactive Blocks

CREATE TABLE IF NOT EXISTS slash_commands (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  command text NOT NULL CHECK (command ~ '^/[a-z0-9_-]{1,31}$'),
  description text NOT NULL,
  usage_hint text,
  webhook_url text NOT NULL,
  signing_secret text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  UNIQUE(workspace_id, command)
);

CREATE INDEX IF NOT EXISTS idx_slash_commands_workspace
  ON slash_commands (workspace_id, is_active);

ALTER TABLE slash_commands ENABLE ROW LEVEL SECURITY;
ALTER TABLE slash_commands FORCE ROW LEVEL SECURITY;

CREATE POLICY slash_commands_workspace_all ON slash_commands
  FOR ALL
  USING (workspace_id = app_current_workspace_id())
  WITH CHECK (workspace_id = app_current_workspace_id());

GRANT SELECT, INSERT, UPDATE, DELETE
  ON slash_commands
  TO empulz_app;

ALTER TABLE messages
  ADD COLUMN IF NOT EXISTS blocks jsonb DEFAULT NULL;
