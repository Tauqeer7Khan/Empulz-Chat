import { z } from "zod";
import { DEV_VAPID_PRIVATE_KEY, DEV_VAPID_PUBLIC_KEY } from "../push/schemas.js";

const postgresUrl = z
  .string()
  .regex(/^postgres(ql)?:\/\/\S+$/, "must be a postgres:// or postgresql:// URL");

const valkeyUrl = z
  .string()
  .regex(
    /^rediss?:\/\/\S+$/,
    "must be a redis:// or rediss:// URL (Valkey speaks the Redis protocol)",
  );

// Used later for strict Origin/CSRF checks, so it must be a bare origin.
const originUrl = z
  .url()
  .refine(
    (value) => URL.canParse(value) && new URL(value).origin === value,
    "must be an origin only: scheme + host (+ port), no path, no trailing slash",
  );

const booleanFlag = z
  .preprocess((val) => {
    if (typeof val === "boolean") return val;
    if (typeof val === "string") return val.toLowerCase() === "true" || val === "1";
    return false;
  }, z.boolean())
  .default(false);

const booleanFlagDefaultTrue = z
  .preprocess((val) => {
    if (val === undefined || val === null || val === "") return true;
    if (typeof val === "boolean") return val;
    if (typeof val === "string") return val.toLowerCase() === "true" || val === "1";
    return false;
  }, z.boolean())
  .default(true);

const FORBIDDEN_SECRET_PLACEHOLDERS = ["change-me", "secret", "password", "example"];

function containsSecretPlaceholder(val: string): boolean {
  const lower = val.toLowerCase();
  return FORBIDDEN_SECRET_PLACEHOLDERS.some((word) => lower.includes(word));
}

const jwtSecretSchema = z
  .string()
  .trim()
  .min(1, "must not be empty; generate with: openssl rand -base64 32")
  .min(32, "must be at least 32 characters")
  .refine(
    (val) => !containsSecretPlaceholder(val),
    "must not contain obvious placeholders (change-me, secret, password, example)",
  );

const appEncryptionKeySchema = z
  .preprocess(
    (val) => (typeof val === "string" && val.trim() === "" ? undefined : val),
    z
      .string()
      .refine((val) => {
        try {
          const buf = Buffer.from(val, "base64");
          const isBase64 = /^[A-Za-z0-9+/]+={0,2}$/.test(val);
          return buf.length === 32 && isBase64;
        } catch {
          return false;
        }
      }, "must be a valid base64-encoded string decoding to exactly 32 bytes")
      .optional(),
  )
  .optional();

const optionalNonEmptyString = z
  .preprocess(
    (val) => (typeof val === "string" && val.trim() === "" ? undefined : val),
    z.string().trim().min(1).optional(),
  )
  .optional();

/**
 * Server environment schema. Validated at boot time.
 */
export const serverEnvSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    HOST: optionalNonEmptyString,
    PORT: z.preprocess(
      (val) => (typeof val === "string" && val.trim() === "" ? undefined : val),
      z.coerce.number().int().min(1).max(65535).optional(),
    ),
    LOG_LEVEL: z
      .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
      .default("info"),
    WEB_ORIGIN: originUrl,
    CORS_ORIGIN: optionalNonEmptyString,
    COOKIE_CROSS_DOMAIN: booleanFlag.optional(),
    APP_URL: z.preprocess(
      (val) => (typeof val === "string" && val.trim() === "" ? undefined : val),
      originUrl.optional(),
    ),
    TURNSTILE_SECRET_KEY: optionalNonEmptyString,
    DATABASE_URL: postgresUrl,
    DATABASE_MIGRATION_URL: postgresUrl,
    VALKEY_URL: valkeyUrl.optional().default("redis://localhost:6379"),
    USE_MEMORY_VALKEY: booleanFlag,
    WORKERS_ENABLED: booleanFlagDefaultTrue,
    WORKERS_DISABLED_QUEUES: z.string().optional().default(""),
    REDIS_STARTUP_TIMEOUT_MS: z.preprocess(
      (val) => (typeof val === "string" && val.trim() === "" ? undefined : val),
      z.coerce.number().int().min(100).max(300_000).optional().default(30_000),
    ),
    AUTO_VERIFY_EMAIL: booleanFlag,
    LOGIN_DEMO_ENABLED: booleanFlag, // LOGIN-DEMO (removable)
    LOGIN_DEMO_ALLOW_PRODUCTION: booleanFlag, // LOGIN-DEMO (removable)
    JWT_ACCESS_SECRET: jwtSecretSchema,
    JWT_REFRESH_SECRET: jwtSecretSchema,
    APP_ENCRYPTION_KEY: appEncryptionKeySchema,
    GITHUB_CLIENT_ID: optionalNonEmptyString,
    GITHUB_CLIENT_SECRET: optionalNonEmptyString,
    GITHUB_REDIRECT_URI: z.preprocess(
      (val) => (typeof val === "string" && val.trim() === "" ? undefined : val),
      z.url().default("http://localhost:4000/api/v1/integrations/github/callback"),
    ),
    GOOGLE_CLIENT_ID: optionalNonEmptyString,
    GOOGLE_CLIENT_SECRET: optionalNonEmptyString,
    GOOGLE_REDIRECT_URI: z.preprocess(
      (val) => (typeof val === "string" && val.trim() === "" ? undefined : val),
      z.url().default("http://localhost:4000/api/v1/integrations/google/callback"),
    ),
    GOOGLE_DRIVE_API_KEY: optionalNonEmptyString,
    GOOGLE_CALENDAR_SYNC_INTERVAL_MS: z.preprocess(
      (val) => (typeof val === "string" && val.trim() === "" ? undefined : val),
      z.coerce.number().int().min(60_000).optional().default(600_000),
    ),
    GOOGLE_CALENDAR_SYNC_INACTIVE_DAYS: z.preprocess(
      (val) => (typeof val === "string" && val.trim() === "" ? undefined : val),
      z.coerce.number().int().min(1).max(365).optional().default(7),
    ),
    MAILPIT_HOST: optionalNonEmptyString,
    MAILPIT_SMTP_PORT: z.preprocess(
      (val) => (typeof val === "string" && val.trim() === "" ? undefined : val),
      z.coerce.number().int().min(1).max(65535).optional(),
    ),
    EMAIL_PROVIDER: z.preprocess(
      (val) => (typeof val === "string" && val.trim() === "" ? undefined : val),
      z.enum(["smtp", "resend"]).default("smtp"),
    ),
    RESEND_API_KEY: optionalNonEmptyString,
    EMAIL_FROM: optionalNonEmptyString,
    VAPID_PUBLIC_KEY: optionalNonEmptyString,
    VAPID_PRIVATE_KEY: optionalNonEmptyString,
    VAPID_SUBJECT: optionalNonEmptyString,
    OTEL_EXPORTER_OTLP_ENDPOINT: optionalNonEmptyString,
    OTEL_SERVICE_NAME: optionalNonEmptyString,
    SENTRY_DSN: optionalNonEmptyString,
    GIPHY_API_KEY: optionalNonEmptyString,
    TENOR_API_KEY: optionalNonEmptyString,
    OPENAI_API_KEY: optionalNonEmptyString,
    AI_API_KEY: optionalNonEmptyString,
    STORAGE_DRIVER: z.preprocess(
      (val) => (typeof val === "string" && val.trim() === "" ? undefined : val),
      z.enum(["local", "s3"]).optional(),
    ),
    S3_ENDPOINT: z.preprocess(
      (val) => (typeof val === "string" && val.trim() === "" ? undefined : val),
      z.url().optional(),
    ),
    S3_REGION: optionalNonEmptyString,
    S3_BUCKET: optionalNonEmptyString,
    S3_ACCESS_KEY_ID: optionalNonEmptyString,
    S3_SECRET_ACCESS_KEY: optionalNonEmptyString,
    S3_FORCE_PATH_STYLE: booleanFlag,
    TRUST_PROXY: z.preprocess((val) => {
      if (val === undefined || val === null || val === "") return undefined;
      if (typeof val === "boolean") return val;
      if (typeof val === "string") return val.toLowerCase() === "true" || val === "1";
      return false;
    }, z.boolean().optional()),
  })
  .refine((data) => !(data.NODE_ENV === "production" && data.AUTO_VERIFY_EMAIL), {
    message: "AUTO_VERIFY_EMAIL cannot be enabled when NODE_ENV is production",
    path: ["AUTO_VERIFY_EMAIL"],
  })
  // LOGIN-DEMO (removable)
  .refine(
    (data) =>
      !(
        data.NODE_ENV === "production" &&
        data.LOGIN_DEMO_ENABLED &&
        !data.LOGIN_DEMO_ALLOW_PRODUCTION
      ),
    {
      message:
        "LOGIN_DEMO_ENABLED cannot be enabled when NODE_ENV is production unless LOGIN_DEMO_ALLOW_PRODUCTION=true",
      path: ["LOGIN_DEMO_ENABLED"],
    },
  )
  .refine(
    (data) =>
      data.STORAGE_DRIVER !== "s3" ||
      (Boolean(data.S3_BUCKET) &&
        Boolean(data.S3_ACCESS_KEY_ID) &&
        Boolean(data.S3_SECRET_ACCESS_KEY)),
    {
      message:
        "S3_BUCKET, S3_ACCESS_KEY_ID, and S3_SECRET_ACCESS_KEY are required when STORAGE_DRIVER=s3",
      path: ["STORAGE_DRIVER"],
    },
  )
  .refine(
    (data) =>
      data.NODE_ENV !== "production" ||
      (Boolean(data.VAPID_PUBLIC_KEY) &&
        Boolean(data.VAPID_PRIVATE_KEY) &&
        data.VAPID_PUBLIC_KEY !== DEV_VAPID_PUBLIC_KEY &&
        data.VAPID_PRIVATE_KEY !== DEV_VAPID_PRIVATE_KEY),
    {
      message: "VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY must be explicitly set in production",
      path: ["VAPID_PUBLIC_KEY"],
    },
  )
  .refine((data) => data.EMAIL_PROVIDER !== "resend" || Boolean(data.RESEND_API_KEY), {
    message: "RESEND_API_KEY is required when EMAIL_PROVIDER=resend",
    path: ["RESEND_API_KEY"],
  })
  .refine(
    (data) =>
      !(
        data.NODE_ENV === "production" &&
        data.EMAIL_PROVIDER === "resend" &&
        (!data.EMAIL_FROM || data.EMAIL_FROM.trim().toLowerCase().endsWith(".local"))
      ),
    {
      message:
        "EMAIL_FROM must be set to a verified non-.local domain when NODE_ENV=production and EMAIL_PROVIDER=resend",
      path: ["EMAIL_FROM"],
    },
  )
  .refine((data) => data.JWT_ACCESS_SECRET !== data.JWT_REFRESH_SECRET, {
    message: "JWT_ACCESS_SECRET and JWT_REFRESH_SECRET must differ from each other",
    path: ["JWT_REFRESH_SECRET"],
  })
  .refine(
    (data) =>
      !data.APP_ENCRYPTION_KEY ||
      (data.APP_ENCRYPTION_KEY !== data.JWT_ACCESS_SECRET &&
        data.APP_ENCRYPTION_KEY !== data.JWT_REFRESH_SECRET),
    {
      message: "APP_ENCRYPTION_KEY must differ from JWT_ACCESS_SECRET and JWT_REFRESH_SECRET",
      path: ["APP_ENCRYPTION_KEY"],
    },
  )
  .transform((data) => ({
    ...data,
    PORT: data.PORT ?? (data.NODE_ENV === "production" ? 3000 : 4000),
    ...(data.TRUST_PROXY !== undefined
      ? { TRUST_PROXY: data.TRUST_PROXY }
      : data.NODE_ENV === "production"
        ? { TRUST_PROXY: true as boolean }
        : {}),
  }));

export type ServerEnv = z.infer<typeof serverEnvSchema>;
