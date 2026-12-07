-- Migration 0041: Phase 16 Admin Analytics Daily Rollups

CREATE TABLE IF NOT EXISTS analytics_daily_rollups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  date date NOT NULL,
  daily_active_users integer NOT NULL DEFAULT 0,
  total_messages integer NOT NULL DEFAULT 0,
  public_messages integer NOT NULL DEFAULT 0,
  private_messages integer NOT NULL DEFAULT 0,
  dm_messages integer NOT NULL DEFAULT 0,
  files_uploaded integer NOT NULL DEFAULT 0,
  top_channels jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  UNIQUE(workspace_id, date)
);

CREATE INDEX IF NOT EXISTS idx_analytics_workspace_date
  ON analytics_daily_rollups (workspace_id, date DESC);

ALTER TABLE analytics_daily_rollups ENABLE ROW LEVEL SECURITY;
ALTER TABLE analytics_daily_rollups FORCE ROW LEVEL SECURITY;

CREATE POLICY analytics_daily_rollups_workspace_all ON analytics_daily_rollups
  FOR ALL
  USING (workspace_id = app_current_workspace_id())
  WITH CHECK (workspace_id = app_current_workspace_id());

GRANT SELECT, INSERT, UPDATE, DELETE
  ON analytics_daily_rollups
  TO empulz_app;

CREATE OR REPLACE FUNCTION compute_daily_analytics_rollup(target_date date)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  day_start timestamp with time zone := (target_date::timestamp AT TIME ZONE 'UTC');
  day_end timestamp with time zone := ((target_date + 1)::timestamp AT TIME ZONE 'UTC');
  processed_count integer := 0;
  ws record;
  v_dau integer;
  v_total_messages integer;
  v_public_messages integer;
  v_private_messages integer;
  v_dm_messages integer;
  v_files_uploaded integer;
  v_top_channels jsonb;
BEGIN
  FOR ws IN SELECT id FROM workspaces LOOP
    SELECT COUNT(DISTINCT actor_user_id)::integer
    INTO v_dau
    FROM (
      SELECT m.author_id AS actor_user_id
      FROM messages m
      WHERE m.workspace_id = ws.id
        AND m.deleted_at IS NULL
        AND m.created_at >= day_start
        AND m.created_at < day_end
      UNION
      SELECT a.actor_id AS actor_user_id
      FROM audit_logs a
      WHERE a.workspace_id = ws.id
        AND a.actor_id IS NOT NULL
        AND a.created_at >= day_start
        AND a.created_at < day_end
    ) active_actors;

    SELECT
      COUNT(*)::integer,
      COUNT(*) FILTER (WHERE c.type = 'public')::integer,
      COUNT(*) FILTER (WHERE c.type = 'private')::integer,
      COUNT(*) FILTER (WHERE c.type IN ('dm', 'mpim'))::integer
    INTO
      v_total_messages,
      v_public_messages,
      v_private_messages,
      v_dm_messages
    FROM messages m
    JOIN channels c ON c.id = m.channel_id
    WHERE m.workspace_id = ws.id
      AND m.deleted_at IS NULL
      AND m.created_at >= day_start
      AND m.created_at < day_end;

    SELECT COUNT(*)::integer
    INTO v_files_uploaded
    FROM attachments att
    WHERE att.workspace_id = ws.id
      AND att.status = 'ready'
      AND att.created_at >= day_start
      AND att.created_at < day_end;

    SELECT COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'channelId', tc.channel_id,
          'name', tc.channel_name,
          'messageCount', tc.msg_count
        )
        ORDER BY tc.msg_count DESC, tc.channel_name ASC
      ),
      '[]'::jsonb
    )
    INTO v_top_channels
    FROM (
      SELECT
        c.id AS channel_id,
        COALESCE(c.name, 'unnamed') AS channel_name,
        COUNT(*)::integer AS msg_count
      FROM messages m
      JOIN channels c ON c.id = m.channel_id
      WHERE m.workspace_id = ws.id
        AND m.deleted_at IS NULL
        AND m.created_at >= day_start
        AND m.created_at < day_end
        AND c.type IN ('public', 'private')
      GROUP BY c.id, c.name
      ORDER BY msg_count DESC, c.name ASC
      LIMIT 5
    ) tc;

    INSERT INTO analytics_daily_rollups (
      workspace_id,
      date,
      daily_active_users,
      total_messages,
      public_messages,
      private_messages,
      dm_messages,
      files_uploaded,
      top_channels,
      created_at,
      updated_at
    ) VALUES (
      ws.id,
      target_date,
      COALESCE(v_dau, 0),
      COALESCE(v_total_messages, 0),
      COALESCE(v_public_messages, 0),
      COALESCE(v_private_messages, 0),
      COALESCE(v_dm_messages, 0),
      COALESCE(v_files_uploaded, 0),
      COALESCE(v_top_channels, '[]'::jsonb),
      now(),
      now()
    )
    ON CONFLICT (workspace_id, date)
    DO UPDATE SET
      daily_active_users = EXCLUDED.daily_active_users,
      total_messages = EXCLUDED.total_messages,
      public_messages = EXCLUDED.public_messages,
      private_messages = EXCLUDED.private_messages,
      dm_messages = EXCLUDED.dm_messages,
      files_uploaded = EXCLUDED.files_uploaded,
      top_channels = EXCLUDED.top_channels,
      updated_at = now();

    processed_count := processed_count + 1;
  END LOOP;

  RETURN processed_count;
END;
$$;

GRANT EXECUTE ON FUNCTION compute_daily_analytics_rollup(date) TO empulz_app;
