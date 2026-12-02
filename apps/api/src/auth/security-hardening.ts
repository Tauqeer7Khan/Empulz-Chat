import crypto from "node:crypto";

export const DISPOSABLE_EMAIL_DOMAINS = new Set<string>([
  "mailinator.com",
  "tempmail.com",
  "temp-mail.org",
  "10minutemail.com",
  "guerrillamail.com",
  "guerrillamail.org",
  "sharklasers.com",
  "yopmail.com",
  "throwawaymail.com",
  "getnada.com",
  "trashmail.com",
  "fakeinbox.com",
  "dispostable.com",
  "maildrop.cc",
  "mintemail.com",
  "mytemp.email",
  "emailondeck.com",
  "burnermail.io",
  "moakt.com",
  "spamgourmet.com",
]);

export function isDisposableEmail(email: string): boolean {
  const atIdx = email.lastIndexOf("@");
  if (atIdx < 0) return false;
  const domain = email
    .slice(atIdx + 1)
    .trim()
    .toLowerCase();
  if (!domain) return false;
  if (DISPOSABLE_EMAIL_DOMAINS.has(domain)) {
    return true;
  }
  for (const blocked of DISPOSABLE_EMAIL_DOMAINS) {
    if (domain.endsWith(`.${blocked}`)) {
      return true;
    }
  }
  return false;
}

export async function isPasswordPwned(
  password: string,
  fetchFn: typeof fetch = fetch,
  timeoutMs = 1500,
): Promise<boolean> {
  const sha1 = crypto.createHash("sha1").update(password, "utf8").digest("hex").toUpperCase();
  const prefix = sha1.slice(0, 5);
  const suffix = sha1.slice(5);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchFn(`https://api.pwnedpasswords.com/range/${prefix}`, {
      method: "GET",
      headers: { "Add-Padding": "true" },
      signal: controller.signal,
    });
    if (!res.ok) {
      return false;
    }
    const text = await res.text();
    for (const rawLine of text.split(/\r?\n/)) {
      const colonIdx = rawLine.indexOf(":");
      if (colonIdx <= 0) continue;
      const candidateSuffix = rawLine.slice(0, colonIdx).trim().toUpperCase();
      const count = Number.parseInt(rawLine.slice(colonIdx + 1).trim(), 10);
      if (candidateSuffix === suffix && Number.isFinite(count) && count > 0) {
        return true;
      }
    }
    return false;
  } catch {
    // Graceful fallback when HIBP is unreachable or times out
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export async function verifyTurnstileToken(
  token: string | undefined,
  secretKey: string | undefined,
  remoteIp: string | undefined,
  fetchFn: typeof fetch = fetch,
): Promise<boolean> {
  if (!secretKey) {
    return true;
  }
  if (!token || token.trim().length === 0) {
    return false;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const form = new URLSearchParams();
    form.set("secret", secretKey);
    form.set("response", token);
    if (remoteIp) {
      form.set("remoteip", remoteIp);
    }

    const res = await fetchFn("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
      signal: controller.signal,
    });
    if (!res.ok) {
      return false;
    }
    const data = (await res.json()) as { success?: boolean };
    return Boolean(data?.success);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
