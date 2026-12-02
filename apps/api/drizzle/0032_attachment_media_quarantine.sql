-- Migration 0032: Attachment media processing metadata and AV quarantine status

ALTER TABLE attachments
  ADD COLUMN IF NOT EXISTS thumbnail_storage_key text,
  ADD COLUMN IF NOT EXISTS width integer,
  ADD COLUMN IF NOT EXISTS height integer,
  ADD COLUMN IF NOT EXISTS quarantine_status varchar(20) NOT NULL DEFAULT 'pending';

ALTER TABLE attachments
  DROP CONSTRAINT IF EXISTS attachments_quarantine_status_check;

ALTER TABLE attachments
  ADD CONSTRAINT attachments_quarantine_status_check
  CHECK (quarantine_status IN ('pending', 'clean', 'infected'));

ALTER TABLE link_unfurls
  DROP CONSTRAINT IF EXISTS link_unfurls_provider_check;

ALTER TABLE link_unfurls
  ADD CONSTRAINT link_unfurls_provider_check
  CHECK (provider IN ('github', 'gdrive', 'generic'));

ALTER TABLE link_unfurls
  DROP CONSTRAINT IF EXISTS link_unfurls_kind_check;

ALTER TABLE link_unfurls
  ADD CONSTRAINT link_unfurls_kind_check
  CHECK (kind IN ('github_issue', 'github_pr', 'github_repo', 'gdrive_file', 'gdrive_doc', 'gdrive_sheet', 'gdrive_slides', 'generic_link'));

