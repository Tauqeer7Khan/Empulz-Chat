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

/**
 * Phase 0 server environment. Later phases ADD their own variables
 * (auth secrets in Phase 1, storage in Phase 6, etc.). Do not add them early.
 */
export const serverEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  WEB_ORIGIN: originUrl,
  DATABASE_URL: postgresUrl,
  DATABASE_MIGRATION_URL: postgresUrl,
  VALKEY_URL: valkeyUrl,
});

export type ServerEnv = z.infer<typeof serverEnvSchema>;
