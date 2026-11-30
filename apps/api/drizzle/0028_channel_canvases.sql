-- Migration 0028: channel_canvases and canvas_versions tables (Phase 13.1)

CREATE TABLE IF NOT EXISTS channel_canvases (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  channel_id uuid NOT NULL,
  content jsonb NOT NULL,
  version integer NOT NULL,
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT channel_canvases_channel_unique UNIQUE (channel_id),
  CONSTRAINT channel_canvases_id_workspace_unique UNIQUE (id, workspace_id),
  CONSTRAINT channel_canvases_channel_fk FOREIGN KEY (channel_id, workspace_id)
    REFERENCES channels (id, workspace_id) ON DELETE CASCADE,
  CONSTRAINT channel_canvases_version_check CHECK (version >= 1),
  CONSTRAINT channel_canvases_content_check CHECK (
    jsonb_typeof(content) = 'object'
    AND content->>'format' = 'markdown-lite'
    AND jsonb_typeof(content->'text') = 'string'
    AND length(content->>'text') <= 100000
  )
);

-- TODO(13.x): version retention worker
CREATE TABLE IF NOT EXISTS canvas_versions (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  canvas_id uuid NOT NULL,
  content jsonb NOT NULL,
  version integer NOT NULL,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT canvas_versions_canvas_version_unique UNIQUE (canvas_id, version),
  CONSTRAINT canvas_versions_canvas_fk FOREIGN KEY (canvas_id, workspace_id)
    REFERENCES channel_canvases (id, workspace_id) ON DELETE CASCADE,
  CONSTRAINT canvas_versions_version_check CHECK (version >= 1),
  CONSTRAINT canvas_versions_content_check CHECK (
    jsonb_typeof(content) = 'object'
    AND content->>'format' = 'markdown-lite'
    AND jsonb_typeof(content->'text') = 'string'
    AND length(content->>'text') <= 100000
  )
);

CREATE INDEX IF NOT EXISTS idx_canvas_versions_canvas_id_desc
  ON canvas_versions (canvas_id, id DESC);

ALTER TABLE channel_canvases ENABLE ROW LEVEL SECURITY;
ALTER TABLE channel_canvases FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS channel_canvases_tenant_all ON channel_canvases;
CREATE POLICY channel_canvases_tenant_all ON channel_canvases
  FOR ALL
  USING (workspace_id = app_current_workspace_id())
  WITH CHECK (workspace_id = app_current_workspace_id());

ALTER TABLE canvas_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE canvas_versions FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS canvas_versions_tenant_all ON canvas_versions;
CREATE POLICY canvas_versions_tenant_all ON canvas_versions
  FOR ALL
  USING (workspace_id = app_current_workspace_id())
  WITH CHECK (workspace_id = app_current_workspace_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE channel_canvases, canvas_versions TO empulz_app;
REVOKE TRUNCATE, REFERENCES, TRIGGER ON TABLE channel_canvases, canvas_versions FROM empulz_app;
