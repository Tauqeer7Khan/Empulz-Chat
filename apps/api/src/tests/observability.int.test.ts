import { describe, it, expect, beforeAll, afterAll } from "vitest";
import pg from "pg";
import { Redis } from "ioredis";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app.js";
import { getConfig } from "../config.js";
import { sanitizeRoutePath } from "../observability/sentry.js";
import { getTestRuntimeUrl, getTestValkeyUrl, setupTestDatabase } from "../db/test-setup.js";

const runtimeUrl = getTestRuntimeUrl();
const testValkeyUrl = getTestValkeyUrl();

describe("Observability, OpenTelemetry, Error Capture & Health Probes Integration Tests", () => {
  let pool: pg.Pool;
  let valkey: Redis;
  let app: FastifyInstance;
  const config = getConfig();

  const capturedErrors: Array<{ error: unknown; context: Record<string, unknown> }> = [];

  beforeAll(async () => {
    await setupTestDatabase();
    pool = new pg.Pool({ connectionString: runtimeUrl, max: 5 });
    valkey = new Redis(testValkeyUrl, { maxRetriesPerRequest: 3 });

    app = await buildApp({
      db: pool as unknown as Parameters<typeof buildApp>[0]["db"],
      valkey,
      config,
      errorReporter: {
        enabled: true,
        async captureException(error, context = {}) {
          capturedErrors.push({
            error,
            context: {
              ...context,
              route: sanitizeRoutePath(context.route),
            },
          });
        },
      },
    });

    app.get("/api/v1/test-boom/:id", async () => {
      throw new Error("Simulated unhandled 500 failure");
    });
  });

  afterAll(async () => {
    await app.close();
    await valkey.quit();
    await pool.end();
  });

  it("a) GET /health/livez returns 200 { status: 'alive' }", async () => {
    const res = await app.inject({ method: "GET", url: "/health/livez" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "alive" });
  });

  it("b) GET /health/readyz returns 200 with DB, Valkey healthy and migration count", async () => {
    const res = await app.inject({ method: "GET", url: "/health/readyz" });
    expect(res.statusCode).toBe(200);
    const body = res.json<{
      status: string;
      checks: { db: string; valkey: string; migrations: number };
    }>();
    expect(body.status).toBe("ready");
    expect(body.checks.db).toBe("healthy");
    expect(body.checks.valkey).toBe("healthy");
    expect(body.checks.migrations).toBeGreaterThanOrEqual(33);
  });

  it("c) GET /health/readyz returns 503 if DB connection fails (mocked)", async () => {
    const failingApp = await buildApp({
      db: {
        async query() {
          throw new Error("Connection refused");
        },
      },
      valkey,
      config,
    });

    try {
      const res = await failingApp.inject({ method: "GET", url: "/health/readyz" });
      expect(res.statusCode).toBe(503);
      const body = res.json<{
        status: string;
        checks: { db: string; valkey: string; migrations: number };
      }>();
      expect(body.status).toBe("unready");
      expect(body.checks.db).toBe("unhealthy");
      expect(body.checks.valkey).toBe("healthy");
    } finally {
      await failingApp.close();
    }
  });

  it("d) unhandled 500 triggers error capture with sanitized metadata (no query tokens/UUIDs)", async () => {
    capturedErrors.length = 0;

    const res = await app.inject({
      method: "GET",
      url: "/api/v1/test-boom/550e8400-e29b-41d4-a716-446655440000?token=super_secret_token_1234567890",
    });
    expect(res.statusCode).toBe(500);

    expect(capturedErrors).toHaveLength(1);
    const captured = capturedErrors[0]!;
    expect(captured.context.source).toBe("http");
    expect(captured.context.requestId).toBeTruthy();
    expect(captured.context.route).toBe("/api/v1/test-boom/:uuid");
    expect(JSON.stringify(captured.context)).not.toContain("super_secret_token");
  });
});
