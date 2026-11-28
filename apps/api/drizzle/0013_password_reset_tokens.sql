-- Migration 0013: password_reset_tokens table for production forgot/reset password flow

CREATE TABLE IF NOT EXISTS password_reset_tokens (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamp with time zone NOT NULL,
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_user_id
  ON password_reset_tokens (user_id);

CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_token_hash
  ON password_reset_tokens (token_hash);

-- Minimal grants for account-level reset token lifecycle (no TRUNCATE/REFERENCES/TRIGGER)
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE password_reset_tokens TO empulz_app;
REVOKE TRUNCATE, REFERENCES, TRIGGER ON TABLE password_reset_tokens FROM empulz_app;
