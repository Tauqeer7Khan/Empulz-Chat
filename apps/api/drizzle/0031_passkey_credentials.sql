-- Migration 0031: Passkey (WebAuthn) Credentials

CREATE TABLE IF NOT EXISTS passkey_credentials (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  credential_id text NOT NULL UNIQUE,
  public_key text NOT NULL,
  counter bigint NOT NULL DEFAULT 0,
  transports text[] NOT NULL DEFAULT '{}',
  name text NOT NULL DEFAULT 'Passkey',
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_passkey_credentials_user_id
  ON passkey_credentials (user_id);

ALTER TABLE passkey_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE passkey_credentials FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS passkey_credentials_user_isolation ON passkey_credentials;
CREATE POLICY passkey_credentials_user_isolation
  ON passkey_credentials
  FOR ALL
  USING (user_id = app_current_user_id())
  WITH CHECK (user_id = app_current_user_id());

DROP POLICY IF EXISTS passkey_credentials_lookup ON passkey_credentials;
CREATE POLICY passkey_credentials_lookup
  ON passkey_credentials
  FOR SELECT
  USING (
    NULLIF(current_setting('app.passkey_credential_id', true), '') IS NOT NULL
    AND credential_id = current_setting('app.passkey_credential_id', true)
  );

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE passkey_credentials TO empulz_app;
