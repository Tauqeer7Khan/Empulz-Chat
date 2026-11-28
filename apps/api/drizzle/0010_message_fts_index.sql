-- Migration 0010: Partial GIN index for English full-text search on non-deleted messages

CREATE INDEX IF NOT EXISTS "messages_content_fts_idx"
ON "messages"
USING gin (to_tsvector('english', "body"))
WHERE "deleted_at" IS NULL;
