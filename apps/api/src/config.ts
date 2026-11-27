import fs from "node:fs";
import path from "node:path";
import { parseEnv, serverEnvSchema, type ServerEnv } from "@empulz/shared";

export function loadEnvIfPresent() {
  if (process.env.DATABASE_URL && process.env.VALKEY_URL && process.env.WEB_ORIGIN) {
    return;
  }
  let curr = process.cwd();
  while (curr !== "/") {
    const candidate = path.join(curr, ".env");
    if (fs.existsSync(candidate)) {
      try {
        process.loadEnvFile(candidate);
      } catch {
        // Ignore unreadable .env file
      }
      break;
    }
    curr = path.dirname(curr);
  }
}

export function getConfig(overrides?: Record<string, string | undefined>): ServerEnv {
  loadEnvIfPresent();
  const source = overrides ? { ...process.env, ...overrides } : process.env;
  return parseEnv(serverEnvSchema, source);
}
