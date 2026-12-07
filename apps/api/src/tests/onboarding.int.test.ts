import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import { Redis } from "ioredis";
import { buildApp } from "../app.js";
import {
  getTestMigrationUrl,
  getTestRuntimeUrl,
  getTestValkeyUrl,
  setupTestDatabase,
} from "../db/test-setup.js";

const adminUrl = getTestMigrationUrl();
const runtimeUrl = getTestRuntimeUrl();
const testValkeyUrl = getTestValkeyUrl();

const testConfig = {
  NODE_ENV: "test" as const,
  PORT: 4000,
  LOG_LEVEL: "info" as const,
  WEB_ORIGIN: "http://localhost:5173",
  DATABASE_URL: runtimeUrl,
  DATABASE_MIGRATION_URL: adminUrl,
  VALKEY_URL: testValkeyUrl,
  AUTO_VERIFY_EMAIL: true,
  JWT_ACCESS_SECRET: "k8xL9pQ2mZ4vB7cD1eF3aH5jK6nM8oP0qR2sT4uV6wX8",
  JWT_REFRESH_SECRET: "y9zB1cD3eF5gH7jK9mN1oP3qR5sT7uV9wX1yZ3aB5cD7",
  GITHUB_REDIRECT_URI: "http://localhost:4000/api/v1/integrations/github/callback",
  GOOGLE_REDIRECT_URI: "http://localhost:4000/api/v1/integrations/google/callback",
};

describe("Phase 15 Onboarding Checklist Integration Tests", () => {
  let adminPool: pg.Pool;
  let runtimePool: pg.Pool;
  let valkey: Redis;
  let app: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    await setupTestDatabase();
    adminPool = new pg.Pool({ connectionString: adminUrl });
    runtimePool = new pg.Pool({ connectionString: runtimeUrl });
    valkey = new Redis(testValkeyUrl, { maxRetriesPerRequest: null, lazyConnect: true });
    await valkey.connect();
    app = await buildApp({
      config: testConfig,
      db: runtimePool,
      valkey,
    });
    await app.ready();
  });

  beforeEach(async () => {
    await adminPool.query(
      `TRUNCATE
         workspace_onboarding_steps,
         user_onboarding_progress,
         channel_members,
         channels,
         workspace_members,
         sessions,
         audit_logs,
         users,
         workspaces
       CASCADE`,
    );
    await valkey.flushdb();
  });

  afterAll(async () => {
    await app.close();
    await valkey.quit();
    await runtimePool.end();
    await adminPool.end();
  });

  it("returns default workspace onboarding steps and tracks completion via POST /onboarding/complete-step", async () => {
    const signupRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: {
        email: "onboard-user@empulz.test",
        password: "StrongPassword123!",
        displayName: "Onboard User",
      },
    });
    expect(signupRes.statusCode).toBe(201);
    const { accessToken } = signupRes.json() as { accessToken: string };

    const wsRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${accessToken}` },
      payload: { name: "Onboarding WS" },
    });
    expect(wsRes.statusCode).toBe(201);
    const { workspace } = wsRes.json() as { workspace: { id: string } };

    // 1. Initial GET /onboarding returns default steps with 0 completed
    const initialRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspace.id}/onboarding`,
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(initialRes.statusCode).toBe(200);
    const initialBody = initialRes.json() as {
      steps: Array<{ stepKey: string; completed: boolean }>;
      completedCount: number;
      totalCount: number;
      isComplete: boolean;
    };
    expect(initialBody.totalCount).toBe(4);
    expect(initialBody.completedCount).toBe(0);
    expect(initialBody.isComplete).toBe(false);
    expect(initialBody.steps.map((s) => s.stepKey)).toContain("set_profile");

    // 2. Complete a step
    const completeRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspace.id}/onboarding/complete-step`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${accessToken}` },
      payload: { stepKey: "set_profile" },
    });
    expect(completeRes.statusCode).toBe(200);
    expect(completeRes.json().stepKey).toBe("set_profile");

    // 3. GET /onboarding reflects 1 completed step
    const updatedRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspace.id}/onboarding`,
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(updatedRes.statusCode).toBe(200);
    const updatedBody = updatedRes.json() as {
      steps: Array<{ stepKey: string; completed: boolean }>;
      completedCount: number;
      totalCount: number;
      isComplete: boolean;
    };
    expect(updatedBody.completedCount).toBe(1);
    expect(updatedBody.steps.find((s) => s.stepKey === "set_profile")?.completed).toBe(true);
  });
});
