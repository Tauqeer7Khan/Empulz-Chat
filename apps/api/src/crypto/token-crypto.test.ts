import crypto from "node:crypto";
import { describe, it, expect } from "vitest";
import {
  TokenDecryptionError,
  TokenEncryptionError,
  decryptOAuthToken,
  encryptOAuthToken,
} from "./token-crypto.js";

describe("OAuth Token AES-256-GCM Crypto", () => {
  const keyBase64 = crypto.randomBytes(32).toString("base64");
  const otherKeyBase64 = crypto.randomBytes(32).toString("base64");
  const aad = {
    workspaceId: "019672f2-1f8e-7000-8000-000000000001",
    userId: "019672f2-1f8e-7000-8000-000000000002",
    provider: "github",
  };

  it("encrypts and decrypts round-trip with v1 format and unique IVs", () => {
    const token = "gho_secret_token_value_123456";
    const enc1 = encryptOAuthToken(token, keyBase64, aad);
    const enc2 = encryptOAuthToken(token, keyBase64, aad);

    expect(enc1).toMatch(/^v1:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/);
    expect(enc1).not.toBe(enc2);
    expect(enc1).not.toContain(token);

    expect(decryptOAuthToken(enc1, keyBase64, aad)).toBe(token);
    expect(decryptOAuthToken(enc2, keyBase64, aad)).toBe(token);
  });

  it("throws TokenDecryptionError on wrong key", () => {
    const enc = encryptOAuthToken("gho_secret", keyBase64, aad);
    expect(() => decryptOAuthToken(enc, otherKeyBase64, aad)).toThrow(TokenDecryptionError);
  });

  it("throws TokenDecryptionError on mismatched workspaceId, userId, or provider AAD", () => {
    const enc = encryptOAuthToken("gho_secret", keyBase64, aad);

    expect(() =>
      decryptOAuthToken(enc, keyBase64, {
        ...aad,
        workspaceId: "019672f2-1f8e-7000-8000-000000000099",
      }),
    ).toThrow(TokenDecryptionError);

    expect(() =>
      decryptOAuthToken(enc, keyBase64, {
        ...aad,
        userId: "019672f2-1f8e-7000-8000-000000000099",
      }),
    ).toThrow(TokenDecryptionError);

    expect(() => decryptOAuthToken(enc, keyBase64, { ...aad, provider: "google" })).toThrow(
      TokenDecryptionError,
    );
  });

  it("throws TokenDecryptionError on tampered ciphertext, authTag, or invalid format", () => {
    const enc = encryptOAuthToken("gho_secret", keyBase64, aad);
    const parts = enc.split(":");
    const ctBuf = Buffer.from(parts[3]!, "base64");
    ctBuf[0] = ctBuf[0]! ^ 0xff;
    parts[3] = ctBuf.toString("base64");

    expect(() => decryptOAuthToken(parts.join(":"), keyBase64, aad)).toThrow(TokenDecryptionError);
    expect(() => decryptOAuthToken("v2:abc:def:ghi", keyBase64, aad)).toThrow(TokenDecryptionError);
    expect(() => decryptOAuthToken("malformed", keyBase64, aad)).toThrow(TokenDecryptionError);
  });

  it("rejects invalid key lengths or empty plaintext", () => {
    const shortKey = crypto.randomBytes(16).toString("base64");
    expect(() => encryptOAuthToken("gho_secret", shortKey, aad)).toThrow(TokenEncryptionError);
    expect(() => encryptOAuthToken("", keyBase64, aad)).toThrow(TokenEncryptionError);
  });
});
