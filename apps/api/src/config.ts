import fs from "node:fs";
import path from "node:path";
import { parseEnv as parseDotEnv } from "node:util";
import { parseEnv, serverEnvSchema, type ServerEnv } from "@empulz/shared";

const GOOGLE_OAUTH_ENV_KEYS = [
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "GOOGLE_REDIRECT_URI",
] as const;

function findEnvFile(): string | null {
  let curr = process.cwd();
  while (curr !== "/") {
    const candidate = path.join(curr, ".env");
    if (fs.existsSync(candidate)) {
      return candidate;
    }
    curr = path.dirname(curr);
  }
  return null;
}

export function loadEnvIfPresent() {
  const envPath = findEnvFile();
  if (!envPath) return;

  if (process.env.DATABASE_URL && process.env.VALKEY_URL && process.env.WEB_ORIGIN) {
    if (process.env.NODE_ENV === "test") {
      return;
    }
    if (GOOGLE_OAUTH_ENV_KEYS.every((key) => process.env[key] !== undefined)) {
      return;
    }
    try {
      const parsed = parseDotEnv(fs.readFileSync(envPath, "utf8"));
      for (const key of GOOGLE_OAUTH_ENV_KEYS) {
        if (process.env[key] === undefined && parsed[key] !== undefined) {
          process.env[key] = parsed[key];
        }
      }
    } catch {
      // Ignore unreadable .env file
    }
    return;
  }

  try {
    process.loadEnvFile(envPath);
  } catch {
    // Ignore unreadable .env file
  }
}

export function getConfig(overrides?: Record<string, string | undefined>): ServerEnv {
  loadEnvIfPresent();
  const source = overrides ? { ...process.env, ...overrides } : process.env;
  return parseEnv(serverEnvSchema, source);
}
