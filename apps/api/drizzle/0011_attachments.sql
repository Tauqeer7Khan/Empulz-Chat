-- Migration 0011: attachments table with FORCE RLS and minimal grants

CREATE TABLE IF NOT EXISTS attachments (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  message_id uuid NULL REFERENCES messages(id) ON DELETE CASCADE,
  uploader_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  file_name varchar(255) NOT NULL,
  file_size integer NOT NULL CHECK (file_size >= 1 AND file_size <= 10485760),
  mime_type varchar(100) NOT NULL,
  storage_key text NOT NULL UNIQUE,
  status varchar(20) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ready')),
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_attachments_workspace_message
  ON attachments (workspace_id, message_id);

ALTER TABLE attachments ENABLE ROW LEVEL SECURITY;
ALTER TABLE attachments FORCE ROW LEVEL SECURITY;

CREATE POLICY attachments_tenant_all ON attachments
  FOR ALL
  USING (workspace_id = app_current_workspace_id())
  WITH CHECK (workspace_id = app_current_workspace_id());

GRANT SELECT, INSERT, UPDATE ON TABLE attachments TO empulz_app;
REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLE attachments FROM empulz_app;
