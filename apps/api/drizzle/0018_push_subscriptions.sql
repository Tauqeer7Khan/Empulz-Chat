-- Migration 0018: push_subscriptions table for Web Push notifications

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint text NOT NULL UNIQUE,
  p256dh text NOT NULL,
  auth text NOT NULL,
  user_agent text DEFAULT NULL,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user_id
  ON push_subscriptions (user_id);

-- Minimal grants for account-level push subscription lifecycle (no TRUNCATE/REFERENCES/TRIGGER)
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE push_subscriptions TO empulz_app;
REVOKE TRUNCATE, REFERENCES, TRIGGER ON TABLE push_subscriptions FROM empulz_app;
