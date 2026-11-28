import crypto from "node:crypto";

const CIPHERTEXT_PREFIX = "v1";
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;
const KEY_BYTES = 32;

export interface OAuthTokenAad {
  workspaceId: string;
  userId: string;
  provider: string;
}

export class TokenEncryptionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TokenEncryptionError";
  }
}

export class TokenDecryptionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TokenDecryptionError";
  }
}

function decodeKey(
  keyBase64: string,
  ErrorCtor: typeof TokenEncryptionError | typeof TokenDecryptionError,
): Buffer {
  if (!keyBase64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(keyBase64)) {
    throw new ErrorCtor("Encryption key must be a valid base64 string");
  }
  const key = Buffer.from(keyBase64, "base64");
  if (key.length !== KEY_BYTES) {
    throw new ErrorCtor(`Encryption key must decode to ${KEY_BYTES} bytes`);
  }
  return key;
}

function buildAad(
  aad: OAuthTokenAad,
  ErrorCtor: typeof TokenEncryptionError | typeof TokenDecryptionError,
): Buffer {
  if (!aad.workspaceId || !aad.userId || !aad.provider) {
    throw new ErrorCtor("AAD context requires workspaceId, userId, and provider");
  }
  if (aad.workspaceId.includes(":") || aad.userId.includes(":") || aad.provider.includes(":")) {
    throw new ErrorCtor("AAD context fields cannot contain ':'");
  }
  return Buffer.from(`${aad.workspaceId}:${aad.userId}:${aad.provider}`, "utf8");
}

/**
 * Encrypts an OAuth token with AES-256-GCM bound to tenant/user/provider AAD.
 */
export function encryptOAuthToken(
  plaintext: string,
  keyBase64: string,
  aad: OAuthTokenAad,
): string {
  if (typeof plaintext !== "string" || plaintext.length === 0) {
    throw new TokenEncryptionError("Token plaintext must be a non-empty string");
  }

  const key = decodeKey(keyBase64, TokenEncryptionError);
  const aadBuffer = buildAad(aad, TokenEncryptionError);
  const iv = crypto.randomBytes(IV_BYTES);

  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv, {
    authTagLength: AUTH_TAG_BYTES,
  });
  cipher.setAAD(aadBuffer);

  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return `${CIPHERTEXT_PREFIX}:${iv.toString("base64")}:${authTag.toString("base64")}:${ciphertext.toString("base64")}`;
}

/**
 * Decrypts and authenticates an AES-256-GCM encrypted OAuth token.
 */
export function decryptOAuthToken(payload: string, keyBase64: string, aad: OAuthTokenAad): string {
  if (typeof payload !== "string") {
    throw new TokenDecryptionError("Encrypted token payload must be a string");
  }

  const parts = payload.split(":");
  if (parts.length !== 4 || parts[0] !== CIPHERTEXT_PREFIX) {
    throw new TokenDecryptionError("Invalid encrypted token format");
  }

  const [, ivB64, tagB64, ctB64] = parts;
  if (!ivB64 || !tagB64 || !ctB64) {
    throw new TokenDecryptionError("Encrypted token payload is incomplete");
  }

  const key = decodeKey(keyBase64, TokenDecryptionError);
  const aadBuffer = buildAad(aad, TokenDecryptionError);

  const iv = Buffer.from(ivB64, "base64");
  const authTag = Buffer.from(tagB64, "base64");
  const ciphertext = Buffer.from(ctB64, "base64");

  if (iv.length !== IV_BYTES || authTag.length !== AUTH_TAG_BYTES || ciphertext.length === 0) {
    throw new TokenDecryptionError("Invalid encrypted token segment lengths");
  }

  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv, {
      authTagLength: AUTH_TAG_BYTES,
    });
    decipher.setAAD(aadBuffer);
    decipher.setAuthTag(authTag);

    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return decrypted.toString("utf8");
  } catch {
    throw new TokenDecryptionError("Failed to authenticate or decrypt OAuth token");
  }
}
