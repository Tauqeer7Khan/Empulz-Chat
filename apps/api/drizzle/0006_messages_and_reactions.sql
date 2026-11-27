-- Migration 0006: messages, message_edits, message_reactions, message_mentions with RLS and minimal grants

-- 1. Create messages table
CREATE TABLE IF NOT EXISTS messages (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  channel_id uuid NOT NULL,
  author_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_msg_id uuid NOT NULL,
  kind text NOT NULL DEFAULT 'user' CHECK (kind IN ('user', 'system')),
  body text NOT NULL CHECK (char_length(body) <= 4000),
  parent_message_id uuid REFERENCES messages(id) ON DELETE SET NULL,
  reply_count integer NOT NULL DEFAULT 0,
  latest_reply_at timestamp with time zone,
  edited_at timestamp with time zone,
  deleted_at timestamp with time zone,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT messages_id_workspace_id_unique UNIQUE (id, workspace_id),
  CONSTRAINT messages_channel_author_client_unique UNIQUE (channel_id, author_id, client_msg_id),
  FOREIGN KEY (channel_id, workspace_id) REFERENCES channels (id, workspace_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_messages_channel_id_desc ON messages (channel_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_messages_workspace_id ON messages (workspace_id);

-- 2. Create message_edits table (insert-only edit history)
CREATE TABLE IF NOT EXISTS message_edits (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  message_id uuid NOT NULL,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  previous_body text NOT NULL CHECK (char_length(previous_body) <= 4000),
  edited_by uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  edited_at timestamp with time zone NOT NULL DEFAULT now(),
  FOREIGN KEY (message_id, workspace_id) REFERENCES messages (id, workspace_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_message_edits_message_id ON message_edits (message_id, id DESC);

-- 3. Create message_reactions table
CREATE TABLE IF NOT EXISTS message_reactions (
  message_id uuid NOT NULL,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  emoji text NOT NULL CHECK (octet_length(emoji) BETWEEN 1 AND 32),
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY (message_id, user_id, emoji),
  FOREIGN KEY (message_id, workspace_id) REFERENCES messages (id, workspace_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_message_reactions_workspace_msg ON message_reactions (workspace_id, message_id);

-- 4. Create message_mentions table
CREATE TABLE IF NOT EXISTS message_mentions (
  message_id uuid NOT NULL,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  channel_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (message_id, user_id),
  FOREIGN KEY (message_id, workspace_id) REFERENCES messages (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (channel_id, workspace_id) REFERENCES channels (id, workspace_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_message_mentions_channel_user_msg ON message_mentions (channel_id, user_id, message_id);

-- 5. Enable and FORCE Row Level Security on all 4 tables
ALTER TABLE messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE messages FORCE ROW LEVEL SECURITY;

ALTER TABLE message_edits ENABLE ROW LEVEL SECURITY;
ALTER TABLE message_edits FORCE ROW LEVEL SECURITY;

ALTER TABLE message_reactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE message_reactions FORCE ROW LEVEL SECURITY;

ALTER TABLE message_mentions ENABLE ROW LEVEL SECURITY;
ALTER TABLE message_mentions FORCE ROW LEVEL SECURITY;

-- 6. Strict tenant isolation policies
CREATE POLICY messages_tenant_all ON messages
  FOR ALL
  USING (workspace_id = app_current_workspace_id())
  WITH CHECK (workspace_id = app_current_workspace_id());

CREATE POLICY message_edits_tenant_all ON message_edits
  FOR ALL
  USING (workspace_id = app_current_workspace_id())
  WITH CHECK (workspace_id = app_current_workspace_id());

CREATE POLICY message_reactions_tenant_all ON message_reactions
  FOR ALL
  USING (workspace_id = app_current_workspace_id())
  WITH CHECK (workspace_id = app_current_workspace_id());

CREATE POLICY message_mentions_tenant_all ON message_mentions
  FOR ALL
  USING (workspace_id = app_current_workspace_id())
  WITH CHECK (workspace_id = app_current_workspace_id());

-- 7. Minimal privileges for empulz_app
GRANT SELECT, INSERT, UPDATE ON TABLE messages TO empulz_app;
REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLE messages FROM empulz_app;

GRANT SELECT, INSERT ON TABLE message_edits TO empulz_app;
REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLE message_edits FROM empulz_app;

GRANT SELECT, INSERT, DELETE ON TABLE message_reactions TO empulz_app;
REVOKE UPDATE, TRUNCATE, REFERENCES, TRIGGER ON TABLE message_reactions FROM empulz_app;

GRANT SELECT, INSERT ON TABLE message_mentions TO empulz_app;
REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLE message_mentions FROM empulz_app;
