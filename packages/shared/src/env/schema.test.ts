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
});

describe(".env.example", () => {
  const raw = readFileSync(new URL("../../../../.env.example", import.meta.url), "utf8");
  const dotenv = parseDotenv(raw);

  it("passes the server env schema", () => {
    expect(() => parseEnv(serverEnvSchema, dotenv)).not.toThrow();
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
