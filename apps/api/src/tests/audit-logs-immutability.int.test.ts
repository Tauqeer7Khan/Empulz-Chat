import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import { Redis } from "ioredis";
import { buildApp } from "../app.js";
import { recordAccountAuditLog } from "../auth/audit.js";
import {
  getTestMigrationUrl,
  getTestRuntimeUrl,
  getTestValkeyUrl,
  setupTestDatabase,
} from "../db/test-setup.js";
import { withTenantContext } from "../security/rls-context.js";
import { recordTenantAuditLog } from "../workspaces/audit.js";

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

describe("Audit Logs Append-Only Immutability Verification", () => {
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
      "TRUNCATE audit_logs, workspace_members, sessions, users, workspaces CASCADE",
    );
    await valkey.flushdb();
  });

  afterAll(async () => {
    await app.close();
    await valkey.quit();
    await runtimePool.end();
    await adminPool.end();
  });

  async function signupWithWorkspace(email: string, displayName: string) {
    const signupRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: { email, password: "StrongPassword123!", displayName },
    });
    expect(signupRes.statusCode).toBe(201);
    const { accessToken, user } = signupRes.json() as {
      accessToken: string;
      user: { id: string };
    };

    const wsRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${accessToken}` },
      payload: { name: `${displayName} WS` },
    });
    expect(wsRes.statusCode).toBe(201);
    const { workspace } = wsRes.json() as { workspace: { id: string } };
    return { token: accessToken, userId: user.id, workspaceId: workspace.id };
  }

  it("inserts workspace and account audit logs and rejects DELETE and UPDATE by empulz_app", async () => {
    const tenantA = await signupWithWorkspace("audit-a@empulz.test", "Alice");

    await recordAccountAuditLog(runtimePool, {
      action: "auth.login_success",
      actorId: tenantA.userId,
      metadata: { test: true },
      ipAddress: "127.0.0.1",
    });

    await withTenantContext(
      runtimePool,
      { workspaceId: tenantA.workspaceId, userId: tenantA.userId },
      async (_tx, client) => {
        await recordTenantAuditLog(client, {
          workspaceId: tenantA.workspaceId,
          actorId: tenantA.userId,
          action: "channel.updated",
          metadata: { source: "immutability_test" },
        });
      },
    );

    const insertedRes = await adminPool.query<{ id: string }>(
      `SELECT id FROM audit_logs WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [tenantA.workspaceId],
    );
    expect(insertedRes.rows).toHaveLength(1);
    const auditLogId = insertedRes.rows[0]!.id;

    // Test 2: DELETE attempt using empulz_app connection must fail with 42501 (permission denied)
    let deleteErrCode: string | undefined;
    try {
      await runtimePool.query(`DELETE FROM audit_logs WHERE id = $1`, [auditLogId]);
    } catch (err) {
      deleteErrCode = (err as { code?: string }).code;
    }
    expect(deleteErrCode).toBe("42501");

    // Test 3: UPDATE attempt using empulz_app connection must fail with 42501 (permission denied)
    let updateErrCode: string | undefined;
    try {
      await runtimePool.query(`UPDATE audit_logs SET action = 'tampered' WHERE id = $1`, [
        auditLogId,
      ]);
    } catch (err) {
      updateErrCode = (err as { code?: string }).code;
    }
    expect(updateErrCode).toBe("42501");

    // Confirm row is still intact
    const verifyRes = await adminPool.query<{ action: string }>(
      `SELECT action FROM audit_logs WHERE id = $1`,
      [auditLogId],
    );
    expect(verifyRes.rows[0]?.action).toBe("channel.updated");
  });

  it("enforces tenant RLS isolation so Tenant A cannot read Tenant B workspace audit logs", async () => {
    const tenantA = await signupWithWorkspace("rls-a@empulz.test", "Tenant A");
    const tenantB = await signupWithWorkspace("rls-b@empulz.test", "Tenant B");

    await withTenantContext(
      runtimePool,
      { workspaceId: tenantB.workspaceId, userId: tenantB.userId },
      async (_tx, client) => {
        await recordTenantAuditLog(client, {
          workspaceId: tenantB.workspaceId,
          actorId: tenantB.userId,
          action: "channel.created",
          metadata: {},
        });
      },
    );

    // Tenant A queries audit_logs with raw SQL under Tenant A RLS context
    const tenantARead = await withTenantContext(
      runtimePool,
      { workspaceId: tenantA.workspaceId, userId: tenantA.userId },
      async (_tx, client) => {
        const res = await client.query<{ id: string; workspace_id: string | null }>(
          `SELECT id, workspace_id FROM audit_logs WHERE workspace_id = $1`,
          [tenantB.workspaceId],
        );
        return res.rows;
      },
    );

    expect(tenantARead).toHaveLength(0);
  });
});
