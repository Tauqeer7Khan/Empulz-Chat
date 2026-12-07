-- Migration 0045: Phase 22 AI Channel Summaries ("Catch me up") & Search Insights

CREATE TABLE IF NOT EXISTS ai_summaries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  channel_id uuid NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message_count integer NOT NULL DEFAULT 0,
  from_message_id uuid REFERENCES messages(id) ON DELETE SET NULL,
  to_message_id uuid REFERENCES messages(id) ON DELETE SET NULL,
  summary_markdown text NOT NULL,
  key_decisions jsonb NOT NULL DEFAULT '[]'::jsonb,
  action_items jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ai_summaries_channel_time
  ON ai_summaries (workspace_id, channel_id, created_at DESC);

ALTER TABLE ai_summaries ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_summaries FORCE ROW LEVEL SECURITY;

CREATE POLICY ai_summaries_workspace_all ON ai_summaries
  FOR ALL
  USING (workspace_id = app_current_workspace_id())
  WITH CHECK (workspace_id = app_current_workspace_id());

GRANT SELECT, INSERT, UPDATE, DELETE
  ON ai_summaries
  TO empulz_app;
