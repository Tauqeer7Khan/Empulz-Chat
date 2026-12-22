import { readFileSync } from "node:fs";
import { parseEnv as parseDotenv } from "node:util";
import { describe, expect, it } from "vitest";
import { EnvValidationError, parseEnv } from "./parse";
import { serverEnvSchema } from "./schema";

const validEnv = {
  WEB_ORIGIN: "http://localhost:5173",
  DATABASE_URL: "postgresql://app:pw@localhost:5432/db",
  DATABASE_MIGRATION_URL: "postgresql://owner:pw@localhost:5432/db",
  VALKEY_URL: "redis://localhost:6379",
  JWT_ACCESS_SECRET: "k8xL9pQ2mZ4vB7cD1eF3aH5jK6nM8oP0qR2sT4uV6wX8",
  JWT_REFRESH_SECRET: "y9zB1cD3eF5gH7jK9mN1oP3qR5sT7uV9wX1yZ3aB5cD7",
};

describe("serverEnvSchema", () => {
  it("applies defaults", () => {
    const env = parseEnv(serverEnvSchema, validEnv);
    expect(env.NODE_ENV).toBe("development");
    expect(env.PORT).toBe(4000);
    expect(env.LOG_LEVEL).toBe("info");
  });

  it("coerces PORT from a string", () => {
    expect(parseEnv(serverEnvSchema, { ...validEnv, PORT: "5000" }).PORT).toBe(5000);
  });

  it("rejects a missing DATABASE_URL and names the key", () => {
    const { DATABASE_URL: _omit, ...rest } = validEnv;
    expect(() => parseEnv(serverEnvSchema, rest)).toThrow(EnvValidationError);
    expect(() => parseEnv(serverEnvSchema, rest)).toThrow(/DATABASE_URL/);
  });

  it("rejects WEB_ORIGIN with a path or trailing slash", () => {
    expect(() =>
      parseEnv(serverEnvSchema, { ...validEnv, WEB_ORIGIN: "http://localhost:5173/" }),
    ).toThrow(EnvValidationError);
    expect(() =>
      parseEnv(serverEnvSchema, { ...validEnv, WEB_ORIGIN: "http://localhost:5173/app" }),
    ).toThrow(EnvValidationError);
  });

  it("rejects a non-postgres DATABASE_URL", () => {
    expect(() =>
      parseEnv(serverEnvSchema, { ...validEnv, DATABASE_URL: "mysql://u:p@localhost/db" }),
    ).toThrow(EnvValidationError);
  });

  it("does not leak secret values in the error message", () => {
    let message = "";
    try {
      parseEnv(serverEnvSchema, {
        ...validEnv,
        DATABASE_URL: "mysql://user:supersecret@host/db",
      });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("DATABASE_URL");
    expect(message).not.toContain("supersecret");
  });

  it("defaults AUTO_VERIFY_EMAIL to false and coerces truthy strings", () => {
    const envDefault = parseEnv(serverEnvSchema, validEnv);
    expect(envDefault.AUTO_VERIFY_EMAIL).toBe(false);

    const envTrue = parseEnv(serverEnvSchema, { ...validEnv, AUTO_VERIFY_EMAIL: "true" });
    expect(envTrue.AUTO_VERIFY_EMAIL).toBe(true);

    const envOne = parseEnv(serverEnvSchema, { ...validEnv, AUTO_VERIFY_EMAIL: "1" });
    expect(envOne.AUTO_VERIFY_EMAIL).toBe(true);
  });

  it("defaults USE_MEMORY_VALKEY to false and coerces truthy strings", () => {
    const envDefault = parseEnv(serverEnvSchema, validEnv);
    expect(envDefault.USE_MEMORY_VALKEY).toBe(false);

    expect(parseEnv(serverEnvSchema, { ...validEnv, USE_MEMORY_VALKEY: "true" }).USE_MEMORY_VALKEY).toBe(true);
    expect(parseEnv(serverEnvSchema, { ...validEnv, USE_MEMORY_VALKEY: "1" }).USE_MEMORY_VALKEY).toBe(true);
  });

  it("applies worker env defaults and parses WORKERS_ENABLED, WORKERS_DISABLED_QUEUES, REDIS_STARTUP_TIMEOUT_MS", () => {
    const envDefault = parseEnv(serverEnvSchema, validEnv);
    expect(envDefault.WORKERS_ENABLED).toBe(true);
    expect(envDefault.WORKERS_DISABLED_QUEUES).toBe("");
    expect(envDefault.REDIS_STARTUP_TIMEOUT_MS).toBe(30_000);

    const envCustom = parseEnv(serverEnvSchema, {
      ...validEnv,
      WORKERS_ENABLED: "false",
      WORKERS_DISABLED_QUEUES: "email_delivery,analytics_nightly_rollup",
      REDIS_STARTUP_TIMEOUT_MS: "5000",
    });
    expect(envCustom.WORKERS_ENABLED).toBe(false);
    expect(envCustom.WORKERS_DISABLED_QUEUES).toBe("email_delivery,analytics_nightly_rollup");
    expect(envCustom.REDIS_STARTUP_TIMEOUT_MS).toBe(5000);
  });

  it("requires RESEND_API_KEY when EMAIL_PROVIDER=resend and parses S3_FORCE_PATH_STYLE", () => {
    const defaultEnv = parseEnv(serverEnvSchema, validEnv);
    expect(defaultEnv.EMAIL_PROVIDER).toBe("smtp");
    expect(defaultEnv.S3_FORCE_PATH_STYLE).toBe(false);

    expect(() =>
      parseEnv(serverEnvSchema, { ...validEnv, EMAIL_PROVIDER: "resend" }),
    ).toThrow(/RESEND_API_KEY/);

    expect(() =>
      parseEnv(serverEnvSchema, {
        ...validEnv,
        NODE_ENV: "production",
        AUTO_VERIFY_EMAIL: "false",
        LOGIN_DEMO_ENABLED: "false",
        VAPID_PUBLIC_KEY: "prod-vapid-public-key",
        VAPID_PRIVATE_KEY: "prod-vapid-private-key",
        EMAIL_PROVIDER: "resend",
        RESEND_API_KEY: "re_test_key_placeholder",
        EMAIL_FROM: "noreply@empulz.local",
      }),
    ).toThrow(/EMAIL_FROM/);

    const resendEnv = parseEnv(serverEnvSchema, {
      ...validEnv,
      NODE_ENV: "production",
      AUTO_VERIFY_EMAIL: "false",
      LOGIN_DEMO_ENABLED: "false",
      VAPID_PUBLIC_KEY: "prod-vapid-public-key",
      VAPID_PRIVATE_KEY: "prod-vapid-private-key",
      EMAIL_PROVIDER: "resend",
      RESEND_API_KEY: "re_test_key_placeholder",
      EMAIL_FROM: "noreply@empulz.com",
      S3_FORCE_PATH_STYLE: "true",
    });
    expect(resendEnv.EMAIL_PROVIDER).toBe("resend");
    expect(resendEnv.S3_FORCE_PATH_STYLE).toBe(true);
  });

  it("defaults GOOGLE_CALENDAR_SYNC_INTERVAL_MS to 600000 (min 60000) and GOOGLE_CALENDAR_SYNC_INACTIVE_DAYS to 0", () => {
    const defaultEnv = parseEnv(serverEnvSchema, validEnv);
    expect(defaultEnv.GOOGLE_CALENDAR_SYNC_INTERVAL_MS).toBe(600_000);
    expect(defaultEnv.GOOGLE_CALENDAR_SYNC_INACTIVE_DAYS).toBe(0);

    expect(() =>
      parseEnv(serverEnvSchema, { ...validEnv, GOOGLE_CALENDAR_SYNC_INTERVAL_MS: "10000" }),
    ).toThrow(EnvValidationError);

    const customEnv = parseEnv(serverEnvSchema, {
      ...validEnv,
      GOOGLE_CALENDAR_SYNC_INTERVAL_MS: "180000",
      GOOGLE_CALENDAR_SYNC_INACTIVE_DAYS: "14",
    });
    expect(customEnv.GOOGLE_CALENDAR_SYNC_INTERVAL_MS).toBe(180_000);
    expect(customEnv.GOOGLE_CALENDAR_SYNC_INACTIVE_DAYS).toBe(14);
  });

  it("rejects empty JWT secrets with a clear message", () => {
    expect(() => parseEnv(serverEnvSchema, { ...validEnv, JWT_ACCESS_SECRET: "" })).toThrow(
      /must not be empty/,
    );
    expect(() => parseEnv(serverEnvSchema, { ...validEnv, JWT_REFRESH_SECRET: "" })).toThrow(
      /must not be empty/,
    );
  });

  it("rejects JWT secrets shorter than 32 characters", () => {
    expect(() =>
      parseEnv(serverEnvSchema, { ...validEnv, JWT_ACCESS_SECRET: "short_non_placeholder_key" }),
    ).toThrow(EnvValidationError);

    expect(() =>
      parseEnv(serverEnvSchema, { ...validEnv, JWT_REFRESH_SECRET: "short_non_placeholder_key" }),
    ).toThrow(EnvValidationError);
  });

  it("rejects JWT secrets if they are identical to each other", () => {
    const sameSecret = "k8xL9pQ2mZ4vB7cD1eF3aH5jK6nM8oP0qR2sT4uV6wX8";
    expect(() =>
      parseEnv(serverEnvSchema, {
        ...validEnv,
        JWT_ACCESS_SECRET: sameSecret,
        JWT_REFRESH_SECRET: sameSecret,
      }),
    ).toThrow(EnvValidationError);
  });

  it("rejects JWT secrets containing obvious placeholders", () => {
    const placeholders = [
      "change-me-012345678901234567890123456789",
      "super-secret-key-that-is-at-least-32-chars-long",
      "my-password-key-that-is-at-least-32-chars-long",
      "an-example-key-that-is-at-least-32-chars-long",
    ];

    for (const placeholder of placeholders) {
      expect(() =>
        parseEnv(serverEnvSchema, { ...validEnv, JWT_ACCESS_SECRET: placeholder }),
      ).toThrow(EnvValidationError);
      expect(() =>
        parseEnv(serverEnvSchema, { ...validEnv, JWT_REFRESH_SECRET: placeholder }),
      ).toThrow(EnvValidationError);
    }
  });

  it("validates APP_ENCRYPTION_KEY if present", () => {
    // 1. Omitted / undefined -> passes
    const envWithoutKey = parseEnv(serverEnvSchema, validEnv);
    expect(envWithoutKey.APP_ENCRYPTION_KEY).toBeUndefined();

    // 2. Empty string -> passes (preprocessed to undefined)
    const envEmptyKey = parseEnv(serverEnvSchema, { ...validEnv, APP_ENCRYPTION_KEY: "" });
    expect(envEmptyKey.APP_ENCRYPTION_KEY).toBeUndefined();

    // 3. Exactly 32 bytes base64-encoded -> passes
    const valid32BytesBase64 = Buffer.from("01234567890123456789012345678901").toString("base64");
    const envWithValidKey = parseEnv(serverEnvSchema, {
      ...validEnv,
      APP_ENCRYPTION_KEY: valid32BytesBase64,
    });
    expect(envWithValidKey.APP_ENCRYPTION_KEY).toBe(valid32BytesBase64);

    // 4. Invalid length (16 bytes base64) -> throws
    const invalid16BytesBase64 = Buffer.from("0123456789012345").toString("base64");
    expect(() =>
      parseEnv(serverEnvSchema, { ...validEnv, APP_ENCRYPTION_KEY: invalid16BytesBase64 }),
    ).toThrow(EnvValidationError);

    // 5. Invalid base64 string -> throws
    expect(() =>
      parseEnv(serverEnvSchema, {
        ...validEnv,
        APP_ENCRYPTION_KEY: "not-a-valid-base64-string-min-32-chars!",
      }),
    ).toThrow(EnvValidationError);
  });

  it("rejects APP_ENCRYPTION_KEY if identical to JWT secrets", () => {
    const valid32BytesBase64 = Buffer.from("01234567890123456789012345678901").toString("base64");
    expect(() =>
      parseEnv(serverEnvSchema, {
        ...validEnv,
        JWT_ACCESS_SECRET: valid32BytesBase64,
        APP_ENCRYPTION_KEY: valid32BytesBase64,
      }),
    ).toThrow(EnvValidationError);
  });

  it("refuses boot when NODE_ENV=production and AUTO_VERIFY_EMAIL=true", () => {
    expect(() =>
      parseEnv(serverEnvSchema, {
        ...validEnv,
        NODE_ENV: "production",
        AUTO_VERIFY_EMAIL: "true",
      }),
    ).toThrow(EnvValidationError);
  });

  // LOGIN-DEMO (removable)
  it("defaults LOGIN_DEMO_ENABLED and LOGIN_DEMO_ALLOW_PRODUCTION to false and gates production", () => {
    const defaults = parseEnv(serverEnvSchema, validEnv);
    expect(defaults.LOGIN_DEMO_ENABLED).toBe(false);
    expect(defaults.LOGIN_DEMO_ALLOW_PRODUCTION).toBe(false);

    const nonProdEnabled = parseEnv(serverEnvSchema, {
      ...validEnv,
      NODE_ENV: "development",
      LOGIN_DEMO_ENABLED: "true",
    });
    expect(nonProdEnabled.LOGIN_DEMO_ENABLED).toBe(true);
    expect(nonProdEnabled.LOGIN_DEMO_ALLOW_PRODUCTION).toBe(false);

    const prodVapidEnv = {
      ...validEnv,
      NODE_ENV: "production",
      VAPID_PUBLIC_KEY: "prod-vapid-public-key-value",
      VAPID_PRIVATE_KEY: "prod-vapid-private-key-value",
    };

    expect(() =>
      parseEnv(serverEnvSchema, {
        ...prodVapidEnv,
        LOGIN_DEMO_ENABLED: "true",
      }),
    ).toThrow(/LOGIN_DEMO_ENABLED/);

    const prodAllowed = parseEnv(serverEnvSchema, {
      ...prodVapidEnv,
      LOGIN_DEMO_ENABLED: "true",
      LOGIN_DEMO_ALLOW_PRODUCTION: "true",
    });
    expect(prodAllowed.LOGIN_DEMO_ENABLED).toBe(true);
    expect(prodAllowed.LOGIN_DEMO_ALLOW_PRODUCTION).toBe(true);
  });

  it("defaults GITHUB_REDIRECT_URI and preprocesses empty GitHub vars", () => {
    const omitted = parseEnv(serverEnvSchema, validEnv);
    expect(omitted.GITHUB_CLIENT_ID).toBeUndefined();
    expect(omitted.GITHUB_CLIENT_SECRET).toBeUndefined();
    expect(omitted.GITHUB_REDIRECT_URI).toBe(
      "http://localhost:4000/api/v1/integrations/github/callback",
    );

    const emptied = parseEnv(serverEnvSchema, {
      ...validEnv,
      GITHUB_CLIENT_ID: "   ",
      GITHUB_CLIENT_SECRET: "",
      GITHUB_REDIRECT_URI: "",
    });
    expect(emptied.GITHUB_CLIENT_ID).toBeUndefined();
    expect(emptied.GITHUB_CLIENT_SECRET).toBeUndefined();
    expect(emptied.GITHUB_REDIRECT_URI).toBe(
      "http://localhost:4000/api/v1/integrations/github/callback",
    );

    const custom = parseEnv(serverEnvSchema, {
      ...validEnv,
      GITHUB_CLIENT_ID: "gh-client-123",
      GITHUB_CLIENT_SECRET: "gh-secret-456",
      GITHUB_REDIRECT_URI: "https://chat.example.com/api/v1/integrations/github/callback",
    });
    expect(custom.GITHUB_CLIENT_ID).toBe("gh-client-123");
    expect(custom.GITHUB_CLIENT_SECRET).toBe("gh-secret-456");
    expect(custom.GITHUB_REDIRECT_URI).toBe(
      "https://chat.example.com/api/v1/integrations/github/callback",
    );
  });

  it("defaults GOOGLE_REDIRECT_URI and preprocesses empty Google OAuth vars", () => {
    const omitted = parseEnv(serverEnvSchema, validEnv);
    expect(omitted.GOOGLE_CLIENT_ID).toBeUndefined();
    expect(omitted.GOOGLE_CLIENT_SECRET).toBeUndefined();
    expect(omitted.GOOGLE_REDIRECT_URI).toBe(
      "http://localhost:4000/api/v1/integrations/google/callback",
    );

    const emptied = parseEnv(serverEnvSchema, {
      ...validEnv,
      GOOGLE_CLIENT_ID: "   ",
      GOOGLE_CLIENT_SECRET: "",
      GOOGLE_REDIRECT_URI: "",
    });
    expect(emptied.GOOGLE_CLIENT_ID).toBeUndefined();
    expect(emptied.GOOGLE_CLIENT_SECRET).toBeUndefined();
    expect(emptied.GOOGLE_REDIRECT_URI).toBe(
      "http://localhost:4000/api/v1/integrations/google/callback",
    );

    const custom = parseEnv(serverEnvSchema, {
      ...validEnv,
      GOOGLE_CLIENT_ID: "google-client-123",
      GOOGLE_CLIENT_SECRET: "google-secret-456",
      GOOGLE_REDIRECT_URI: "https://chat.example.com/api/v1/integrations/google/callback",
    });
    expect(custom.GOOGLE_CLIENT_ID).toBe("google-client-123");
    expect(custom.GOOGLE_CLIENT_SECRET).toBe("google-secret-456");
    expect(custom.GOOGLE_REDIRECT_URI).toBe(
      "https://chat.example.com/api/v1/integrations/google/callback",
    );
  });

  it("validates STORAGE_DRIVER=s3 requirements and TRUST_PROXY flag", () => {
    expect(parseEnv(serverEnvSchema, validEnv).STORAGE_DRIVER).toBeUndefined();
    expect(parseEnv(serverEnvSchema, { ...validEnv, TRUST_PROXY: "true" }).TRUST_PROXY).toBe(true);

    expect(() => parseEnv(serverEnvSchema, { ...validEnv, STORAGE_DRIVER: "s3" })).toThrow(
      EnvValidationError,
    );

    const s3Env = parseEnv(serverEnvSchema, {
      ...validEnv,
      STORAGE_DRIVER: "s3",
      S3_ENDPOINT: "https://r2.example.cloudflarestorage.com",
      S3_REGION: "auto",
      S3_BUCKET: "empulz-attachments",
      S3_ACCESS_KEY_ID: "access-123",
      S3_SECRET_ACCESS_KEY: "secret-456",
    });
    expect(s3Env.STORAGE_DRIVER).toBe("s3");
    expect(s3Env.S3_BUCKET).toBe("empulz-attachments");
  });
});

describe(".env.example", () => {
  const raw = readFileSync(new URL("../../../../.env.example", import.meta.url), "utf8");
  const dotenv = parseDotenv(raw);

  it("contains empty/placeholder secret keys and no high-entropy base64 secrets", () => {
    const secretKeys = ["JWT_ACCESS_SECRET", "JWT_REFRESH_SECRET", "APP_ENCRYPTION_KEY"] as const;
    const base64SecretPattern = /^[A-Za-z0-9+/=_-]{32,}$/;
    for (const key of secretKeys) {
      expect(dotenv[key]).toBeDefined();
      expect(dotenv[key]).toBe("");
      expect(dotenv[key]).not.toMatch(base64SecretPattern);
    }
  });

  it("fails server env schema fast when secrets are left empty", () => {
    let message = "";
    try {
      parseEnv(serverEnvSchema, dotenv);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("JWT_ACCESS_SECRET");
    expect(message).toContain("JWT_REFRESH_SECRET");
    expect(message).toContain("must not be empty");
  });

  it("keeps app URLs consistent with the docker credentials", () => {
    expect(dotenv.DATABASE_URL).toContain(`${dotenv.APP_DB_USER}:${dotenv.APP_DB_PASSWORD}@`);
    expect(dotenv.DATABASE_MIGRATION_URL).toContain(
      `${dotenv.POSTGRES_USER}:${dotenv.POSTGRES_PASSWORD}@`,
    );
  });

  it("keeps URL ports consistent with the published host ports", () => {
    expect(new URL(dotenv.DATABASE_URL!).port).toBe(dotenv.POSTGRES_PORT);
    expect(new URL(dotenv.DATABASE_MIGRATION_URL!).port).toBe(dotenv.POSTGRES_PORT);
    expect(new URL(dotenv.VALKEY_URL!).port).toBe(dotenv.VALKEY_PORT);
  });
});
