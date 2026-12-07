-- Migration 0044: Phase 20 Workspace Import Jobs (Slack & Pumble Importer)

CREATE TABLE IF NOT EXISTS workspace_import_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  source_type text NOT NULL CHECK (source_type IN ('slack', 'pumble')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'completed', 'failed')),
  total_channels integer NOT NULL DEFAULT 0,
  total_messages integer NOT NULL DEFAULT 0,
  total_users integer NOT NULL DEFAULT 0,
  imported_channels integer NOT NULL DEFAULT 0,
  imported_messages integer NOT NULL DEFAULT 0,
  imported_users integer NOT NULL DEFAULT 0,
  error_message text,
  file_storage_key text NOT NULL,
  created_by uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  completed_at timestamp with time zone
);

CREATE INDEX IF NOT EXISTS idx_import_jobs_workspace
  ON workspace_import_jobs (workspace_id, created_at DESC);

ALTER TABLE workspace_import_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_import_jobs FORCE ROW LEVEL SECURITY;

CREATE POLICY workspace_import_jobs_workspace_all ON workspace_import_jobs
  FOR ALL
  USING (workspace_id = app_current_workspace_id())
  WITH CHECK (workspace_id = app_current_workspace_id());

GRANT SELECT, INSERT, UPDATE, DELETE
  ON workspace_import_jobs
  TO empulz_app;
