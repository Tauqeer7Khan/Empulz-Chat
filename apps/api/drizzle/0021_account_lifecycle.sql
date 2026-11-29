-- Migration 0021: data_export_jobs table for GDPR account data exports

CREATE TABLE IF NOT EXISTS data_export_jobs (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status varchar(32) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'completed', 'failed')),
  storage_key varchar(512),
  download_url text,
  expires_at timestamp with time zone,
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_data_export_jobs_user_created
  ON data_export_jobs (user_id, created_at DESC);

-- Minimal grants for account-level data export lifecycle
GRANT SELECT, INSERT, UPDATE ON TABLE data_export_jobs TO empulz_app;
REVOKE TRUNCATE, REFERENCES, TRIGGER, DELETE ON TABLE data_export_jobs FROM empulz_app;
