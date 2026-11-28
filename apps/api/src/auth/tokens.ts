import crypto from "node:crypto";

/**
 * Generates an opaque 256-bit cryptographically random token (64 hex characters).
 */
export function generateOpaqueToken(): string {
  return crypto.randomBytes(32).toString("hex");
}

/**
 * Computes an HMAC-SHA256 hash of a refresh token using the JWT_REFRESH_SECRET.
 */
export function hashRefreshToken(token: string, secret: string): string {
  return crypto.createHmac("sha256", secret).update(token).digest("hex");
}

/**
 * Computes a SHA-256 hash of a normalized email address for privacy-safe audit logging.
 */
export function hashEmail(email: string): string {
  return crypto.createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
}

/**
 * Computes a SHA-256 hash of a raw email verification token before database lookup/storage.
 */
export function hashVerificationToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}
