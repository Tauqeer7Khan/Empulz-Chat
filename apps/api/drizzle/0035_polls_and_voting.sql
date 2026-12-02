-- Migration 0035: Native Polls & Real-Time Voting Engine

ALTER TABLE messages
  DROP CONSTRAINT IF EXISTS messages_kind_check;

ALTER TABLE messages
  ADD CONSTRAINT messages_kind_check
  CHECK (kind IN ('user', 'system', 'poll'));

CREATE TABLE IF NOT EXISTS polls (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  channel_id uuid NOT NULL,
  message_id uuid NOT NULL UNIQUE REFERENCES messages(id) ON DELETE CASCADE,
  creator_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  question text NOT NULL,
  is_multiple_choice boolean NOT NULL DEFAULT false,
  is_anonymous boolean NOT NULL DEFAULT false,
  closed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT polls_channel_fk FOREIGN KEY (channel_id, workspace_id)
    REFERENCES channels (id, workspace_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_polls_workspace_channel
  ON polls (workspace_id, channel_id, created_at DESC);

CREATE TABLE IF NOT EXISTS poll_options (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  poll_id uuid NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
  text text NOT NULL,
  position integer NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_poll_options_poll_pos
  ON poll_options (poll_id, position ASC);

CREATE TABLE IF NOT EXISTS poll_votes (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  poll_id uuid NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
  option_id uuid NOT NULL REFERENCES poll_options(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT poll_votes_unique_user_option UNIQUE (poll_id, option_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_poll_votes_poll_option
  ON poll_votes (poll_id, option_id);

ALTER TABLE polls ENABLE ROW LEVEL SECURITY;
ALTER TABLE polls FORCE ROW LEVEL SECURITY;

CREATE POLICY polls_tenant_all ON polls
  FOR ALL
  USING (workspace_id = app_current_workspace_id())
  WITH CHECK (workspace_id = app_current_workspace_id());

ALTER TABLE poll_options ENABLE ROW LEVEL SECURITY;
ALTER TABLE poll_options FORCE ROW LEVEL SECURITY;

CREATE POLICY poll_options_tenant_all ON poll_options
  FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM polls p
      WHERE p.id = poll_id AND p.workspace_id = app_current_workspace_id()
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM polls p
      WHERE p.id = poll_id AND p.workspace_id = app_current_workspace_id()
    )
  );

ALTER TABLE poll_votes ENABLE ROW LEVEL SECURITY;
ALTER TABLE poll_votes FORCE ROW LEVEL SECURITY;

CREATE POLICY poll_votes_tenant_all ON poll_votes
  FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM polls p
      WHERE p.id = poll_id AND p.workspace_id = app_current_workspace_id()
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM polls p
      WHERE p.id = poll_id AND p.workspace_id = app_current_workspace_id()
    )
  );

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE polls, poll_options, poll_votes TO empulz_app;
