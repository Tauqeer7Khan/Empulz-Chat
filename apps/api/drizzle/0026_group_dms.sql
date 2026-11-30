ALTER TABLE channels
  ADD COLUMN IF NOT EXISTS is_group_dm BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE channels
  DROP CONSTRAINT IF EXISTS channels_dm_and_name_check;

ALTER TABLE channels
  ADD CONSTRAINT channels_dm_and_name_check CHECK (
    (type = 'dm' AND is_group_dm = false AND name IS NULL AND dm_hash IS NOT NULL)
    OR (type = 'dm' AND is_group_dm = true AND dm_hash IS NULL)
    OR (type <> 'dm' AND is_group_dm = false AND name ~ '^[a-z0-9][a-z0-9_-]{0,79}$' AND dm_hash IS NULL)
  );

CREATE INDEX IF NOT EXISTS idx_channels_group_dm
  ON channels (workspace_id)
  WHERE is_group_dm = true;

GRANT SELECT, INSERT, UPDATE ON channels TO empulz_app;
REVOKE DELETE ON channels FROM empulz_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON channel_members TO empulz_app;
