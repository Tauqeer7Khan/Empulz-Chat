import crypto from "node:crypto";

export const WEBHOOK_TOKEN_PREFIX = "whk_live_";

export function hashWebhookToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}

/**
 * Generates a high-entropy incoming webhook token (`whk_live_` + 64 hex chars),
 * its 12-char display prefix, and its SHA-256 hash for storage.
 */
export function generateWebhookToken(): {
  rawToken: string;
  tokenPrefix: string;
  tokenHash: string;
} {
  const rawToken = `${WEBHOOK_TOKEN_PREFIX}${crypto.randomBytes(32).toString("hex")}`;
  return {
    rawToken,
    tokenPrefix: rawToken.slice(0, 12),
    tokenHash: hashWebhookToken(rawToken),
  };
}
