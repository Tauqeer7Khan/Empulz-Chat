import { describe, expect, it } from "vitest";
import {
  EMAIL_DELIVERY_QUEUE_NAME,
  auditLogQuerySchema,
  avatarUrlSchema,
  changePasswordSchema,
  displayNameSchema,
  emailDeliveryJobSchema,
  emailSchema,
  forgotPasswordRequestSchema,
  loginSchema,
  resetPasswordConfirmSchema,
  resetPasswordJobSchema,
  signupSchema,
  updateMeSchema,
  verifyEmailConfirmSchema,
  verifyEmailJobSchema,
  verifyEmailRequestSchema,
} from "./schemas";

describe("auth schemas validation", () => {
  describe("avatarUrlSchema", () => {
    it("accepts valid https URL", () => {
      const res = avatarUrlSchema.parse("https://example.com/avatar.png");
      expect(res).toBe("https://example.com/avatar.png");
    });

    it("accepts null", () => {
      const res = avatarUrlSchema.parse(null);
      expect(res).toBeNull();
    });

    it("rejects http URLs", () => {
      expect(() => avatarUrlSchema.parse("http://example.com/avatar.png")).toThrow();
    });

    it("rejects javascript: URLs", () => {
      expect(() => avatarUrlSchema.parse("javascript:alert(1)")).toThrow();
    });

    it("rejects data: URLs", () => {
      expect(() => avatarUrlSchema.parse("data:image/png;base64,iVBORw0KGgoAAAANSU=")).toThrow();
    });

    it("rejects relative paths", () => {
      expect(() => avatarUrlSchema.parse("/uploads/avatar.png")).toThrow();
      expect(() => avatarUrlSchema.parse("avatar.png")).toThrow();
    });

    it("rejects URLs exceeding 2048 characters", () => {
      const longUrl = "https://example.com/" + "a".repeat(2035);
      expect(longUrl.length).toBeGreaterThan(2048);
      expect(() => avatarUrlSchema.parse(longUrl)).toThrow();
    });
  });

  describe("displayNameSchema", () => {
    it("trims whitespace", () => {
      const res = displayNameSchema.parse("  Jane Doe  ");
      expect(res).toBe("Jane Doe");
    });

    it("accepts 1 to 80 characters", () => {
      expect(displayNameSchema.parse("A")).toBe("A");
      const eightyChars = "A".repeat(80);
      expect(displayNameSchema.parse(eightyChars)).toBe(eightyChars);
    });

    it("rejects empty or whitespace-only strings", () => {
      expect(() => displayNameSchema.parse("")).toThrow();
      expect(() => displayNameSchema.parse("   ")).toThrow();
    });

    it("rejects display names longer than 80 characters", () => {
      expect(() => displayNameSchema.parse("A".repeat(81))).toThrow();
    });

    it("rejects control characters (ASCII and Unicode)", () => {
      expect(() => displayNameSchema.parse("Jane\u0000Doe")).toThrow();
      expect(() => displayNameSchema.parse("Jane\nDoe")).toThrow();
      expect(() => displayNameSchema.parse("Jane\rDoe")).toThrow();
      expect(() => displayNameSchema.parse("Jane\tDoe")).toThrow();
      expect(() => displayNameSchema.parse("Jane\u007FDoe")).toThrow();
      expect(() => displayNameSchema.parse("Jane\u0085Doe")).toThrow();
      expect(() => displayNameSchema.parse("Jane\u009FDoe")).toThrow();
    });
  });

  describe("emailSchema", () => {
    it("trims and lowercases email before returning", () => {
      const res = emailSchema.parse("  USER@Example.COM  ");
      expect(res).toBe("user@example.com");
    });

    it("accepts valid email up to 254 characters", () => {
      // 64-char local part + @ + 185-char domain + .com (total 254)
      const localPart = "a".repeat(60);
      const domainPart = "b".repeat(185) + ".com";
      const email250 = `${localPart}@${domainPart}`;
      expect(email250.length).toBeLessThanOrEqual(254);
      expect(emailSchema.parse(email250)).toBe(email250.toLowerCase());
    });

    it("rejects email exceeding 254 characters", () => {
      const longLocal = "a".repeat(64);
      const longDomain = "b".repeat(186) + ".com";
      const email255 = `${longLocal}@${longDomain}`;
      expect(email255.length).toBe(255);
      expect(() => emailSchema.parse(email255)).toThrow();
    });

    it("rejects invalid email formats", () => {
      expect(() => emailSchema.parse("not-an-email")).toThrow();
      expect(() => emailSchema.parse("@missing-local.com")).toThrow();
      expect(() => emailSchema.parse("missing-domain@")).toThrow();
    });
  });

  describe("updateMeSchema", () => {
    it("allows updating displayName alone", () => {
      const res = updateMeSchema.parse({ displayName: "New Name" });
      expect(res.displayName).toBe("New Name");
      expect(res.avatarUrl).toBeUndefined();
    });

    it("allows updating avatarUrl alone", () => {
      const res = updateMeSchema.parse({ avatarUrl: "https://example.com/pic.jpg" });
      expect(res.avatarUrl).toBe("https://example.com/pic.jpg");
      expect(res.displayName).toBeUndefined();
    });

    it("allows setting avatarUrl to null", () => {
      const res = updateMeSchema.parse({ avatarUrl: null });
      expect(res.avatarUrl).toBeNull();
    });

    it("allows updating both fields", () => {
      const res = updateMeSchema.parse({
        displayName: "New Name",
        avatarUrl: "https://example.com/pic.jpg",
      });
      expect(res.displayName).toBe("New Name");
      expect(res.avatarUrl).toBe("https://example.com/pic.jpg");
    });

    it("rejects empty object", () => {
      expect(() => updateMeSchema.parse({})).toThrow();
    });

    it("rejects unknown keys due to strict", () => {
      expect(() =>
        updateMeSchema.parse({
          displayName: "New Name",
          role: "admin",
        }),
      ).toThrow();
    });
  });

  describe("signupSchema & loginSchema", () => {
    it("signup trims displayName and normalizes email", () => {
      const res = signupSchema.parse({
        email: "  NewUser@Example.COM ",
        password: "ValidPassword123!",
        displayName: "  New User  ",
      });
      expect(res.email).toBe("newuser@example.com");
      expect(res.displayName).toBe("New User");
    });

    it("login normalizes email", () => {
      const res = loginSchema.parse({
        email: "  LoginUser@Example.COM ",
        password: "ValidPassword123!",
      });
      expect(res.email).toBe("loginuser@example.com");
    });
  });

  describe("email verification schemas", () => {
    it("verifyEmailRequestSchema accepts empty object or normalized email and rejects unknown keys", () => {
      expect(verifyEmailRequestSchema.parse({})).toEqual({});
      expect(verifyEmailRequestSchema.parse({ email: " User@Example.COM " })).toEqual({
        email: "user@example.com",
      });
      expect(() => verifyEmailRequestSchema.parse({ email: "not-an-email" })).toThrow();
      expect(() => verifyEmailRequestSchema.parse({ extra: true })).toThrow();
    });

    it("verifyEmailConfirmSchema validates token length bounds", () => {
      const valid = verifyEmailConfirmSchema.parse({ token: `  ${"a".repeat(64)}  ` });
      expect(valid.token).toBe("a".repeat(64));
      expect(() => verifyEmailConfirmSchema.parse({ token: "short" })).toThrow();
      expect(() => verifyEmailConfirmSchema.parse({ token: "a".repeat(129) })).toThrow();
    });

    it("verifyEmailJobSchema validates queue payload", () => {
      expect(EMAIL_DELIVERY_QUEUE_NAME).toBe("email_delivery");
      const parsed = verifyEmailJobSchema.parse({
        type: "verify_email",
        email: "Alice@Example.com",
        displayName: "Alice",
        token: "b".repeat(64),
        verificationUrl: `http://localhost:5173/verify-email?token=${"b".repeat(64)}`,
      });
      expect(parsed.email).toBe("alice@example.com");
    });
  });

  describe("password reset schemas", () => {
    it("forgotPasswordRequestSchema normalizes email and rejects unknown keys", () => {
      expect(forgotPasswordRequestSchema.parse({ email: " Reset@Example.COM " })).toEqual({
        email: "reset@example.com",
      });
      expect(() => forgotPasswordRequestSchema.parse({ email: "bad" })).toThrow();
      expect(() =>
        forgotPasswordRequestSchema.parse({ email: "a@b.com", extra: "nope" }),
      ).toThrow();
    });

    it("resetPasswordConfirmSchema validates token and password policy", () => {
      const parsed = resetPasswordConfirmSchema.parse({
        token: `  ${"c".repeat(64)}  `,
        newPassword: "NewValidPassword123!",
      });
      expect(parsed.token).toBe("c".repeat(64));
      expect(() =>
        resetPasswordConfirmSchema.parse({ token: "short", newPassword: "NewValidPassword123!" }),
      ).toThrow();
      expect(() =>
        resetPasswordConfirmSchema.parse({ token: "c".repeat(64), newPassword: "short" }),
      ).toThrow();
    });

    it("resetPasswordJobSchema and emailDeliveryJobSchema validate reset_password job", () => {
      const payload = {
        type: "reset_password" as const,
        email: "Alice@Example.com",
        displayName: "Alice",
        token: "d".repeat(64),
        resetUrl: `http://localhost:5173/reset-password?token=${"d".repeat(64)}`,
      };
      expect(resetPasswordJobSchema.parse(payload).email).toBe("alice@example.com");
      expect(emailDeliveryJobSchema.parse(payload).type).toBe("reset_password");
    });

    it("changePasswordSchema validates passwords, defaults revokeOtherSessions=true, and rejects reuse", () => {
      const parsed = changePasswordSchema.parse({
        currentPassword: "OldPassword123!",
        newPassword: "NewPassword123!",
      });
      expect(parsed.revokeOtherSessions).toBe(true);

      expect(() =>
        changePasswordSchema.parse({
          currentPassword: "SamePassword123!",
          newPassword: "SamePassword123!",
        }),
      ).toThrow(/different from current password/i);
    });

    it("auditLogQuerySchema coerces limit and accepts UUIDv7 or ISO datetime before cursors", () => {
      const uuidCursor = "0194b1a0-0000-7000-8000-000000000001";
      const parsed = auditLogQuerySchema.parse({
        limit: "25",
        before: uuidCursor,
        action: "member.removed",
      });
      expect(parsed.limit).toBe(25);
      expect(parsed.before).toBe(uuidCursor);

      const dtParsed = auditLogQuerySchema.parse({
        before: "2026-11-29T00:00:00.000Z",
      });
      expect(dtParsed.limit).toBe(50);
      expect(() => auditLogQuerySchema.parse({ limit: 500 })).toThrow();
      expect(() => auditLogQuerySchema.parse({ before: "not-valid" })).toThrow();
    });
  });
});
