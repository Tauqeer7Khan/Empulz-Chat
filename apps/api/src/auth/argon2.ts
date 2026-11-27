import argon2 from "argon2";

// Static dummy hash with default OWASP parameters ($argon2id$v=19$m=65536,t=3,p=4)
// Used when an email is not found to prevent timing enumeration attacks.
let dummyHashPromise: Promise<string> | null = null;

export async function hashPassword(password: string): Promise<string> {
  // Uses OWASP-compliant defaults: argon2id, memory=65536 (64 MiB), time=3, parallelism=4
  return argon2.hash(password, {
    type: argon2.argon2id,
  });
}

export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  return argon2.verify(hash, password);
}

export async function dummyVerifyPassword(password: string): Promise<boolean> {
  if (!dummyHashPromise) {
    dummyHashPromise = argon2.hash("dummy_constant_password_12345", {
      type: argon2.argon2id,
    });
  }
  const dummyHash = await dummyHashPromise;
  await argon2.verify(dummyHash, password).catch(() => false);
  return false;
}
