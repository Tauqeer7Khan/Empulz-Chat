-- Migration 0024: saved_messages (bookmarks) and message_reminders tables

CREATE TABLE IF NOT EXISTS saved_messages (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message_id uuid NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  note text,
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_saved_messages_user_message
  ON saved_messages (user_id, message_id);

CREATE INDEX IF NOT EXISTS idx_saved_messages_user_created
  ON saved_messages (workspace_id, user_id, id DESC);

ALTER TABLE saved_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE saved_messages FORCE ROW LEVEL SECURITY;

CREATE POLICY saved_messages_tenant_user_all ON saved_messages
  FOR ALL
  USING (workspace_id = app_current_workspace_id() AND user_id = app_current_user_id())
  WITH CHECK (workspace_id = app_current_workspace_id() AND user_id = app_current_user_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE saved_messages TO empulz_app;
REVOKE TRUNCATE, REFERENCES, TRIGGER ON TABLE saved_messages FROM empulz_app;

CREATE TABLE IF NOT EXISTS message_reminders (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message_id uuid NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  due_at timestamp with time zone NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed', 'cancelled')),
  bullmq_job_id text,
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_message_reminders_due
  ON message_reminders (status, due_at);

CREATE INDEX IF NOT EXISTS idx_message_reminders_workspace_user
  ON message_reminders (workspace_id, user_id, status, due_at);

ALTER TABLE message_reminders ENABLE ROW LEVEL SECURITY;
ALTER TABLE message_reminders FORCE ROW LEVEL SECURITY;

CREATE POLICY message_reminders_tenant_all ON message_reminders
  FOR ALL
  USING (workspace_id = app_current_workspace_id())
  WITH CHECK (workspace_id = app_current_workspace_id());

GRANT SELECT, INSERT, UPDATE ON TABLE message_reminders TO empulz_app;
REVOKE TRUNCATE, REFERENCES, TRIGGER, DELETE ON TABLE message_reminders FROM empulz_app;
