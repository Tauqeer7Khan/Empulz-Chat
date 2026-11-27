import { z } from "zod";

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

/**
 * Server environment schema. Validated at boot time.
 */
export const serverEnvSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    LOG_LEVEL: z
      .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
      .default("info"),
    WEB_ORIGIN: originUrl,
    DATABASE_URL: postgresUrl,
    DATABASE_MIGRATION_URL: postgresUrl,
    VALKEY_URL: valkeyUrl,
    AUTO_VERIFY_EMAIL: booleanFlag,
    JWT_ACCESS_SECRET: z.string().min(32, "must be at least 32 characters"),
    JWT_REFRESH_SECRET: z.string().min(32, "must be at least 32 characters"),
  })
  .refine((data) => !(data.NODE_ENV === "production" && data.AUTO_VERIFY_EMAIL), {
    message: "AUTO_VERIFY_EMAIL cannot be enabled when NODE_ENV is production",
    path: ["AUTO_VERIFY_EMAIL"],
  });

export type ServerEnv = z.infer<typeof serverEnvSchema>;
