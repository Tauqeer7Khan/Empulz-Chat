-- Migration 0012: email_verification_tokens table for production email verification flow

CREATE TABLE IF NOT EXISTS email_verification_tokens (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamp with time zone NOT NULL,
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_email_verification_tokens_user_id
  ON email_verification_tokens (user_id);

-- Minimal grants for account-level verification token lifecycle (no TRUNCATE/REFERENCES/TRIGGER)
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE email_verification_tokens TO empulz_app;
REVOKE TRUNCATE, REFERENCES, TRIGGER ON TABLE email_verification_tokens FROM empulz_app;
