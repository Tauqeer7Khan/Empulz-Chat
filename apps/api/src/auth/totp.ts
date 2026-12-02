import crypto from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import { decryptOAuthToken, encryptOAuthToken } from "../crypto/token-crypto.js";

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const RECOVERY_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function generateTotpSecret(numBytes = 20): string {
  const buf = crypto.randomBytes(numBytes);
  let bits = 0;
  let value = 0;
  let output = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

export function base32Decode(secret: string): Buffer {
  const cleaned = secret.toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const ch of cleaned) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx < 0) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function generateTotpCode(
  secret: string,
  timestampMs = Date.now(),
  stepSeconds = 30,
  digits = 6,
): string {
  const counter = Math.floor(timestampMs / 1000 / stepSeconds);
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(counter));
  const key = base32Decode(secret);
  const hmac = crypto.createHmac("sha1", key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1]! & 0x0f;
  const binary =
    ((hmac[offset]! & 0x7f) << 24) |
    ((hmac[offset + 1]! & 0xff) << 16) |
    ((hmac[offset + 2]! & 0xff) << 8) |
    (hmac[offset + 3]! & 0xff);
  const mod = 10 ** digits;
  return String(binary % mod).padStart(digits, "0");
}

export function verifyTotpCode(
  secret: string,
  code: string,
  windowSteps = 1,
  timestampMs = Date.now(),
): boolean {
  const normalized = code.trim();
  if (!/^\d{6}$/.test(normalized)) {
    return false;
  }
  const normalizedBuf = Buffer.from(normalized, "utf8");
  for (let offset = -windowSteps; offset <= windowSteps; offset += 1) {
    const candidate = generateTotpCode(secret, timestampMs + offset * 30_000);
    const candidateBuf = Buffer.from(candidate, "utf8");
    if (
      candidateBuf.length === normalizedBuf.length &&
      crypto.timingSafeEqual(candidateBuf, normalizedBuf)
    ) {
      return true;
    }
  }
  return false;
}

export function buildOtpauthUrl(email: string, secret: string, issuer = "Empulz Chat"): string {
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(email)}`;
  return `otpauth://totp/${label}?secret=${encodeURIComponent(secret)}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}

export function generateRecoveryCodes(count = 10, length = 10): string[] {
  const codes: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const bytes = crypto.randomBytes(length);
    let code = "";
    for (let j = 0; j < length; j += 1) {
      code += RECOVERY_ALPHABET[bytes[j]! % RECOVERY_ALPHABET.length];
    }
    codes.push(code);
  }
  return codes;
}

export function hashRecoveryCode(code: string, hmacSecret: string): string {
  const normalized = code
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
  return crypto.createHmac("sha256", hmacSecret).update(normalized).digest("hex");
}

export function resolveMfaEncryptionKey(
  appEncryptionKey: string | undefined,
  fallbackSecret: string,
): string {
  if (appEncryptionKey && /^[A-Za-z0-9+/]+={0,2}$/.test(appEncryptionKey)) {
    const decoded = Buffer.from(appEncryptionKey, "base64");
    if (decoded.length === 32) {
      return appEncryptionKey;
    }
  }
  return crypto.createHash("sha256").update(`mfa:${fallbackSecret}`).digest("base64");
}

export function encryptTotpSecret(
  secret: string,
  userId: string,
  encryptionKeyBase64: string,
): string {
  return encryptOAuthToken(secret, encryptionKeyBase64, {
    workspaceId: "mfa",
    userId,
    provider: "totp",
  });
}

export function decryptTotpSecret(
  encrypted: string,
  userId: string,
  encryptionKeyBase64: string,
): string {
  return decryptOAuthToken(encrypted, encryptionKeyBase64, {
    workspaceId: "mfa",
    userId,
    provider: "totp",
  });
}

export async function signMfaTicket(userId: string, secret: string): Promise<string> {
  const secretBytes = new TextEncoder().encode(secret);
  return new SignJWT({ typ: "mfa_challenge" })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setIssuer("empulz-chat")
    .setAudience("empulz-mfa")
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(secretBytes);
}

export async function verifyMfaTicket(ticket: string, secret: string): Promise<{ userId: string }> {
  const secretBytes = new TextEncoder().encode(secret);
  const { payload } = await jwtVerify(ticket, secretBytes, {
    algorithms: ["HS256"],
    issuer: "empulz-chat",
    audience: "empulz-mfa",
  });
  if (payload.typ !== "mfa_challenge" || typeof payload.sub !== "string") {
    throw new Error("Invalid MFA ticket");
  }
  return { userId: payload.sub };
}
