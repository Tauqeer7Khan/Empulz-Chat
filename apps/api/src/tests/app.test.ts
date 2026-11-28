import { Writable } from "node:stream";
import { describe, it, expect } from "vitest";
import { z } from "@empulz/shared";
import { buildApp, type DatabaseDependency, type ValkeyDependency } from "../app.js";
import { validate } from "../validation.js";

const testConfig = {
  NODE_ENV: "test" as const,
  PORT: 4000,
  LOG_LEVEL: "info" as const,
  WEB_ORIGIN: "http://localhost:5173",
  DATABASE_URL: "postgresql://empulz_app:empulz_app_dev_password@localhost:5433/empulz_chat",
  DATABASE_MIGRATION_URL: "postgresql://empulz:empulz_dev_password@localhost:5433/empulz_chat",
  VALKEY_URL: "redis://localhost:6380",
  AUTO_VERIFY_EMAIL: true,
  JWT_ACCESS_SECRET: "k8xL9pQ2mZ4vB7cD1eF3aH5jK6nM8oP0qR2sT4uV6wX8",
  JWT_REFRESH_SECRET: "y9zB1cD3eF5gH7jK9mN1oP3qR5sT7uV9wX1yZ3aB5cD7",
  GITHUB_REDIRECT_URI: "http://localhost:4000/api/v1/integrations/github/callback",
  GOOGLE_REDIRECT_URI: "http://localhost:4000/api/v1/integrations/google/callback",
};

const healthyDb: DatabaseDependency = {
  query: async () => ({ rows: [{ "?column?": 1 }], rowCount: 1 }),
};

const healthyValkey: ValkeyDependency = {
  ping: async () => "PONG",
};

describe("Fastify API Shell - Unit Tests with Fake Dependencies", () => {
  // 1. health 200
  it("GET /health returns 200 { status: 'ok' } without touching dependencies", async () => {
    const uncalledDb: DatabaseDependency = {
      query: async () => {
        throw new Error("DB should not be called by /health");
      },
    };
    const uncalledValkey: ValkeyDependency = {
      ping: async () => {
        throw new Error("Valkey should not be called by /health");
      },
    };

    const app = await buildApp(
      { db: uncalledDb, valkey: uncalledValkey, config: testConfig },
      { logger: false },
    );

    const res = await app.inject({
      method: "GET",
      url: "/health",
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "ok" });
  });

  // 2. ready 200 with healthy fakes
  it("GET /ready returns 200 when both database and valkey fakes succeed", async () => {
    const app = await buildApp(
      { db: healthyDb, valkey: healthyValkey, config: testConfig },
      { logger: false },
    );

    const res = await app.inject({
      method: "GET",
      url: "/ready",
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      status: "ready",
      database: "ok",
      valkey: "ok",
    });
  });

  // 3. ready 503 when the valkey fake fails
  it("GET /ready returns 503 indicating valkey failure when valkey ping fails", async () => {
    const failingValkey: ValkeyDependency = {
      ping: async () => {
        throw new Error("Connection refused");
      },
    };

    const app = await buildApp(
      { db: healthyDb, valkey: failingValkey, config: testConfig },
      { logger: false },
    );

    const res = await app.inject({
      method: "GET",
      url: "/ready",
    });

    expect(res.statusCode).toBe(503);
    const body = res.json();
    expect(body.error).toBeDefined();
    expect(body.error.code).toBe("SERVICE_UNAVAILABLE");
    expect(body.error.message).toContain("valkey unavailable");
    expect(body.error.message).not.toContain("Connection refused");
    expect(body.error.requestId).toBeDefined();
  });

  // 4. ready 503 when the db fake fails
  it("GET /ready returns 503 indicating database failure when db query fails", async () => {
    const failingDb: DatabaseDependency = {
      query: async () => {
        throw new Error("Socket error");
      },
    };

    const app = await buildApp(
      { db: failingDb, valkey: healthyValkey, config: testConfig },
      { logger: false },
    );

    const res = await app.inject({
      method: "GET",
      url: "/ready",
    });

    expect(res.statusCode).toBe(503);
    const body = res.json();
    expect(body.error).toBeDefined();
    expect(body.error.code).toBe("SERVICE_UNAVAILABLE");
    expect(body.error.message).toContain("database unavailable");
    expect(body.error.message).not.toContain("Socket error");
    expect(body.error.requestId).toBeDefined();
  });

  // 5. unknown route -> 404 standard shape
  it("returns 404 with standard error shape for unknown routes", async () => {
    const app = await buildApp(
      { db: healthyDb, valkey: healthyValkey, config: testConfig },
      { logger: false },
    );

    const res = await app.inject({
      method: "GET",
      url: "/non-existent-route",
    });

    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({
      error: {
        code: "NOT_FOUND",
        message: "Route GET /non-existent-route not found",
        requestId: expect.any(String),
      },
    });
  });

  // 6. Zod failure -> 400
  it("returns 400 with standard error shape on Zod validation failure", async () => {
    const app = await buildApp(
      { db: healthyDb, valkey: healthyValkey, config: testConfig },
      { logger: false },
    );

    app.get("/test-validation", async (request) => {
      const querySchema = z.object({
        email: z.string().email(),
      });
      validate(querySchema, request.query);
      return { ok: true };
    });

    const res = await app.inject({
      method: "GET",
      url: "/test-validation?email=not-an-email",
    });

    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({
      error: {
        code: "VALIDATION_ERROR",
        message: "Validation failed",
        requestId: expect.any(String),
      },
    });
  });

  // 7. pg 42501 error -> 403
  it("returns 403 with standard error shape on PostgreSQL 42501 (insufficient privilege / RLS) error", async () => {
    const app = await buildApp(
      { db: healthyDb, valkey: healthyValkey, config: testConfig },
      { logger: false },
    );

    app.get("/test-pg-42501", async () => {
      const err = Object.assign(new Error("permission denied for table audit_logs"), {
        code: "42501",
      });
      throw err;
    });

    const res = await app.inject({
      method: "GET",
      url: "/test-pg-42501",
    });

    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({
      error: {
        code: "FORBIDDEN",
        message: "Insufficient permissions or policy violation",
        requestId: expect.any(String),
      },
    });
  });

  // 8. unexpected error -> 500 with no stack or SQL in body
  it("returns 500 with generic message and no stack or SQL in body on unexpected error", async () => {
    const app = await buildApp(
      { db: healthyDb, valkey: healthyValkey, config: testConfig },
      { logger: false },
    );

    app.get("/test-unexpected-error", async () => {
      throw new Error("SELECT * FROM sensitive_internal_table FAILED at db.ts:123");
    });

    const res = await app.inject({
      method: "GET",
      url: "/test-unexpected-error",
    });

    expect(res.statusCode).toBe(500);
    const body = res.json();
    expect(body).toEqual({
      error: {
        code: "INTERNAL_SERVER_ERROR",
        message: "An unexpected internal server error occurred",
        requestId: expect.any(String),
      },
    });
    // Strict verification: stack and SQL text must never leak into response body
    expect(JSON.stringify(body)).not.toContain("sensitive_internal_table");
    expect(JSON.stringify(body)).not.toContain("SELECT");
    expect(JSON.stringify(body)).not.toContain("db.ts");
    expect(JSON.stringify(body)).not.toContain("stack");
  });

  // 9. CORS: disallowed origin gets no Access-Control-Allow-Origin
  it("CORS: allows configured WEB_ORIGIN and provides no Access-Control-Allow-Origin for disallowed origins", async () => {
    const app = await buildApp(
      { db: healthyDb, valkey: healthyValkey, config: testConfig },
      { logger: false },
    );

    // Request from allowed origin
    const allowedRes = await app.inject({
      method: "GET",
      url: "/health",
      headers: {
        origin: "http://localhost:5173",
      },
    });
    expect(allowedRes.headers["access-control-allow-origin"]).toBe("http://localhost:5173");
    expect(allowedRes.headers["access-control-allow-credentials"]).toBe("true");

    // Request from disallowed origin
    const disallowedRes = await app.inject({
      method: "GET",
      url: "/health",
      headers: {
        origin: "http://evil-attacker.com",
      },
    });
    expect(disallowedRes.headers["access-control-allow-origin"]).toBeUndefined();
  });

  // 10. POST with wrong or missing Origin -> 403
  it("rejects state-changing POST requests with 403 when Origin is missing or mismatched", async () => {
    const app = await buildApp(
      { db: healthyDb, valkey: healthyValkey, config: testConfig },
      { logger: false },
    );

    app.post("/test-action", async () => ({ action: "done" }));

    // Missing origin -> 403
    const missingRes = await app.inject({
      method: "POST",
      url: "/test-action",
      headers: {},
      payload: {},
    });
    expect(missingRes.statusCode).toBe(403);
    expect(missingRes.json().error.code).toBe("FORBIDDEN");

    // Mismatched origin -> 403
    const mismatchedRes = await app.inject({
      method: "POST",
      url: "/test-action",
      headers: { origin: "http://attacker.origin" },
      payload: {},
    });
    expect(mismatchedRes.statusCode).toBe(403);
    expect(mismatchedRes.json().error.code).toBe("FORBIDDEN");

    // Correct origin -> 200
    const correctRes = await app.inject({
      method: "POST",
      url: "/test-action",
      headers: { origin: "http://localhost:5173" },
      payload: {},
    });
    expect(correctRes.statusCode).toBe(200);
    expect(correctRes.json()).toEqual({ action: "done" });
  });

  // 11. helmet headers present
  it("includes security headers via Helmet", async () => {
    const app = await buildApp(
      { db: healthyDb, valkey: healthyValkey, config: testConfig },
      { logger: false },
    );

    const res = await app.inject({
      method: "GET",
      url: "/health",
    });

    expect(res.headers["x-frame-options"]).toBe("SAMEORIGIN");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["x-dns-prefetch-control"]).toBe("off");
    expect(res.headers["x-download-options"]).toBe("noopen");
  });

  // 12. X-Request-Id present
  it("generates and echoes X-Request-Id header on every response", async () => {
    const app = await buildApp(
      { db: healthyDb, valkey: healthyValkey, config: testConfig },
      { logger: false },
    );

    // Auto-generated when omitted
    const res1 = await app.inject({
      method: "GET",
      url: "/health",
    });
    expect(res1.headers["x-request-id"]).toBeDefined();
    expect(typeof res1.headers["x-request-id"]).toBe("string");

    // Preserved and echoed when provided
    const res2 = await app.inject({
      method: "GET",
      url: "/health",
      headers: {
        "x-request-id": "custom-trace-id-9999",
      },
    });
    expect(res2.headers["x-request-id"]).toBe("custom-trace-id-9999");
  });

  // 13. log redaction
  it("redacts authorization header, cookie header, and password field in logs", async () => {
    const capturedChunks: string[] = [];
    const stream = new Writable({
      write(chunk, _encoding, callback) {
        capturedChunks.push(chunk.toString());
        callback();
      },
    });

    const app = await buildApp(
      { db: healthyDb, valkey: healthyValkey, config: testConfig },
      {
        logger: {
          level: "info",
          stream,
          redact: {
            paths: [
              "req.headers.authorization",
              "req.headers.cookie",
              "body.password",
              "req.body.password",
              "*.password",
              "password",
            ],
            censor: "[REDACTED]",
          },
        },
      },
    );

    app.post("/test-login", async (req) => {
      req.log.info({ body: req.body }, "User login attempted");
      return { ok: true };
    });

    await app.inject({
      method: "POST",
      url: "/test-login",
      headers: {
        origin: "http://localhost:5173",
        authorization: "Bearer sensitive-jwt-secret-token",
        cookie: "session=sensitive-cookie-secret",
      },
      payload: {
        username: "testuser",
        password: "super-secret-password-123",
      },
    });

    const fullLogOutput = capturedChunks.join("\n");

    // Secrets must NEVER appear in captured log output
    expect(fullLogOutput).not.toContain("sensitive-jwt-secret-token");
    expect(fullLogOutput).not.toContain("sensitive-cookie-secret");
    expect(fullLogOutput).not.toContain("super-secret-password-123");

    // Redaction tag should be present
    expect(fullLogOutput).toContain("[REDACTED]");
  });

  // 14. Server refuses to boot with NODE_ENV=production and AUTO_VERIFY_EMAIL=true
  it("refuses to boot with NODE_ENV=production and AUTO_VERIFY_EMAIL=true", async () => {
    const prodConfig = {
      ...testConfig,
      NODE_ENV: "production" as const,
      AUTO_VERIFY_EMAIL: true,
    };

    await expect(
      buildApp({ db: healthyDb, valkey: healthyValkey, config: prodConfig }, { logger: false }),
    ).rejects.toThrow(/AUTO_VERIFY_EMAIL cannot be enabled/);
  });
});
