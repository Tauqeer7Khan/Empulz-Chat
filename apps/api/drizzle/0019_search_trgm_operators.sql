-- Migration 0019: Enable pg_trgm extension and add partial GIN trigram index on non-deleted messages

CREATE EXTENSION IF NOT EXISTS "pg_trgm";

CREATE INDEX IF NOT EXISTS "idx_messages_body_trgm"
ON "messages"
USING gin ("body" gin_trgm_ops)
WHERE "deleted_at" IS NULL;

GRANT USAGE ON SCHEMA "public" TO "empulz_app";
