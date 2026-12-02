import crypto from "node:crypto";
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { eq } from "drizzle-orm";
import { ZodError } from "@empulz/shared";
import * as schema from "../db/schema/index.js";
import { withTenantContext, withInviteLookup } from "../security/rls-context.js";
import { getTestMigrationUrl, getTestRuntimeUrl, setupTestDatabase } from "../db/test-setup.js";

const adminUrl = getTestMigrationUrl();
const runtimeUrl = getTestRuntimeUrl();

describe("Database Foundation & Row Level Security (Step 0.3)", () => {
  let adminClient: pg.Client;
  let appPool: pg.Pool;

  beforeAll(async () => {
    // Ensure test database empulz_chat_test exists and migrations are applied
    await setupTestDatabase();

    adminClient = new pg.Client({ connectionString: adminUrl });
    await adminClient.connect();

    appPool = new pg.Pool({ connectionString: runtimeUrl, max: 5 });
  });

  afterAll(async () => {
    await appPool.end();
    await adminClient.end();
  });

  beforeEach(async () => {
    // Clean up test tables between test runs
    await adminClient.query(
      "TRUNCATE workspaces, users, workspace_members, audit_logs, workspace_invites, channels, channel_members, messages, message_edits, message_reactions, message_mentions, oauth_connections, link_unfurls CASCADE",
    );
  });

  // Proof 1: uuidv7 defaults: version nibble is 7; sequentially inserted rows sort in insertion order
  it("Proof 1: uuidv7 defaults - version nibble is 7 and sequential rows sort chronologically", async () => {
    const adminDb = drizzle(adminClient, { schema });

    const [u1] = await adminDb
      .insert(schema.users)
      .values({ email: "proof1-1@example.com", displayName: "User 1" })
      .returning();

    // 13th character (index 14 with dashes) must be '7'
    expect(u1!.id.charAt(14)).toBe("7");

    const [u2] = await adminDb
      .insert(schema.users)
      .values({ email: "proof1-2@example.com", displayName: "User 2" })
      .returning();
    const [u3] = await adminDb
      .insert(schema.users)
      .values({ email: "proof1-3@example.com", displayName: "User 3" })
      .returning();

    const ids = [u1!.id, u2!.id, u3!.id];
    const sorted = [...ids].sort();
    expect(ids).toEqual(sorted);
  });

  // Proof 2: empulz_app: rolsuper=false, rolbypassrls=false, not owner of any table, relforcerowsecurity=true
  it("Proof 2: empulz_app is non-superuser, non-bypassrls, not table owner, and tables FORCE RLS", async () => {
    const roleRes = await adminClient.query(
      "SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'empulz_app'",
    );
    expect(roleRes.rows[0].rolsuper).toBe(false);
    expect(roleRes.rows[0].rolbypassrls).toBe(false);

    const expectedOwner = decodeURIComponent(new URL(adminUrl).username);
    if (!expectedOwner) {
      throw new Error("Expected a non-empty database username in migration URL (adminUrl)");
    }
    expect(expectedOwner).not.toBe("empulz_app");

    const ownerRes = await adminClient.query(`
      SELECT tablename, tableowner FROM pg_tables
      WHERE schemaname = 'public' AND tablename IN ('workspaces', 'users', 'workspace_members', 'audit_logs', 'sessions')
    `);
    expect(ownerRes.rows.length).toBe(5);
    for (const row of ownerRes.rows) {
      expect(row.tableowner).toBe(expectedOwner);
      expect(row.tableowner).not.toBe("empulz_app");
    }

    const rlsRes = await adminClient.query(`
      SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
      WHERE relname IN ('workspaces', 'workspace_members', 'audit_logs')
    `);
    expect(rlsRes.rows.length).toBe(3);
    for (const row of rlsRes.rows) {
      expect(row.relrowsecurity).toBe(true);
      expect(row.relforcerowsecurity).toBe(true);
    }
  });

  // Proof 3: Cross-tenant isolation
  it("Proof 3: Cross-tenant isolation - context A sees only A; userId context sees only their memberships", async () => {
    const adminDb = drizzle(adminClient, { schema });

    const [wsA] = await adminDb
      .insert(schema.workspaces)
      .values({ slug: "ws-a", name: "Workspace A" })
      .returning();
    const [wsB] = await adminDb
      .insert(schema.workspaces)
      .values({ slug: "ws-b", name: "Workspace B" })
      .returning();

    const [userA] = await adminDb
      .insert(schema.users)
      .values({ email: "user-a@example.com", displayName: "User A" })
      .returning();
    const [userB] = await adminDb
      .insert(schema.users)
      .values({ email: "user-b@example.com", displayName: "User B" })
      .returning();

    await adminDb.insert(schema.workspaceMembers).values([
      { workspaceId: wsA!.id, userId: userA!.id },
      { workspaceId: wsB!.id, userId: userB!.id },
    ]);

    await adminDb.insert(schema.auditLogs).values([
      { workspaceId: wsA!.id, actorId: userA!.id, actorType: "user", action: "log.a" },
      { workspaceId: wsB!.id, actorId: userB!.id, actorType: "user", action: "log.b" },
    ]);

    // Context workspace A: only sees workspace A, its members, and its audit logs
    await withTenantContext(appPool, { workspaceId: wsA!.id }, async (tx) => {
      const visibleWs = await tx.select().from(schema.workspaces);
      expect(visibleWs.length).toBe(1);
      expect(visibleWs[0]!.id).toBe(wsA!.id);

      const visibleMembers = await tx.select().from(schema.workspaceMembers);
      expect(visibleMembers.length).toBe(1);
      expect(visibleMembers[0]!.workspaceId).toBe(wsA!.id);

      const visibleLogs = await tx.select().from(schema.auditLogs);
      expect(visibleLogs.length).toBe(1);
      expect(visibleLogs[0]!.workspaceId).toBe(wsA!.id);
    });

    // Context userId only (userA): sees only memberships for User A and the workspaces they belong to
    await withTenantContext(appPool, { userId: userA!.id }, async (tx) => {
      const visibleWs = await tx.select().from(schema.workspaces);
      expect(visibleWs.length).toBe(1);
      expect(visibleWs[0]!.id).toBe(wsA!.id);

      const visibleMembers = await tx.select().from(schema.workspaceMembers);
      expect(visibleMembers.length).toBe(1);
      expect(visibleMembers[0]!.userId).toBe(userA!.id);
    });
  });

  // Proof 4: No context at all -> 0 rows (not an error) on all 3 tables
  it("Proof 4: No context at all returns 0 rows (not an error) on all 3 RLS tables", async () => {
    const adminDb = drizzle(adminClient, { schema });

    const [ws] = await adminDb
      .insert(schema.workspaces)
      .values({ slug: "ws-test", name: "Workspace Test" })
      .returning();
    const [user] = await adminDb
      .insert(schema.users)
      .values({ email: "no-context@example.com", displayName: "No Context" })
      .returning();
    await adminDb.insert(schema.workspaceMembers).values({ workspaceId: ws!.id, userId: user!.id });
    await adminDb
      .insert(schema.auditLogs)
      .values({ workspaceId: ws!.id, actorType: "system", action: "test" });

    await withTenantContext(appPool, {}, async (tx) => {
      const wRows = await tx.select().from(schema.workspaces);
      expect(wRows).toEqual([]);

      const mRows = await tx.select().from(schema.workspaceMembers);
      expect(mRows).toEqual([]);

      const aRows = await tx.select().from(schema.auditLogs);
      expect(aRows).toEqual([]);
    });
  });

  // Proof 5: In context A: inserting workspace_id = B fails with RLS violation; UPDATE/DELETE of B's rows affects 0 rows
  it("Proof 5: Context A cannot insert workspace_id = B (RLS error); UPDATE/DELETE of B affects 0 rows", async () => {
    const adminDb = drizzle(adminClient, { schema });

    const [wsA] = await adminDb
      .insert(schema.workspaces)
      .values({ slug: "ws-a", name: "Workspace A" })
      .returning();
    const [wsB] = await adminDb
      .insert(schema.workspaces)
      .values({ slug: "ws-b", name: "Workspace B" })
      .returning();

    const [userB] = await adminDb
      .insert(schema.users)
      .values({ email: "user-b@example.com", displayName: "User B" })
      .returning();
    await adminDb
      .insert(schema.workspaceMembers)
      .values({ workspaceId: wsB!.id, userId: userB!.id });

    // In context A: inserting workspace_id = B fails with RLS violation
    await withTenantContext(appPool, { workspaceId: wsA!.id }, async (tx) => {
      let insertError: Error | undefined;
      try {
        await tx.insert(schema.auditLogs).values({
          workspaceId: wsB!.id,
          actorType: "system",
          action: "forbidden.insert",
        });
      } catch (err) {
        insertError = err as Error;
      }
      expect(insertError).toBeDefined();
      const pgErr = (insertError?.cause as Error | undefined) ?? insertError;
      expect(pgErr?.message).toMatch(/violates row-level security policy/);
    });

    // In context A: UPDATE and DELETE of B's rows affects 0 rows (silent filter)
    await withTenantContext(appPool, { workspaceId: wsA!.id }, async (tx) => {
      // Updating workspace_members of workspace B in context A affects 0 rows
      const updateResult = await tx
        .update(schema.workspaceMembers)
        .set({ statusText: "hacked" })
        .where(eq(schema.workspaceMembers.workspaceId, wsB!.id));
      expect(updateResult.rowCount ?? 0).toBe(0);

      // Deleting workspace_members of workspace B in context A affects 0 rows
      const deleteResult = await tx
        .delete(schema.workspaceMembers)
        .where(eq(schema.workspaceMembers.workspaceId, wsB!.id));
      expect(deleteResult.rowCount ?? 0).toBe(0);
    });
  });

  // Proof 6: Workspace creation: id generated app-side + set as context -> insert succeeds; id different from context fails
  it("Proof 6: Workspace creation - app generates UUID and sets context; mismatch fails", async () => {
    // Use an admin query to obtain a native uuidv7
    const uuidRes = await adminClient.query("SELECT uuidv7()::text AS id1, uuidv7()::text AS id2");
    const targetId = uuidRes.rows[0].id1;
    const differentId = uuidRes.rows[0].id2;

    // Insert with matching context succeeds
    await withTenantContext(appPool, { workspaceId: targetId }, async (tx) => {
      const [created] = await tx
        .insert(schema.workspaces)
        .values({
          id: targetId,
          slug: "brand-new-ws",
          name: "Brand New Workspace",
        })
        .returning();
      expect(created!.id).toBe(targetId);
    });

    // Insert with mismatched ID must fail RLS WITH CHECK
    await withTenantContext(appPool, { workspaceId: targetId }, async (tx) => {
      let insertError: Error | undefined;
      try {
        await tx.insert(schema.workspaces).values({
          id: differentId,
          slug: "mismatched-ws",
          name: "Mismatched Workspace",
        });
      } catch (err) {
        insertError = err as Error;
      }
      expect(insertError).toBeDefined();
      const pgErr = (insertError?.cause as Error | undefined) ?? insertError;
      expect(pgErr?.message).toMatch(/violates row-level security policy/);
    });
  });

  // Proof 7: audit_logs: INSERT works in context; UPDATE and DELETE fail with SQLSTATE 42501 (permission denied)
  it("Proof 7: audit_logs - INSERT works in context; UPDATE and DELETE fail with SQLSTATE 42501", async () => {
    const adminDb = drizzle(adminClient, { schema });
    const [ws] = await adminDb
      .insert(schema.workspaces)
      .values({ slug: "audit-proof", name: "Audit Proof" })
      .returning();

    // INSERT works
    await withTenantContext(appPool, { workspaceId: ws!.id }, async (tx) => {
      const [log] = await tx
        .insert(schema.auditLogs)
        .values({
          workspaceId: ws!.id,
          actorType: "system",
          action: "allowed.create",
        })
        .returning();
      expect(log!.action).toBe("allowed.create");
    });

    // UPDATE fails with SQLSTATE 42501 (REVOKE UPDATE on audit_logs)
    await withTenantContext(appPool, { workspaceId: ws!.id }, async (_tx, client) => {
      let updateError: (Error & { code?: string }) | undefined;
      try {
        await client.query("UPDATE audit_logs SET action = 'tampered' WHERE workspace_id = $1", [
          ws!.id,
        ]);
      } catch (err) {
        updateError = err as Error & { code?: string };
      }
      expect(updateError).toBeDefined();
      expect(updateError?.code).toBe("42501"); // 42501 = insufficient_privilege
    });

    // DELETE fails with SQLSTATE 42501 (REVOKE DELETE on audit_logs)
    await withTenantContext(appPool, { workspaceId: ws!.id }, async (_tx, client) => {
      let deleteError: (Error & { code?: string }) | undefined;
      try {
        await client.query("DELETE FROM audit_logs WHERE workspace_id = $1", [ws!.id]);
      } catch (err) {
        deleteError = err as Error & { code?: string };
      }
      expect(deleteError).toBeDefined();
      expect(deleteError?.code).toBe("42501");
    });
  });

  // Proof 8: Pool leak test: pool max=1; tx1 with context A, then tx2 with no context on same connection -> 0 rows
  it("Proof 8: Pool connection does not leak tenant context across transactions", async () => {
    const adminDb = drizzle(adminClient, { schema });
    const [ws] = await adminDb
      .insert(schema.workspaces)
      .values({ slug: "pool-leak-test", name: "Pool Leak Test" })
      .returning();

    const singleConnPool = new pg.Pool({ connectionString: runtimeUrl, max: 1 });

    try {
      // tx1: sets context to ws.id and verifies it sees the workspace
      await withTenantContext(singleConnPool, { workspaceId: ws!.id }, async (tx) => {
        const rows = await tx.select().from(schema.workspaces);
        expect(rows.length).toBe(1);
        expect(rows[0]!.id).toBe(ws!.id);
      });

      // tx2: uses the exact same connection without context -> must see 0 rows
      await withTenantContext(singleConnPool, {}, async (tx) => {
        const rows = await tx.select().from(schema.workspaces);
        expect(rows.length).toBe(0);
      });

      // Also verify direct query on connection has empty/null GUC
      const directClient = await singleConnPool.connect();
      try {
        const res = await directClient.query("SELECT app_current_workspace_id() AS ws_id");
        expect(res.rows[0].ws_id).toBeNull();
      } finally {
        directClient.release();
      }
    } finally {
      await singleConnPool.end();
    }
  });

  // Proof 9: Non-UUID workspaceId is rejected by Zod before any query is sent
  it("Proof 9: Non-UUID workspaceId is rejected by Zod before touching the database", async () => {
    const connectSpy = vi.spyOn(appPool, "connect");

    let thrownError: unknown;
    try {
      await withTenantContext(appPool, { workspaceId: "not-a-valid-uuid" }, async () => {});
    } catch (err) {
      thrownError = err;
    }

    expect(thrownError).toBeInstanceOf(ZodError);
    // Verified that connect was not even invoked
    expect(connectSpy).not.toHaveBeenCalled();
    connectSpy.mockRestore();
  });

  // Proof 10: Role privileges: empulz_app has exactly minimal privileges on all 4 tables
  it("Proof 10: empulz_app table privileges match exact minimal matrix", async () => {
    const query = `
      SELECT
        t.tab,
        p.priv,
        has_table_privilege('empulz_app', t.tab, p.priv) AS allowed
      FROM (VALUES ('workspaces'), ('workspace_members'), ('audit_logs'), ('users'), ('sessions'), ('messages'), ('message_edits'), ('message_reactions'), ('message_mentions'), ('oauth_connections'), ('link_unfurls')) AS t(tab)
      CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) AS p(priv)
      ORDER BY t.tab, p.priv;
    `;

    const res = await adminClient.query<{ tab: string; priv: string; allowed: boolean }>(query);
    const privilegesByTable: Record<string, Record<string, boolean>> = {};
    for (const row of res.rows) {
      const tablePrivs = privilegesByTable[row.tab] ?? {};
      tablePrivs[row.priv] = row.allowed;
      privilegesByTable[row.tab] = tablePrivs;
    }

    expect(privilegesByTable["workspaces"]).toEqual({
      SELECT: true,
      INSERT: true,
      UPDATE: true,
      DELETE: true,
      TRUNCATE: false,
      REFERENCES: false,
      TRIGGER: false,
    });

    expect(privilegesByTable["workspace_members"]).toEqual({
      SELECT: true,
      INSERT: true,
      UPDATE: true,
      DELETE: true,
      TRUNCATE: false,
      REFERENCES: false,
      TRIGGER: false,
    });

    expect(privilegesByTable["audit_logs"]).toEqual({
      SELECT: true,
      INSERT: true,
      UPDATE: false,
      DELETE: false,
      TRUNCATE: false,
      REFERENCES: false,
      TRIGGER: false,
    });

    expect(privilegesByTable["users"]).toEqual({
      SELECT: true,
      INSERT: true,
      UPDATE: true,
      DELETE: false,
      TRUNCATE: false,
      REFERENCES: false,
      TRIGGER: false,
    });

    expect(privilegesByTable["sessions"]).toEqual({
      SELECT: true,
      INSERT: true,
      UPDATE: true,
      DELETE: false,
      TRUNCATE: false,
      REFERENCES: false,
      TRIGGER: false,
    });

    expect(privilegesByTable["messages"]).toEqual({
      SELECT: true,
      INSERT: true,
      UPDATE: true,
      DELETE: false,
      TRUNCATE: false,
      REFERENCES: false,
      TRIGGER: false,
    });

    expect(privilegesByTable["message_edits"]).toEqual({
      SELECT: true,
      INSERT: true,
      UPDATE: false,
      DELETE: false,
      TRUNCATE: false,
      REFERENCES: false,
      TRIGGER: false,
    });

    expect(privilegesByTable["message_reactions"]).toEqual({
      SELECT: true,
      INSERT: true,
      UPDATE: false,
      DELETE: true,
      TRUNCATE: false,
      REFERENCES: false,
      TRIGGER: false,
    });

    expect(privilegesByTable["message_mentions"]).toEqual({
      SELECT: true,
      INSERT: true,
      UPDATE: false,
      DELETE: false,
      TRUNCATE: false,
      REFERENCES: false,
      TRIGGER: false,
    });

    expect(privilegesByTable["oauth_connections"]).toEqual({
      SELECT: true,
      INSERT: true,
      UPDATE: true,
      DELETE: true,
      TRUNCATE: false,
      REFERENCES: false,
      TRIGGER: false,
    });

    expect(privilegesByTable["link_unfurls"]).toEqual({
      SELECT: true,
      INSERT: true,
      UPDATE: true,
      DELETE: false,
      TRUNCATE: false,
      REFERENCES: false,
      TRIGGER: false,
    });
  });

  // Proof 11: Account-level audit logs RLS isolation
  it("Proof 11: Dual audit_logs RLS policy: tenant isolation, account-level user isolation, no context = 0 rows, UPDATE/DELETE 42501", async () => {
    const adminDb = drizzle(adminClient, { schema });

    const [wsA] = await adminDb
      .insert(schema.workspaces)
      .values({ slug: "audit-ws-a", name: "Audit WS A" })
      .returning();
    const [wsB] = await adminDb
      .insert(schema.workspaces)
      .values({ slug: "audit-ws-b", name: "Audit WS B" })
      .returning();

    const [userA] = await adminDb
      .insert(schema.users)
      .values({ email: "audit-user-a@example.com", displayName: "Audit User A" })
      .returning();
    const [userB] = await adminDb
      .insert(schema.users)
      .values({ email: "audit-user-b@example.com", displayName: "Audit User B" })
      .returning();

    // 1. Tenant A workspace log
    await adminDb.insert(schema.auditLogs).values({
      workspaceId: wsA!.id,
      actorId: userA!.id,
      actorType: "user",
      action: "wsA.event",
    });

    // 2. Tenant B workspace log
    await adminDb.insert(schema.auditLogs).values({
      workspaceId: wsB!.id,
      actorId: userB!.id,
      actorType: "user",
      action: "wsB.event",
    });

    // 3. User A account-level log (workspace_id = null)
    await adminDb.insert(schema.auditLogs).values({
      workspaceId: null,
      actorId: userA!.id,
      actorType: "user",
      action: "auth.signup_userA",
    });

    // 4. User B account-level log (workspace_id = null)
    await adminDb.insert(schema.auditLogs).values({
      workspaceId: null,
      actorId: userB!.id,
      actorType: "user",
      action: "auth.signup_userB",
    });

    // Verification 1: In context workspace A -> sees only wsA.event
    await withTenantContext(appPool, { workspaceId: wsA!.id }, async (tx) => {
      const logs = await tx.select().from(schema.auditLogs);
      expect(logs.length).toBe(1);
      expect(logs[0]!.action).toBe("wsA.event");
    });

    // Verification 2: In context user A (no workspace) -> sees only user A's account-level log
    await withTenantContext(appPool, { userId: userA!.id }, async (tx) => {
      const logs = await tx.select().from(schema.auditLogs);
      expect(logs.length).toBe(1);
      expect(logs[0]!.action).toBe("auth.signup_userA");
    });

    // Verification 3: In context user B (no workspace) -> sees only user B's account-level log
    await withTenantContext(appPool, { userId: userB!.id }, async (tx) => {
      const logs = await tx.select().from(schema.auditLogs);
      expect(logs.length).toBe(1);
      expect(logs[0]!.action).toBe("auth.signup_userB");
    });

    // Verification 4: No context at all -> returns 0 rows
    await withTenantContext(appPool, {}, async (tx) => {
      const logs = await tx.select().from(schema.auditLogs);
      expect(logs).toEqual([]);
    });

    // Verification 5: UPDATE on account-level audit log fails with 42501
    await withTenantContext(appPool, { userId: userA!.id }, async (_tx, client) => {
      let updateError: (Error & { code?: string }) | undefined;
      try {
        await client.query("UPDATE audit_logs SET action = 'tampered' WHERE workspace_id IS NULL");
      } catch (err) {
        updateError = err as Error & { code?: string };
      }
      expect(updateError).toBeDefined();
      expect(updateError?.code).toBe("42501");
    });

    // Verification 6: DELETE on account-level audit log fails with 42501
    await withTenantContext(appPool, { userId: userA!.id }, async (_tx, client) => {
      let deleteError: (Error & { code?: string }) | undefined;
      try {
        await client.query("DELETE FROM audit_logs WHERE workspace_id IS NULL");
      } catch (err) {
        deleteError = err as Error & { code?: string };
      }
      expect(deleteError).toBeDefined();
      expect(deleteError?.code).toBe("42501");
    });
  });

  // Proof 12: invite GUC lookup: with GUC returns exactly 1 row, without GUC returns 0, wrong hash returns 0
  it("invite GUC lookup: with GUC returns exactly 1 row, without GUC returns 0, wrong hash returns 0", async () => {
    const adminDb = drizzle(adminClient, { schema });

    const [ws] = await adminDb
      .insert(schema.workspaces)
      .values({ slug: "invite-proof-ws", name: "Invite Proof Workspace" })
      .returning();

    const [user] = await adminDb
      .insert(schema.users)
      .values({ email: "invite-creator@example.com", displayName: "Creator" })
      .returning();

    const rawToken = "super-secret-invite-token-abc";
    const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");
    const wrongHash = crypto.createHash("sha256").update("wrong-token-xyz").digest("hex");

    await adminDb.insert(schema.workspaceInvites).values({
      workspaceId: ws!.id,
      tokenHash,
      createdBy: user!.id,
      expiresAt: new Date(Date.now() + 86400000),
      maxUses: 10,
    });

    // 1. With correct invite token GUC -> returns exactly 1 row
    await withInviteLookup(appPool, tokenHash, async (tx) => {
      const rows = await tx.select().from(schema.workspaceInvites);
      expect(rows.length).toBe(1);
      expect(rows[0]!.tokenHash).toBe(tokenHash);
      expect(rows[0]!.workspaceId).toBe(ws!.id);
    });

    // 2. Without GUC (standard user/empty context) -> returns 0 rows
    await withTenantContext(appPool, {}, async (tx) => {
      const rows = await tx.select().from(schema.workspaceInvites);
      expect(rows).toEqual([]);
    });

    // 3. With wrong hash -> returns 0 rows
    await withInviteLookup(appPool, wrongHash, async (tx) => {
      const rows = await tx.select().from(schema.workspaceInvites);
      expect(rows).toEqual([]);
    });
  });

  // Proof 13: user A listing memberships never sees B's rows (also at SQL level under user ctx)
  it("user A listing memberships never sees B's rows (also at SQL level under user ctx)", async () => {
    const adminDb = drizzle(adminClient, { schema });

    const [wsA] = await adminDb
      .insert(schema.workspaces)
      .values({ slug: "ws-a", name: "Workspace A" })
      .returning();

    const [wsB] = await adminDb
      .insert(schema.workspaces)
      .values({ slug: "ws-b", name: "Workspace B" })
      .returning();

    const [userA] = await adminDb
      .insert(schema.users)
      .values({ email: "user-a@example.com", displayName: "User A" })
      .returning();

    const [userB] = await adminDb
      .insert(schema.users)
      .values({ email: "user-b@example.com", displayName: "User B" })
      .returning();

    await adminDb.insert(schema.workspaceMembers).values([
      { workspaceId: wsA!.id, userId: userA!.id, role: "owner" },
      { workspaceId: wsB!.id, userId: userB!.id, role: "owner" },
    ]);

    // User A under user ctx: sees only user A's membership
    await withTenantContext(appPool, { userId: userA!.id }, async (tx) => {
      const rows = await tx.select().from(schema.workspaceMembers);
      expect(rows.length).toBe(1);
      expect(rows[0]!.userId).toBe(userA!.id);
      expect(rows[0]!.workspaceId).toBe(wsA!.id);
    });

    // User B under user ctx: sees only user B's membership
    await withTenantContext(appPool, { userId: userB!.id }, async (tx) => {
      const rows = await tx.select().from(schema.workspaceMembers);
      expect(rows.length).toBe(1);
      expect(rows[0]!.userId).toBe(userB!.id);
      expect(rows[0]!.workspaceId).toBe(wsB!.id);
    });

    // Empty context: sees 0 rows
    await withTenantContext(appPool, {}, async (tx) => {
      const rows = await tx.select().from(schema.workspaceMembers);
      expect(rows).toEqual([]);
    });
  });

  // Proof 14: RLS proofs for channels + channel_members
  it("Proof 14: RLS proofs for channels + channel_members - isolation, no-context-denied, cross-tenant insert denied", async () => {
    // 1. Verify FORCE ROW LEVEL SECURITY on channels and channel_members
    const rlsRes = await adminClient.query(`
      SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
      WHERE relname IN ('channels', 'channel_members')
    `);
    expect(rlsRes.rows.length).toBe(2);
    for (const row of rlsRes.rows) {
      expect(row.relrowsecurity).toBe(true);
      expect(row.relforcerowsecurity).toBe(true);
    }

    // 2. Minimal grants: channels table has NO DELETE permission for empulz_app
    await withTenantContext(appPool, {}, async (_tx, client) => {
      let deleteError: { code?: string } | undefined;
      try {
        await client.query(
          "DELETE FROM channels WHERE id = '00000000-0000-0000-0000-000000000000'",
        );
      } catch (err: unknown) {
        deleteError = err as { code?: string };
      }
      expect(deleteError).toBeDefined();
      expect(deleteError?.code).toBe("42501");
    });

    const adminDb = drizzle(adminClient, { schema });

    const [wsA] = await adminDb
      .insert(schema.workspaces)
      .values({ slug: "ws-a-chan", name: "Workspace A" })
      .returning();

    const [wsB] = await adminDb
      .insert(schema.workspaces)
      .values({ slug: "ws-b-chan", name: "Workspace B" })
      .returning();

    const [userA] = await adminDb
      .insert(schema.users)
      .values({ email: "user-a-chan@example.com", displayName: "User A" })
      .returning();

    const [userB] = await adminDb
      .insert(schema.users)
      .values({ email: "user-b-chan@example.com", displayName: "User B" })
      .returning();

    // Insert channel in Workspace A and channel in Workspace B directly via admin
    const [chA] = await adminDb
      .insert(schema.channels)
      .values({
        workspaceId: wsA!.id,
        type: "public",
        name: "general-a",
        createdBy: userA!.id,
      })
      .returning();

    const [chB] = await adminDb
      .insert(schema.channels)
      .values({
        workspaceId: wsB!.id,
        type: "public",
        name: "general-b",
        createdBy: userB!.id,
      })
      .returning();

    await adminDb.insert(schema.channelMembers).values([
      { channelId: chA!.id, workspaceId: wsA!.id, userId: userA!.id },
      { channelId: chB!.id, workspaceId: wsB!.id, userId: userB!.id },
    ]);

    // 3. Tenant Isolation: under Tenant A context, only Channel A is visible
    await withTenantContext(appPool, { workspaceId: wsA!.id, userId: userA!.id }, async (tx) => {
      const chRows = await tx.select().from(schema.channels);
      expect(chRows.length).toBe(1);
      expect(chRows[0]!.id).toBe(chA!.id);

      const memRows = await tx.select().from(schema.channelMembers);
      expect(memRows.length).toBe(1);
      expect(memRows[0]!.channelId).toBe(chA!.id);
    });

    // Under Tenant B context, only Channel B is visible
    await withTenantContext(appPool, { workspaceId: wsB!.id, userId: userB!.id }, async (tx) => {
      const chRows = await tx.select().from(schema.channels);
      expect(chRows.length).toBe(1);
      expect(chRows[0]!.id).toBe(chB!.id);

      const memRows = await tx.select().from(schema.channelMembers);
      expect(memRows.length).toBe(1);
      expect(memRows[0]!.channelId).toBe(chB!.id);
    });

    // 4. No-Context Denied: without tenant context, 0 rows returned
    await withTenantContext(appPool, {}, async (tx) => {
      const chRows = await tx.select().from(schema.channels);
      expect(chRows).toEqual([]);

      const memRows = await tx.select().from(schema.channelMembers);
      expect(memRows).toEqual([]);
    });

    // 5. Cross-Tenant Insert Denied: inserting channel for wsB while in wsA context fails RLS WITH CHECK
    await withTenantContext(appPool, { workspaceId: wsA!.id, userId: userA!.id }, async (tx) => {
      let insertError: Error | undefined;
      try {
        await tx.insert(schema.channels).values({
          workspaceId: wsB!.id,
          type: "public",
          name: "cross-tenant-channel",
          createdBy: userA!.id,
        });
      } catch (err: unknown) {
        insertError = err as Error;
      }
      expect(insertError).toBeDefined();
      const pgErr = (insertError?.cause ?? insertError) as
        { code?: string; message?: string } | undefined;
      expect(pgErr?.code).toBe("42501");
      expect(pgErr?.message).toMatch(/violates row-level security policy/);
    });

    // Cross-tenant channel_members insert denied
    await withTenantContext(appPool, { workspaceId: wsA!.id, userId: userA!.id }, async (tx) => {
      let insertError: Error | undefined;
      try {
        await tx.insert(schema.channelMembers).values({
          channelId: chB!.id,
          workspaceId: wsB!.id,
          userId: userA!.id,
        });
      } catch (err: unknown) {
        insertError = err as Error;
      }
      expect(insertError).toBeDefined();
      const pgErr = (insertError?.cause ?? insertError) as
        { code?: string; message?: string } | undefined;
      expect(pgErr?.code).toBe("42501");
      expect(pgErr?.message).toMatch(/violates row-level security policy/);
    });
  });

  // Proof 15: RLS proofs & minimal grants for messages, message_edits, message_reactions, message_mentions
  it("Proof 15: RLS proofs for messages, message_edits, message_reactions, message_mentions", async () => {
    // 1. Verify FORCE ROW LEVEL SECURITY on all 4 message tables
    const rlsRes = await adminClient.query(`
      SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
      WHERE relname IN ('messages', 'message_edits', 'message_reactions', 'message_mentions')
    `);
    expect(rlsRes.rows.length).toBe(4);
    for (const row of rlsRes.rows) {
      expect(row.relrowsecurity).toBe(true);
      expect(row.relforcerowsecurity).toBe(true);
    }

    // 2. Minimal grants enforcement at SQL execution time (42501)
    const deniedStatements = [
      "DELETE FROM messages WHERE id = '00000000-0000-0000-0000-000000000000'",
      "UPDATE message_edits SET previous_body = 'x' WHERE id = '00000000-0000-0000-0000-000000000000'",
      "DELETE FROM message_edits WHERE id = '00000000-0000-0000-0000-000000000000'",
      "UPDATE message_reactions SET emoji = '🔥' WHERE message_id = '00000000-0000-0000-0000-000000000000'",
      "UPDATE message_mentions SET user_id = '00000000-0000-0000-0000-000000000000' WHERE message_id = '00000000-0000-0000-0000-000000000000'",
      "DELETE FROM message_mentions WHERE message_id = '00000000-0000-0000-0000-000000000000'",
    ];

    for (const stmt of deniedStatements) {
      await withTenantContext(appPool, {}, async (_tx, client) => {
        let privErr: { code?: string } | undefined;
        try {
          await client.query(stmt);
        } catch (err: unknown) {
          privErr = err as { code?: string };
        }
        expect(privErr, `Expected 42501 for statement: ${stmt}`).toBeDefined();
        expect(privErr?.code).toBe("42501");
      });
    }

    const adminDb = drizzle(adminClient, { schema });
    const [wsA] = await adminDb
      .insert(schema.workspaces)
      .values({ slug: "ws-a-msg", name: "Msg WS A" })
      .returning();
    const [wsB] = await adminDb
      .insert(schema.workspaces)
      .values({ slug: "ws-b-msg", name: "Msg WS B" })
      .returning();

    const [userA] = await adminDb
      .insert(schema.users)
      .values({ email: "user-a-msg@example.com", displayName: "Msg User A" })
      .returning();
    const [userB] = await adminDb
      .insert(schema.users)
      .values({ email: "user-b-msg@example.com", displayName: "Msg User B" })
      .returning();

    const [chA] = await adminDb
      .insert(schema.channels)
      .values({ workspaceId: wsA!.id, type: "public", name: "gen-a", createdBy: userA!.id })
      .returning();
    const [chB] = await adminDb
      .insert(schema.channels)
      .values({ workspaceId: wsB!.id, type: "public", name: "gen-b", createdBy: userB!.id })
      .returning();

    const [msgA] = await adminDb
      .insert(schema.messages)
      .values({
        workspaceId: wsA!.id,
        channelId: chA!.id,
        seq: 1,
        authorId: userA!.id,
        clientMsgId: crypto.randomUUID(),
        body: "Hello A",
      })
      .returning();
    const [msgB] = await adminDb
      .insert(schema.messages)
      .values({
        workspaceId: wsB!.id,
        channelId: chB!.id,
        seq: 1,
        authorId: userB!.id,
        clientMsgId: crypto.randomUUID(),
        body: "Hello B",
      })
      .returning();

    await adminDb.insert(schema.messageEdits).values([
      { messageId: msgA!.id, workspaceId: wsA!.id, previousBody: "Before A", editedBy: userA!.id },
      { messageId: msgB!.id, workspaceId: wsB!.id, previousBody: "Before B", editedBy: userB!.id },
    ]);
    await adminDb.insert(schema.messageReactions).values([
      { messageId: msgA!.id, workspaceId: wsA!.id, userId: userA!.id, emoji: "👍" },
      { messageId: msgB!.id, workspaceId: wsB!.id, userId: userB!.id, emoji: "🔥" },
    ]);
    await adminDb.insert(schema.messageMentions).values([
      { messageId: msgA!.id, workspaceId: wsA!.id, channelId: chA!.id, userId: userA!.id },
      { messageId: msgB!.id, workspaceId: wsB!.id, channelId: chB!.id, userId: userB!.id },
    ]);

    // 3. Tenant Isolation: Tenant A context sees only Workspace A rows across all 4 tables
    await withTenantContext(appPool, { workspaceId: wsA!.id, userId: userA!.id }, async (tx) => {
      const mRows = await tx.select().from(schema.messages);
      expect(mRows.map((r) => r.id)).toEqual([msgA!.id]);
      const eRows = await tx.select().from(schema.messageEdits);
      expect(eRows.map((r) => r.messageId)).toEqual([msgA!.id]);
      const rRows = await tx.select().from(schema.messageReactions);
      expect(rRows.map((r) => r.messageId)).toEqual([msgA!.id]);
      const mnRows = await tx.select().from(schema.messageMentions);
      expect(mnRows.map((r) => r.messageId)).toEqual([msgA!.id]);
    });

    // Tenant B context sees only Workspace B rows across all 4 tables
    await withTenantContext(appPool, { workspaceId: wsB!.id, userId: userB!.id }, async (tx) => {
      const mRows = await tx.select().from(schema.messages);
      expect(mRows.map((r) => r.id)).toEqual([msgB!.id]);
      const eRows = await tx.select().from(schema.messageEdits);
      expect(eRows.map((r) => r.messageId)).toEqual([msgB!.id]);
      const rRows = await tx.select().from(schema.messageReactions);
      expect(rRows.map((r) => r.messageId)).toEqual([msgB!.id]);
      const mnRows = await tx.select().from(schema.messageMentions);
      expect(mnRows.map((r) => r.messageId)).toEqual([msgB!.id]);
    });

    // 4. No-Context Denied: without tenant context, 0 rows on all 4 tables
    await withTenantContext(appPool, {}, async (tx) => {
      expect(await tx.select().from(schema.messages)).toEqual([]);
      expect(await tx.select().from(schema.messageEdits)).toEqual([]);
      expect(await tx.select().from(schema.messageReactions)).toEqual([]);
      expect(await tx.select().from(schema.messageMentions)).toEqual([]);
    });

    // 5. Cross-Tenant Insert Denied (42501) on all 4 tables
    const crossTenantCases: Array<{
      label: string;
      run: (client: pg.PoolClient) => Promise<unknown>;
    }> = [
      {
        label: "messages",
        run: (client) =>
          client.query(
            `INSERT INTO messages (workspace_id, channel_id, seq, author_id, client_msg_id, body) VALUES ($1, $2, 999999, $3, $4, 'cross')`,
            [wsB!.id, chB!.id, userA!.id, crypto.randomUUID()],
          ),
      },
      {
        label: "message_edits",
        run: (client) =>
          client.query(
            `INSERT INTO message_edits (message_id, workspace_id, previous_body, edited_by) VALUES ($1, $2, 'x', $3)`,
            [msgB!.id, wsB!.id, userA!.id],
          ),
      },
      {
        label: "message_reactions",
        run: (client) =>
          client.query(
            `INSERT INTO message_reactions (message_id, workspace_id, user_id, emoji) VALUES ($1, $2, $3, '👍')`,
            [msgB!.id, wsB!.id, userA!.id],
          ),
      },
      {
        label: "message_mentions",
        run: (client) =>
          client.query(
            `INSERT INTO message_mentions (message_id, workspace_id, channel_id, user_id) VALUES ($1, $2, $3, $4)`,
            [msgB!.id, wsB!.id, chB!.id, userA!.id],
          ),
      },
    ];

    for (const c of crossTenantCases) {
      await withTenantContext(
        appPool,
        { workspaceId: wsA!.id, userId: userA!.id },
        async (_tx, client) => {
          let caught: Error | undefined;
          try {
            await c.run(client);
          } catch (err) {
            caught = err as Error;
          }
          expect(caught, `Expected RLS 42501 on ${c.label}`).toBeDefined();
          const pgErr = (caught?.cause ?? caught) as { code?: string; message?: string };
          expect(pgErr?.code).toBe("42501");
          expect(pgErr?.message).toMatch(/violates row-level security policy/);
        },
      );
    }
  });

  // Proof 16: GitHub integration tables RLS & minimal grant enforcement
  it("Proof 16: oauth_connections and link_unfurls enforce FORCE RLS, tenant isolation, no context = 0 rows, cross-tenant 42501, and link_unfurls DELETE 42501", async () => {
    const rlsRes = await adminClient.query<{
      relname: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      `SELECT relname, relrowsecurity, relforcerowsecurity
       FROM pg_class
       WHERE relname IN ('oauth_connections', 'link_unfurls')
       ORDER BY relname`,
    );
    expect(rlsRes.rows).toEqual([
      { relname: "link_unfurls", relrowsecurity: true, relforcerowsecurity: true },
      { relname: "oauth_connections", relrowsecurity: true, relforcerowsecurity: true },
    ]);

    const adminDb = drizzle(adminClient, { schema });
    const [wsA] = await adminDb
      .insert(schema.workspaces)
      .values({ name: "Int WS A", slug: "int-ws-a" })
      .returning();
    const [wsB] = await adminDb
      .insert(schema.workspaces)
      .values({ name: "Int WS B", slug: "int-ws-b" })
      .returning();

    const [userA] = await adminDb
      .insert(schema.users)
      .values({ email: "int-a@example.com", displayName: "Int A" })
      .returning();
    const [userB] = await adminDb
      .insert(schema.users)
      .values({ email: "int-b@example.com", displayName: "Int B" })
      .returning();

    const [chA] = await adminDb
      .insert(schema.channels)
      .values({ workspaceId: wsA!.id, type: "public", name: "int-a", createdBy: userA!.id })
      .returning();
    const [chB] = await adminDb
      .insert(schema.channels)
      .values({ workspaceId: wsB!.id, type: "public", name: "int-b", createdBy: userB!.id })
      .returning();

    const [msgA] = await adminDb
      .insert(schema.messages)
      .values({
        workspaceId: wsA!.id,
        channelId: chA!.id,
        seq: 1,
        authorId: userA!.id,
        clientMsgId: crypto.randomUUID(),
        body: "https://github.com/octocat/Hello-World",
      })
      .returning();
    const [msgB] = await adminDb
      .insert(schema.messages)
      .values({
        workspaceId: wsB!.id,
        channelId: chB!.id,
        seq: 1,
        authorId: userB!.id,
        clientMsgId: crypto.randomUUID(),
        body: "https://github.com/vercel/next.js",
      })
      .returning();

    await adminDb.insert(schema.oauthConnections).values([
      {
        workspaceId: wsA!.id,
        userId: userA!.id,
        provider: "github",
        externalUserId: "101",
        externalUsername: "octo-a",
        accessTokenCiphertext: "v1:iv:tag:ctA",
      },
      {
        workspaceId: wsB!.id,
        userId: userB!.id,
        provider: "github",
        externalUserId: "202",
        externalUsername: "octo-b",
        accessTokenCiphertext: "v1:iv:tag:ctB",
      },
    ]);

    await adminDb.insert(schema.linkUnfurls).values([
      {
        messageId: msgA!.id,
        channelId: chA!.id,
        workspaceId: wsA!.id,
        url: "https://github.com/octocat/Hello-World",
        kind: "github_repo",
        title: "octocat/Hello-World",
      },
      {
        messageId: msgB!.id,
        channelId: chB!.id,
        workspaceId: wsB!.id,
        url: "https://github.com/vercel/next.js",
        kind: "github_repo",
        title: "vercel/next.js",
      },
    ]);

    await withTenantContext(appPool, { workspaceId: wsA!.id, userId: userA!.id }, async (tx) => {
      const oauthRows = await tx.select().from(schema.oauthConnections);
      expect(oauthRows.map((r) => r.externalUsername)).toEqual(["octo-a"]);
      const unfurlRows = await tx.select().from(schema.linkUnfurls);
      expect(unfurlRows.map((r) => r.messageId)).toEqual([msgA!.id]);
    });

    await withTenantContext(appPool, {}, async (tx) => {
      expect(await tx.select().from(schema.oauthConnections)).toEqual([]);
      expect(await tx.select().from(schema.linkUnfurls)).toEqual([]);
    });

    const denyCases: Array<(client: pg.PoolClient) => Promise<unknown>> = [
      (client) =>
        client.query(
          `INSERT INTO oauth_connections (workspace_id, user_id, provider, external_user_id, external_username, access_token_ciphertext)
           VALUES ($1, $2, 'github', '999', 'evil', 'v1:a:b:c')`,
          [wsB!.id, userA!.id],
        ),
      (client) =>
        client.query(
          `INSERT INTO link_unfurls (message_id, channel_id, workspace_id, url, kind, title)
           VALUES ($1, $2, $3, 'https://github.com/x/y', 'github_repo', 'x/y')`,
          [msgB!.id, chB!.id, wsB!.id],
        ),
      (client) => client.query(`DELETE FROM link_unfurls WHERE message_id = $1`, [msgA!.id]),
    ];

    for (const runDeny of denyCases) {
      await withTenantContext(
        appPool,
        { workspaceId: wsA!.id, userId: userA!.id },
        async (_tx, client) => {
          await expect(runDeny(client)).rejects.toMatchObject({ code: "42501" });
        },
      );
    }
  });
});
