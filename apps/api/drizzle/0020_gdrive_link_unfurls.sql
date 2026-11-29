-- Migration 0020: Add provider column and expand kind constraint on link_unfurls for Google Drive previews

ALTER TABLE "link_unfurls"
  ADD COLUMN IF NOT EXISTS "provider" text NOT NULL DEFAULT 'github';

ALTER TABLE "link_unfurls"
  DROP CONSTRAINT IF EXISTS "link_unfurls_provider_check";

ALTER TABLE "link_unfurls"
  ADD CONSTRAINT "link_unfurls_provider_check"
  CHECK ("provider" IN ('github', 'gdrive'));

ALTER TABLE "link_unfurls"
  DROP CONSTRAINT IF EXISTS "link_unfurls_kind_check";

ALTER TABLE "link_unfurls"
  ADD CONSTRAINT "link_unfurls_kind_check"
  CHECK ("kind" IN ('github_issue', 'github_pr', 'github_repo', 'gdrive_file', 'gdrive_doc', 'gdrive_sheet', 'gdrive_slides'));
