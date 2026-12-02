import crypto from "node:crypto";

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;
const DEV_FALLBACK_SECRET = "empulz-dev-oauth-encryption-key-change-me";

function resolveOAuthEncryptionKey(): Buffer {
  const configured =
    process.env.ENCRYPTION_SECRET?.trim() || process.env.APP_ENCRYPTION_KEY?.trim();
  if (!configured && process.env.NODE_ENV === "production") {
    throw new Error(
      "ENCRYPTION_SECRET or APP_ENCRYPTION_KEY is required in production for OAuth token encryption",
    );
  }
  const secret = configured || DEV_FALLBACK_SECRET;
  return crypto.createHash("sha256").update(secret).digest();
}

/**
 * Encrypts an OAuth access/refresh token using AES-256-GCM.
 */
export function encryptOAuthToken(token: string): string {
  const key = resolveOAuthEncryptionKey();
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv, {
    authTagLength: AUTH_TAG_LENGTH,
  });
  const encrypted = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString("hex")}:${authTag.toString("hex")}:${encrypted.toString("hex")}`;
}

/**
 * Decrypts an AES-256-GCM encrypted OAuth token produced by encryptOAuthToken.
 */
export function decryptOAuthToken(encrypted: string): string {
  const parts = encrypted.split(":");
  if (parts.length !== 3) {
    throw new Error("Invalid encrypted OAuth token format");
  }
  const [ivHex, tagHex, ciphertextHex] = parts;
  const iv = Buffer.from(ivHex!, "hex");
  const authTag = Buffer.from(tagHex!, "hex");
  const ciphertext = Buffer.from(ciphertextHex!, "hex");

  const key = resolveOAuthEncryptionKey();
  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv, {
    authTagLength: AUTH_TAG_LENGTH,
  });
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}
