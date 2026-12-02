import crypto from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { presignAttachmentSchema } from "@empulz/shared";
import pg from "pg";
import { hashPassword } from "../auth/argon2.js";
import { allocateChannelSeq, appendChannelEvent } from "../realtime/channel-events.js";
import { assertLocalhost, loadEnvIfPresent } from "../db/seed.js";
import {
  createLocalStorageService,
  createSafeStorageKey,
  getDefaultStorageDir,
} from "../storage/storage-service.js";
import { LOGIN_DEMO_EMAIL_DOMAIN, LOGIN_DEMO_PERSONAS } from "./personas.js";
import { generateArchitectureDiagramPng } from "./png-diagram.js";

export const LOGIN_DEMO_WORKSPACES = [
  {
    id: "01936d00-0001-7000-8000-000000000001",
    slug: "empulz-core-demo",
    name: "Empulz Core",
  },
  {
    id: "01936d00-0002-7000-8000-000000000001",
    slug: "kernel-cloud-demo",
    name: "Kernel Cloud",
  },
  {
    id: "01936d00-0003-7000-8000-000000000001",
    slug: "chronos-security-demo",
    name: "Chronos Security",
  },
] as const;

export const LOGIN_DEMO_WORKSPACE_SLUGS = LOGIN_DEMO_WORKSPACES.map((w) => w.slug);

const DEVON_EMAIL = `devon${LOGIN_DEMO_EMAIL_DOMAIN}`;

const DEMO_USERS = [
  {
    id: "01936d00-0000-7000-8000-00000000000a",
    email: LOGIN_DEMO_PERSONAS[0]!.email,
    displayName: LOGIN_DEMO_PERSONAS[0]!.displayName,
    baseRole: "owner" as const,
    statusEmoji: "⚡",
    statusText: "Shipping Empulz Core",
    statusSource: "manual" as const,
  },
  {
    id: "01936d00-0000-7000-8000-00000000000b",
    email: LOGIN_DEMO_PERSONAS[1]!.email,
    displayName: LOGIN_DEMO_PERSONAS[1]!.displayName,
    baseRole: "admin" as const,
    statusEmoji: "📅",
    statusText: "Architecture review",
    statusSource: "calendar" as const,
  },
  {
    id: "01936d00-0000-7000-8000-00000000000c",
    email: LOGIN_DEMO_PERSONAS[2]!.email,
    displayName: LOGIN_DEMO_PERSONAS[2]!.displayName,
    baseRole: "member" as const,
    statusEmoji: "🛡️",
    statusText: "Triaging #incident-response",
    statusSource: "manual" as const,
  },
  {
    id: "01936d00-0000-7000-8000-00000000000d",
    email: LOGIN_DEMO_PERSONAS[3]!.email,
    displayName: LOGIN_DEMO_PERSONAS[3]!.displayName,
    baseRole: "member" as const,
    statusEmoji: "🎧",
    statusText: "Deep focus",
    statusSource: "manual" as const,
  },
  {
    id: "01936d00-0000-7000-8000-00000000000e",
    email: DEVON_EMAIL,
    displayName: "Devon Brooks",
    baseRole: "member" as const,
    statusEmoji: null,
    statusText: null,
    statusSource: "manual" as const,
  },
] as const;

function assertNotProduction(): void {
  if (process.env.NODE_ENV === "production") {
    throw new Error("Login Demo seed/reset refused: cannot run when NODE_ENV=production.");
  }
}

function makeUuid(wsIndex: number, seq: number): string {
  const wsHex = wsIndex.toString(16).padStart(4, "0");
  const seqHex = seq.toString(16).padStart(12, "0");
  return `01936d00-${wsHex}-7000-8000-${seqHex}`;
}

function makeDmHash(userA: string, userB: string): string {
  return crypto.createHash("sha256").update([userA, userB].sort().join(":")).digest("hex");
}

function resolveMigrationConnectionString(targetUrl?: string): string {
  loadEnvIfPresent();
  const connectionString = targetUrl ?? process.env.DATABASE_MIGRATION_URL;
  if (!connectionString) {
    throw new Error(
      "DATABASE_MIGRATION_URL environment variable is required for Login Demo seed/reset, but was not set.",
    );
  }
  assertLocalhost(connectionString);
  return connectionString;
}

export interface LoginDemoSeedOptions {
  targetUrl?: string;
  storageDir?: string;
}

export interface LoginDemoResetResult {
  deletedWorkspaces: number;
  deletedUsers: number;
  deletedSessions: number;
}

export async function runLoginDemoReset(
  options: LoginDemoSeedOptions = {},
): Promise<LoginDemoResetResult> {
  assertNotProduction();
  const connectionString = resolveMigrationConnectionString(options.targetUrl);
  const storageDir = path.resolve(options.storageDir ?? getDefaultStorageDir());

  const client = new pg.Client({ connectionString });
  await client.connect();

  const storageKeysToDelete: string[] = [];
  let deletedWorkspaces = 0;
  let deletedUsers = 0;
  let deletedSessions = 0;

  try {
    await client.query("BEGIN");

    const wsRes = await client.query<{ id: string }>(
      `SELECT id FROM workspaces WHERE slug = ANY($1::text[])`,
      [LOGIN_DEMO_WORKSPACE_SLUGS],
    );
    const workspaceIds = wsRes.rows.map((r) => r.id);

    const userRes = await client.query<{ id: string }>(`SELECT id FROM users WHERE email LIKE $1`, [
      `%${LOGIN_DEMO_EMAIL_DOMAIN}`,
    ]);
    const demoUserIds = userRes.rows.map((r) => r.id);

    for (const wsId of workspaceIds) {
      await client.query(`SELECT set_config('app.current_workspace_id', $1, true)`, [wsId]);

      const attRes = await client.query<{ storage_key: string }>(
        `SELECT storage_key FROM attachments WHERE workspace_id = $1`,
        [wsId],
      );
      for (const row of attRes.rows) {
        storageKeysToDelete.push(row.storage_key);
      }

      await client.query(`DELETE FROM audit_logs WHERE workspace_id = $1`, [wsId]);
      const delWs = await client.query(`DELETE FROM workspaces WHERE id = $1`, [wsId]);
      deletedWorkspaces += delWs.rowCount ?? 0;
    }

    await client.query(`SELECT set_config('app.current_workspace_id', '', true)`);

    if (demoUserIds.length > 0) {
      const delSess = await client.query(`DELETE FROM sessions WHERE user_id = ANY($1::uuid[])`, [
        demoUserIds,
      ]);
      deletedSessions = delSess.rowCount ?? 0;

      await client.query(
        `DELETE FROM audit_logs WHERE workspace_id IS NULL AND actor_id = ANY($1::uuid[])`,
        [demoUserIds],
      );

      const delUsers = await client.query(
        `DELETE FROM users WHERE id = ANY($1::uuid[]) AND email LIKE $2`,
        [demoUserIds, `%${LOGIN_DEMO_EMAIL_DOMAIN}`],
      );
      deletedUsers = delUsers.rowCount ?? 0;
    }

    await client.query("COMMIT");

    for (const storageKey of storageKeysToDelete) {
      await fsp.unlink(path.join(storageDir, storageKey)).catch(() => undefined);
      await fsp.unlink(path.join(storageDir, `${storageKey}.meta.json`)).catch(() => undefined);
    }

    return {
      deletedWorkspaces,
      deletedUsers,
      deletedSessions,
    };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    await client.end();
  }
}

export async function runLoginDemoSeed(options: LoginDemoSeedOptions = {}): Promise<void> {
  assertNotProduction();
  const connectionString = resolveMigrationConnectionString(options.targetUrl);
  const storageDir = path.resolve(options.storageDir ?? getDefaultStorageDir());

  const client = new pg.Client({ connectionString });
  await client.connect();

  try {
    // Every seed run overwrites demo password_hash with a fresh random unusable Argon2id hash.
    const unusablePasswordHash = await hashPassword(crypto.randomBytes(32).toString("hex"));
    const now = Date.now();
    const twoDaysAgo = (hoursOffset: number) =>
      new Date(now - 48 * 3600_000 + hoursOffset * 3600_000);
    const yesterday = (hoursOffset: number) =>
      new Date(now - 24 * 3600_000 + hoursOffset * 3600_000);
    const today = (minutesAgo: number) => new Date(now - minutesAgo * 60_000);

    await client.query("BEGIN");

    // 1. Upsert the 5 demo users (@empulz-demo.invalid)
    const userIdsByEmail = new Map<string, string>();
    for (const demoUser of DEMO_USERS) {
      const res = await client.query<{ id: string }>(
        `INSERT INTO users (id, email, display_name, password_hash, email_verified_at)
         VALUES ($1, $2, $3, $4, now())
         ON CONFLICT (email) DO UPDATE SET
           display_name = EXCLUDED.display_name,
           password_hash = EXCLUDED.password_hash,
           email_verified_at = COALESCE(users.email_verified_at, now()),
           deleted_at = NULL
         RETURNING id`,
        [demoUser.id, demoUser.email, demoUser.displayName, unusablePasswordHash],
      );
      userIdsByEmail.set(demoUser.email, res.rows[0]!.id);
    }

    const alexId = userIdsByEmail.get(LOGIN_DEMO_PERSONAS[0]!.email)!;
    const elenaId = userIdsByEmail.get(LOGIN_DEMO_PERSONAS[1]!.email)!;
    const marcusId = userIdsByEmail.get(LOGIN_DEMO_PERSONAS[2]!.email)!;
    const priyaId = userIdsByEmail.get(LOGIN_DEMO_PERSONAS[3]!.email)!;
    const devonId = userIdsByEmail.get(DEVON_EMAIL)!;
    const allFourPersonaIds = [alexId, elenaId, marcusId, priyaId];
    const allFiveUserIds = [...allFourPersonaIds, devonId];

    // Helper for workspace/member/role setup inside RLS tenant context
    const upsertWorkspaceWithRoles = async (
      ws: (typeof LOGIN_DEMO_WORKSPACES)[number],
      memberSubset: readonly (typeof DEMO_USERS)[number][],
      moderatorRoleId: string,
    ): Promise<string> => {
      const wsRes = await client.query<{ id: string }>(
        `INSERT INTO workspaces (id, slug, name)
         VALUES ($1, $2, $3)
         ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name
         RETURNING id`,
        [ws.id, ws.slug, ws.name],
      );
      const workspaceId = wsRes.rows[0]!.id;
      await client.query(`SELECT set_config('app.current_workspace_id', $1, true)`, [workspaceId]);

      for (const m of memberSubset) {
        const uid = userIdsByEmail.get(m.email)!;
        const statusExpires = m.statusSource === "calendar" ? new Date(now + 45 * 60_000) : null;
        await client.query(
          `INSERT INTO workspace_members (
             workspace_id, user_id, role, custom_status_text, custom_status_emoji, custom_status_source, custom_status_expires_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (workspace_id, user_id) DO UPDATE SET
             role = EXCLUDED.role,
             custom_status_text = EXCLUDED.custom_status_text,
             custom_status_emoji = EXCLUDED.custom_status_emoji,
             custom_status_source = EXCLUDED.custom_status_source,
             custom_status_expires_at = EXCLUDED.custom_status_expires_at`,
          [
            workspaceId,
            uid,
            m.baseRole,
            m.statusText,
            m.statusEmoji,
            m.statusSource,
            statusExpires,
          ],
        );
      }

      // Custom role "Moderator" (amber #f59e0b) assigned to Marcus Vance
      const roleRes = await client.query<{ id: string }>(
        `INSERT INTO roles (id, workspace_id, name, color, is_mentionable)
         VALUES ($1, $2, 'Moderator', '#f59e0b', true)
         ON CONFLICT (workspace_id, name) DO UPDATE SET
           color = EXCLUDED.color,
           is_mentionable = EXCLUDED.is_mentionable
         RETURNING id`,
        [moderatorRoleId, workspaceId],
      );
      const actualRoleId = roleRes.rows[0]!.id;

      await client.query(
        `INSERT INTO member_roles (workspace_id, user_id, role_id)
         VALUES ($1, $2, $3)
         ON CONFLICT (workspace_id, user_id, role_id) DO NOTHING`,
        [workspaceId, marcusId, actualRoleId],
      );

      return workspaceId;
    };

    const ensureMembers = async (
      workspaceId: string,
      channelId: string,
      userIds: string[],
    ): Promise<void> => {
      for (const uid of userIds) {
        await client.query(
          `INSERT INTO channel_members (channel_id, workspace_id, user_id)
           VALUES ($1, $2, $3)
           ON CONFLICT (channel_id, user_id) DO NOTHING`,
          [channelId, workspaceId, uid],
        );
      }
    };

    interface SeedMsgInput {
      id: string;
      workspaceId: string;
      channelId: string;
      authorId: string;
      clientMsgId: string;
      kind: "user" | "system";
      body: string;
      parentId?: string | null;
      replyCount?: number;
      lastReplyAt?: Date | null;
      pinnedAt?: Date | null;
      pinnedBy?: string | null;
      createdAt: Date;
    }

    const upsertMessage = async (m: SeedMsgInput): Promise<string> => {
      const existing = await client.query<{ id: string }>(`SELECT id FROM messages WHERE id = $1`, [
        m.id,
      ]);
      if (existing.rows[0]) {
        await client.query(
          `UPDATE messages
           SET body = $2,
               reply_count = $3,
               last_reply_at = $4,
               pinned_at = $5,
               pinned_by = $6,
               created_at = $7
           WHERE id = $1`,
          [
            m.id,
            m.body,
            m.replyCount ?? 0,
            m.lastReplyAt ?? null,
            m.pinnedAt ?? null,
            m.pinnedBy ?? null,
            m.createdAt,
          ],
        );
        return m.id;
      }

      const seq = await allocateChannelSeq(client, m.channelId);
      const res = await client.query<{ id: string }>(
        `INSERT INTO messages (
           id, workspace_id, channel_id, seq, author_id, client_msg_id, kind, body,
           parent_id, reply_count, last_reply_at, pinned_at, pinned_by, created_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
         RETURNING id`,
        [
          m.id,
          m.workspaceId,
          m.channelId,
          seq,
          m.authorId,
          m.clientMsgId,
          m.kind,
          m.body,
          m.parentId ?? null,
          m.replyCount ?? 0,
          m.lastReplyAt ?? null,
          m.pinnedAt ?? null,
          m.pinnedBy ?? null,
          m.createdAt,
        ],
      );
      await appendChannelEvent(client, {
        workspaceId: m.workspaceId,
        channelId: m.channelId,
        seq,
        type: "message.created",
        messageId: res.rows[0]!.id,
        actorUserId: m.authorId,
        payload: { messageId: res.rows[0]!.id, kind: m.kind },
      });
      return res.rows[0]!.id;
    };

    const upsertChannel = async (params: {
      id: string;
      workspaceId: string;
      categoryId?: string | null;
      type: "public" | "private" | "dm";
      name: string | null;
      topic: string | null;
      isDefault?: boolean;
      isGroupDm?: boolean;
      slowModeSeconds?: number;
      position?: number;
      createdBy: string;
      dmHash?: string | null;
      archivedAt?: Date | null;
      archivedBy?: string | null;
    }): Promise<string> => {
      const res = await client.query<{ id: string }>(
        `INSERT INTO channels (
           id, workspace_id, category_id, type, name, topic,
           is_default, is_group_dm, slow_mode_seconds, position, created_by, dm_hash, archived_at, archived_by
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
         ON CONFLICT (id) DO UPDATE SET
           category_id = EXCLUDED.category_id,
           name = EXCLUDED.name,
           topic = EXCLUDED.topic,
           is_default = EXCLUDED.is_default,
           slow_mode_seconds = EXCLUDED.slow_mode_seconds,
           position = EXCLUDED.position,
           archived_at = EXCLUDED.archived_at,
           archived_by = EXCLUDED.archived_by
         RETURNING id`,
        [
          params.id,
          params.workspaceId,
          params.categoryId ?? null,
          params.type,
          params.name,
          params.topic,
          params.isDefault ?? false,
          params.isGroupDm ?? false,
          params.slowModeSeconds ?? 0,
          params.position ?? 0,
          params.createdBy,
          params.dmHash ?? null,
          params.archivedAt ?? null,
          params.archivedBy ?? null,
        ],
      );
      return res.rows[0]!.id;
    };

    // =========================================================================
    // WORKSPACE 1: EMPULZ CORE (Rich)
    // =========================================================================
    const empulzWsId = await upsertWorkspaceWithRoles(
      LOGIN_DEMO_WORKSPACES[0]!,
      DEMO_USERS,
      makeUuid(1, 9001),
    );

    const catEngRes = await client.query<{ id: string }>(
      `INSERT INTO channel_categories (id, workspace_id, name, position)
       VALUES ($1, $2, 'Engineering', 0)
       ON CONFLICT (workspace_id, name) DO UPDATE SET position = EXCLUDED.position
       RETURNING id`,
      [makeUuid(1, 5001), empulzWsId],
    );
    const catEngId = catEngRes.rows[0]!.id;

    const catOpsRes = await client.query<{ id: string }>(
      `INSERT INTO channel_categories (id, workspace_id, name, position)
       VALUES ($1, $2, 'Operations & Governance', 1)
       ON CONFLICT (workspace_id, name) DO UPDATE SET position = EXCLUDED.position
       RETURNING id`,
      [makeUuid(1, 5002), empulzWsId],
    );
    const catOpsId = catOpsRes.rows[0]!.id;

    // Channels in Empulz Core
    const engineeringId = await upsertChannel({
      id: makeUuid(1, 101),
      workspaceId: empulzWsId,
      categoryId: catEngId,
      type: "public",
      name: "engineering",
      topic: "Core platform architecture, RLS isolation, and realtime sync",
      isDefault: true,
      position: 0,
      createdBy: alexId,
    });
    const generalId = await upsertChannel({
      id: makeUuid(1, 102),
      workspaceId: empulzWsId,
      categoryId: catEngId,
      type: "public",
      name: "general",
      topic: "Company-wide announcements and release milestones",
      position: 1,
      createdBy: alexId,
    });
    const rustGatewayId = await upsertChannel({
      id: makeUuid(1, 103),
      workspaceId: empulzWsId,
      categoryId: catEngId,
      type: "public",
      name: "rust-gateway",
      topic: "WebSocket frame fanout, backpressure tuning, and outbox replay",
      slowModeSeconds: 15,
      position: 2,
      createdBy: marcusId,
    });
    const designTokensId = await upsertChannel({
      id: makeUuid(1, 104),
      workspaceId: empulzWsId,
      categoryId: catEngId,
      type: "public",
      name: "design-tokens",
      topic: "Tailwind CSS variables, contrast matrix, and keyboard focus rings",
      position: 3,
      createdBy: elenaId,
    });
    const incidentId = await upsertChannel({
      id: makeUuid(1, 105),
      workspaceId: empulzWsId,
      categoryId: catOpsId,
      type: "public",
      name: "incident-response",
      topic: "SEV triage, canary alerts, and post-mortem action items",
      position: 0,
      createdBy: marcusId,
    });
    const leadershipId = await upsertChannel({
      id: makeUuid(1, 106),
      workspaceId: empulzWsId,
      categoryId: catOpsId,
      type: "private",
      name: "leadership",
      topic: "Private RFC sign-offs and organization planning",
      position: 1,
      createdBy: alexId,
    });
    const secOpsId = await upsertChannel({
      id: makeUuid(1, 107),
      workspaceId: empulzWsId,
      categoryId: catOpsId,
      type: "private",
      name: "sec-ops-audit",
      topic: "Tamper-evident audit reviews and access governance",
      position: 2,
      createdBy: elenaId,
    });
    const archivedLegacyId = await upsertChannel({
      id: makeUuid(1, 108),
      workspaceId: empulzWsId,
      categoryId: catOpsId,
      type: "public",
      name: "legacy-v1-migration",
      topic: "Completed schema cutover from polling to keyset cursor pagination",
      position: 3,
      createdBy: alexId,
      archivedAt: yesterday(4),
      archivedBy: alexId,
    });

    // DMs + Group DM in Empulz Core
    const dmAlexElenaId = await upsertChannel({
      id: makeUuid(1, 120),
      workspaceId: empulzWsId,
      type: "dm",
      name: null,
      topic: null,
      createdBy: alexId,
      dmHash: makeDmHash(alexId, elenaId),
    });
    const dmAlexPriyaId = await upsertChannel({
      id: makeUuid(1, 121),
      workspaceId: empulzWsId,
      type: "dm",
      name: null,
      topic: null,
      createdBy: priyaId,
      dmHash: makeDmHash(alexId, priyaId),
    });
    const dmElenaMarcusId = await upsertChannel({
      id: makeUuid(1, 122),
      workspaceId: empulzWsId,
      type: "dm",
      name: null,
      topic: null,
      createdBy: elenaId,
      dmHash: makeDmHash(elenaId, marcusId),
    });
    const groupDmId = await upsertChannel({
      id: makeUuid(1, 123),
      workspaceId: empulzWsId,
      type: "dm",
      name: "Release Triage",
      topic: null,
      isGroupDm: true,
      createdBy: alexId,
      dmHash: null,
    });

    // Memberships
    await ensureMembers(empulzWsId, engineeringId, allFiveUserIds);
    await ensureMembers(empulzWsId, generalId, allFiveUserIds);
    await ensureMembers(empulzWsId, incidentId, allFiveUserIds);
    await ensureMembers(empulzWsId, rustGatewayId, allFourPersonaIds);
    // Priya & Marcus have NOT joined #design-tokens
    await ensureMembers(empulzWsId, designTokensId, [alexId, elenaId]);
    // Private channels: owner + admin ONLY
    await ensureMembers(empulzWsId, leadershipId, [alexId, elenaId]);
    await ensureMembers(empulzWsId, secOpsId, [alexId, elenaId]);
    await ensureMembers(empulzWsId, archivedLegacyId, allFourPersonaIds);
    await ensureMembers(empulzWsId, dmAlexElenaId, [alexId, elenaId]);
    await ensureMembers(empulzWsId, dmAlexPriyaId, [alexId, priyaId]);
    await ensureMembers(empulzWsId, dmElenaMarcusId, [elenaId, marcusId]);
    await ensureMembers(empulzWsId, groupDmId, allFourPersonaIds);

    // Messages in #engineering (strictly chronological UUIDs & timestamps)
    const engJoinSysId = await upsertMessage({
      id: makeUuid(1, 1001),
      workspaceId: empulzWsId,
      channelId: engineeringId,
      authorId: alexId,
      clientMsgId: makeUuid(1, 2001),
      kind: "system",
      body: "joined the channel",
      createdAt: twoDaysAgo(2),
    });
    const engBenchId = await upsertMessage({
      id: makeUuid(1, 1002),
      workspaceId: empulzWsId,
      channelId: engineeringId,
      authorId: elenaId,
      clientMsgId: makeUuid(1, 2002),
      kind: "user",
      body: "Completed the keyset cursor pagination benchmark:\n```sql\nCREATE INDEX CONCURRENTLY idx_messages_channel_cursor\n  ON messages (workspace_id, channel_id, created_at DESC, id DESC)\n  WHERE deleted_at IS NULL;\n```",
      pinnedAt: yesterday(5),
      pinnedBy: alexId,
      createdAt: yesterday(5),
    });
    await upsertMessage({
      id: makeUuid(1, 1003),
      workspaceId: empulzWsId,
      channelId: engineeringId,
      authorId: alexId,
      clientMsgId: makeUuid(1, 2003),
      kind: "system",
      body: "pinned a message to this channel",
      createdAt: yesterday(4),
    });
    const engMarcusId = await upsertMessage({
      id: makeUuid(1, 1004),
      workspaceId: empulzWsId,
      channelId: engineeringId,
      authorId: marcusId,
      clientMsgId: makeUuid(1, 2004),
      kind: "user",
      body: "Moderator check-in: @Alex Mercer and @Priya Nair please verify slow-mode headers and RLS isolation before tagging the canary.",
      createdAt: yesterday(2),
    });
    const engDiagramId = await upsertMessage({
      id: makeUuid(1, 1005),
      workspaceId: empulzWsId,
      channelId: engineeringId,
      authorId: alexId,
      clientMsgId: makeUuid(1, 2005),
      kind: "user",
      body: "Uploaded the Client Outbox -> API + WS Gateway -> Postgres RLS + Valkey topology diagram below:",
      pinnedAt: today(88),
      pinnedBy: elenaId,
      replyCount: 2,
      lastReplyAt: today(70),
      createdAt: today(90),
    });
    await upsertMessage({
      id: makeUuid(1, 1006),
      workspaceId: empulzWsId,
      channelId: engineeringId,
      authorId: elenaId,
      clientMsgId: makeUuid(1, 2006),
      kind: "user",
      body: "Confirmed: outbox retry reconciliation holds sequence order across reconnects.",
      parentId: engDiagramId,
      createdAt: today(80),
    });
    await upsertMessage({
      id: makeUuid(1, 1007),
      workspaceId: empulzWsId,
      channelId: engineeringId,
      authorId: marcusId,
      clientMsgId: makeUuid(1, 2007),
      kind: "user",
      body: "Verified rate-limiter fail-closed path on Valkey key prefixes.",
      parentId: engDiagramId,
      createdAt: today(70),
    });
    const engUnfurlMsgId = await upsertMessage({
      id: makeUuid(1, 1008),
      workspaceId: empulzWsId,
      channelId: engineeringId,
      authorId: priyaId,
      clientMsgId: makeUuid(1, 2008),
      kind: "user",
      body: "Merged the deterministic outbox sequence PR: https://github.com/empulz-hq/realtime-gateway/pull/1428 — great work @Elena Rostova!",
      createdAt: today(40),
    });

    // Real PNG architecture diagram stored via LocalStorageService & attachments table
    const diagramBytes = generateArchitectureDiagramPng();
    const diagramMeta = presignAttachmentSchema.parse({
      fileName: "ws-gateway.png",
      fileSize: diagramBytes.byteLength,
      mimeType: "image/png",
    });
    const diagramStorageKey = createSafeStorageKey(
      empulzWsId,
      "00000000-0000-4000-8000-000000000201",
      diagramMeta.fileName,
    );
    const localStorage = createLocalStorageService({
      storageDir,
      valkey: {
        set: async () => "OK",
        getdel: async () => null,
        eval: async () => null,
      },
    });
    await localStorage.writeObject!({
      storageKey: diagramStorageKey,
      body: diagramBytes,
      mimeType: diagramMeta.mimeType,
      fileName: diagramMeta.fileName,
    });
    await client.query(
      `INSERT INTO attachments (
         id, workspace_id, message_id, uploader_id, file_name, file_size, mime_type, storage_key, status, created_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'ready', $9)
       ON CONFLICT (storage_key) DO UPDATE SET
         message_id = EXCLUDED.message_id,
         file_name = EXCLUDED.file_name,
         file_size = EXCLUDED.file_size,
         mime_type = EXCLUDED.mime_type,
         status = 'ready'`,
      [
        makeUuid(1, 6001),
        empulzWsId,
        engDiagramId,
        alexId,
        diagramMeta.fileName,
        diagramMeta.fileSize,
        diagramMeta.mimeType,
        diagramStorageKey,
        today(90),
      ],
    );
    await client.query(`UPDATE workspaces SET storage_used_bytes = $1 WHERE id = $2`, [
      diagramMeta.fileSize,
      empulzWsId,
    ]);

    // Pre-filled link_unfurls row on GitHub PR message
    await client.query(
      `INSERT INTO link_unfurls (
         id, message_id, channel_id, workspace_id, url, kind, title, subtitle, state, metadata
       ) VALUES (
         $1, $2, $3, $4,
         'https://github.com/empulz-hq/realtime-gateway/pull/1428',
         'github_pr',
         'feat(outbox): deterministic client-side sequence numbers & AST validation',
         'empulz-hq/realtime-gateway #1428',
         'merged',
         $5::jsonb
       )
       ON CONFLICT (message_id, url) DO UPDATE SET
         title = EXCLUDED.title,
         subtitle = EXCLUDED.subtitle,
         state = EXCLUDED.state,
         metadata = EXCLUDED.metadata`,
      [
        makeUuid(1, 7001),
        engUnfurlMsgId,
        engineeringId,
        empulzWsId,
        JSON.stringify({
          owner: "empulz-hq",
          repo: "realtime-gateway",
          number: 1428,
          author: "alex-mercer",
          summary:
            "Implements deterministic outbox reconciliation with UUIDv7 idempotency keys and strict AST validation.",
        }),
      ],
    );

    // Messages in #general
    await upsertMessage({
      id: makeUuid(1, 1020),
      workspaceId: empulzWsId,
      channelId: generalId,
      authorId: alexId,
      clientMsgId: makeUuid(1, 2020),
      kind: "user",
      body: "Welcome to **Empulz Core**! All team channels, RLS boundaries, and file storage run against real Postgres & Valkey services.",
      pinnedAt: twoDaysAgo(4),
      pinnedBy: alexId,
      createdAt: twoDaysAgo(4),
    });
    const genPinSysId = await upsertMessage({
      id: makeUuid(1, 1021),
      workspaceId: empulzWsId,
      channelId: generalId,
      authorId: alexId,
      clientMsgId: makeUuid(1, 2021),
      kind: "system",
      body: "pinned a message to this channel",
      createdAt: twoDaysAgo(3),
    });
    const genLatestId = await upsertMessage({
      id: makeUuid(1, 1022),
      workspaceId: empulzWsId,
      channelId: generalId,
      authorId: priyaId,
      clientMsgId: makeUuid(1, 2022),
      kind: "user",
      body: "Morning everyone! UI integration tests and storage security checks are green.",
      createdAt: today(55),
    });

    // Messages in #incident-response (unread + mention badge for non-authors!)
    const incOlderId = await upsertMessage({
      id: makeUuid(1, 1030),
      workspaceId: empulzWsId,
      channelId: incidentId,
      authorId: elenaId,
      clientMsgId: makeUuid(1, 2030),
      kind: "user",
      body: "Baseline telemetry healthy across eu-central-1 shards.",
      createdAt: yesterday(1),
    });
    const incUnreadAlertId = await upsertMessage({
      id: makeUuid(1, 1031),
      workspaceId: empulzWsId,
      channelId: incidentId,
      authorId: alexId,
      clientMsgId: makeUuid(1, 2031),
      kind: "user",
      body: "Attention @channel — @Elena Rostova @Marcus Vance @Priya Nair please review the canary alert checklist in thread before 16:00 UTC.",
      replyCount: 1,
      lastReplyAt: today(10),
      createdAt: today(15),
    });
    await upsertMessage({
      id: makeUuid(1, 1032),
      workspaceId: empulzWsId,
      channelId: incidentId,
      authorId: marcusId,
      clientMsgId: makeUuid(1, 2032),
      kind: "user",
      body: "On it — checking ingress queue depth now.",
      parentId: incUnreadAlertId,
      createdAt: today(10),
    });

    // Messages in #rust-gateway, #design-tokens, #leadership, #sec-ops-audit, #legacy-v1-migration
    const rustLatestId = await upsertMessage({
      id: makeUuid(1, 1040),
      workspaceId: empulzWsId,
      channelId: rustGatewayId,
      authorId: marcusId,
      clientMsgId: makeUuid(1, 2040),
      kind: "user",
      body: "@Elena Rostova frame watermark tuned to 8,192 buffers under synthetic burst tests.",
      createdAt: today(35),
    });
    const tokensLatestId = await upsertMessage({
      id: makeUuid(1, 1050),
      workspaceId: empulzWsId,
      channelId: designTokensId,
      authorId: elenaId,
      clientMsgId: makeUuid(1, 2050),
      kind: "user",
      body: "Obsidian dark and Crisp daylight CSS variables aligned across 4-zone shells.",
      createdAt: yesterday(1),
    });
    const leadershipLatestId = await upsertMessage({
      id: makeUuid(1, 1060),
      workspaceId: empulzWsId,
      channelId: leadershipId,
      authorId: alexId,
      clientMsgId: makeUuid(1, 2060),
      kind: "user",
      body: "Private leadership sync: confirm Q4 tenant isolation audit milestones with @Elena Rostova.",
      createdAt: today(25),
    });
    const secOpsLatestId = await upsertMessage({
      id: makeUuid(1, 1070),
      workspaceId: empulzWsId,
      channelId: secOpsId,
      authorId: elenaId,
      clientMsgId: makeUuid(1, 2070),
      kind: "user",
      body: "Audit log verification passed: FORCE ROW LEVEL SECURITY active on all tenant tables.",
      createdAt: yesterday(2),
    });
    await upsertMessage({
      id: makeUuid(1, 1080),
      workspaceId: empulzWsId,
      channelId: archivedLegacyId,
      authorId: alexId,
      clientMsgId: makeUuid(1, 2080),
      kind: "user",
      body: "Schema cutover from offset polling to keyset cursors completed cleanly.",
      createdAt: yesterday(5),
    });
    const archivedLatestId = await upsertMessage({
      id: makeUuid(1, 1081),
      workspaceId: empulzWsId,
      channelId: archivedLegacyId,
      authorId: alexId,
      clientMsgId: makeUuid(1, 2081),
      kind: "system",
      body: "archived the channel",
      createdAt: yesterday(4),
    });

    // DM & Group DM messages
    const dmAeLatestId = await upsertMessage({
      id: makeUuid(1, 1090),
      workspaceId: empulzWsId,
      channelId: dmAlexElenaId,
      authorId: elenaId,
      clientMsgId: makeUuid(1, 2090),
      kind: "user",
      body: "Hey Alex — ready to review the Postgres migration plan whenever you have a minute.",
      createdAt: today(20),
    });
    const dmApLatestId = await upsertMessage({
      id: makeUuid(1, 1091),
      workspaceId: empulzWsId,
      channelId: dmAlexPriyaId,
      authorId: priyaId,
      clientMsgId: makeUuid(1, 2091),
      kind: "user",
      body: "Sent over the PR link in #engineering!",
      createdAt: today(18),
    });
    const dmEmLatestId = await upsertMessage({
      id: makeUuid(1, 1092),
      workspaceId: empulzWsId,
      channelId: dmElenaMarcusId,
      authorId: marcusId,
      clientMsgId: makeUuid(1, 2092),
      kind: "user",
      body: "Slow mode threshold on #rust-gateway is holding steady at 15s.",
      createdAt: today(12),
    });
    const groupDmLatestId = await upsertMessage({
      id: makeUuid(1, 1093),
      workspaceId: empulzWsId,
      channelId: groupDmId,
      authorId: marcusId,
      clientMsgId: makeUuid(1, 2093),
      kind: "user",
      body: "Release triage checklist updated — ready for sign-off from Alex, Elena, and Priya.",
      createdAt: today(8),
    });

    // Mentions rows
    const mentionRows: Array<[string, string, string]> = [
      [engMarcusId, engineeringId, alexId],
      [engMarcusId, engineeringId, priyaId],
      [engUnfurlMsgId, engineeringId, elenaId],
      [incUnreadAlertId, incidentId, elenaId],
      [incUnreadAlertId, incidentId, marcusId],
      [incUnreadAlertId, incidentId, priyaId],
      [rustLatestId, rustGatewayId, elenaId],
      [leadershipLatestId, leadershipId, elenaId],
    ];
    for (const [msgId, chId, uid] of mentionRows) {
      await client.query(
        `INSERT INTO message_mentions (message_id, workspace_id, channel_id, user_id)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (message_id, user_id) DO NOTHING`,
        [msgId, empulzWsId, chId, uid],
      );
    }

    // Reactions across several users
    const reactionRows: Array<[string, string, string]> = [
      [engBenchId, alexId, "🚀"],
      [engBenchId, marcusId, "⚡"],
      [engBenchId, priyaId, "🔥"],
      [engDiagramId, elenaId, "🚀"],
      [engDiagramId, marcusId, "🛡️"],
      [engDiagramId, priyaId, "👀"],
      [engUnfurlMsgId, alexId, "✅"],
      [engUnfurlMsgId, elenaId, "✅"],
      [incUnreadAlertId, marcusId, "👀"],
      [genLatestId, alexId, "🎉"],
    ];
    for (const [msgId, uid, emoji] of reactionRows) {
      await client.query(
        `INSERT INTO message_reactions (message_id, workspace_id, user_id, emoji)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (message_id, user_id, emoji) DO NOTHING`,
        [msgId, empulzWsId, uid, emoji],
      );
    }

    // Sync Empulz Core channels.last_message_id & channel_members.last_read_message_id
    const empulzReadChannels: Array<[string, string, Date]> = [
      [engineeringId, engUnfurlMsgId, today(40)],
      [generalId, genLatestId, today(55)],
      [rustGatewayId, rustLatestId, today(35)],
      [designTokensId, tokensLatestId, yesterday(1)],
      [leadershipId, leadershipLatestId, today(25)],
      [secOpsId, secOpsLatestId, yesterday(2)],
      [archivedLegacyId, archivedLatestId, yesterday(4)],
      [dmAlexElenaId, dmAeLatestId, today(20)],
      [dmAlexPriyaId, dmApLatestId, today(18)],
      [dmElenaMarcusId, dmEmLatestId, today(12)],
      [groupDmId, groupDmLatestId, today(8)],
    ];
    for (const [chId, lastMsgId, lastAt] of empulzReadChannels) {
      await client.query(
        `UPDATE channels SET last_message_id = $1, last_message_at = $2 WHERE id = $3`,
        [lastMsgId, lastAt, chId],
      );
      await client.query(
        `UPDATE channel_members
         SET last_read_message_id = $1, unread_mention_count = 0
         WHERE channel_id = $2`,
        [lastMsgId, chId],
      );
    }

    // #incident-response: unread + mention badge (1) for non-authors (Elena, Marcus, Priya, Devon)
    await client.query(
      `UPDATE channels SET last_message_id = $1, last_message_at = $2 WHERE id = $3`,
      [incUnreadAlertId, today(15), incidentId],
    );
    await client.query(
      `UPDATE channel_members
       SET last_read_message_id = $1, unread_mention_count = 0
       WHERE channel_id = $2 AND user_id = $3`,
      [incUnreadAlertId, incidentId, alexId],
    );
    await client.query(
      `UPDATE channel_members
       SET last_read_message_id = $1, unread_mention_count = 1
       WHERE channel_id = $2 AND user_id <> $3`,
      [incOlderId, incidentId, alexId],
    );

    void engJoinSysId;
    void genPinSysId;

    // =========================================================================
    // WORKSPACE 2: KERNEL CLOUD (Small)
    // =========================================================================
    const kernelWsId = await upsertWorkspaceWithRoles(
      LOGIN_DEMO_WORKSPACES[1]!,
      DEMO_USERS.slice(0, 4),
      makeUuid(2, 9001),
    );
    const kcRuntimeId = await upsertChannel({
      id: makeUuid(2, 101),
      workspaceId: kernelWsId,
      type: "public",
      name: "kernel-runtime",
      topic: "eBPF packet scheduling and microVM snapshot restoration",
      isDefault: true,
      position: 0,
      createdBy: alexId,
    });
    const kcGeneralId = await upsertChannel({
      id: makeUuid(2, 102),
      workspaceId: kernelWsId,
      type: "public",
      name: "general",
      topic: "Kernel Cloud infrastructure announcements",
      position: 1,
      createdBy: elenaId,
    });
    await ensureMembers(kernelWsId, kcRuntimeId, allFourPersonaIds);
    await ensureMembers(kernelWsId, kcGeneralId, allFourPersonaIds);

    await upsertMessage({
      id: makeUuid(2, 1001),
      workspaceId: kernelWsId,
      channelId: kcRuntimeId,
      authorId: alexId,
      clientMsgId: makeUuid(2, 2001),
      kind: "user",
      body: "MicroVM snapshot restore tested across kc-prod-eu nodes.",
      createdAt: yesterday(3),
    });
    const kcRuntimeLatestId = await upsertMessage({
      id: makeUuid(2, 1002),
      workspaceId: kernelWsId,
      channelId: kcRuntimeId,
      authorId: marcusId,
      clientMsgId: makeUuid(2, 2002),
      kind: "user",
      body: "Moderator note: cgroupv2 isolation telemetry looks clean.",
      createdAt: today(30),
    });
    const kcGenLatestId = await upsertMessage({
      id: makeUuid(2, 1010),
      workspaceId: kernelWsId,
      channelId: kcGeneralId,
      authorId: elenaId,
      clientMsgId: makeUuid(2, 2010),
      kind: "user",
      body: "Weekly Kernel Cloud deployment window opens Thursday at 18:00 UTC.",
      createdAt: today(45),
    });
    for (const [chId, lastId, lastAt] of [
      [kcRuntimeId, kcRuntimeLatestId, today(30)],
      [kcGeneralId, kcGenLatestId, today(45)],
    ] as const) {
      await client.query(
        `UPDATE channels SET last_message_id = $1, last_message_at = $2 WHERE id = $3`,
        [lastId, lastAt, chId],
      );
      await client.query(
        `UPDATE channel_members
         SET last_read_message_id = $1, unread_mention_count = 0
         WHERE channel_id = $2`,
        [lastId, chId],
      );
    }

    // =========================================================================
    // WORKSPACE 3: CHRONOS SECURITY (Small)
    // =========================================================================
    const chronosWsId = await upsertWorkspaceWithRoles(
      LOGIN_DEMO_WORKSPACES[2]!,
      DEMO_USERS.slice(0, 4),
      makeUuid(3, 9001),
    );
    const csThreatId = await upsertChannel({
      id: makeUuid(3, 101),
      workspaceId: chronosWsId,
      type: "public",
      name: "threat-intel",
      topic: "mTLS certificate rotation and security advisories",
      isDefault: true,
      position: 0,
      createdBy: priyaId,
    });
    const csGeneralId = await upsertChannel({
      id: makeUuid(3, 102),
      workspaceId: chronosWsId,
      type: "public",
      name: "general",
      topic: "Chronos Security team announcements",
      position: 1,
      createdBy: alexId,
    });
    await ensureMembers(chronosWsId, csThreatId, allFourPersonaIds);
    await ensureMembers(chronosWsId, csGeneralId, allFourPersonaIds);

    await upsertMessage({
      id: makeUuid(3, 1001),
      workspaceId: chronosWsId,
      channelId: csThreatId,
      authorId: priyaId,
      clientMsgId: makeUuid(3, 2001),
      kind: "user",
      body: "Automated SPIFFE workload identity rotation completed across all regional ingress nodes.",
      createdAt: yesterday(2),
    });
    const csThreatLatestId = await upsertMessage({
      id: makeUuid(3, 1002),
      workspaceId: chronosWsId,
      channelId: csThreatId,
      authorId: elenaId,
      clientMsgId: makeUuid(3, 2002),
      kind: "user",
      body: "Confirmed zero handshake errors during rotation window.",
      createdAt: today(25),
    });
    const csGenLatestId = await upsertMessage({
      id: makeUuid(3, 1010),
      workspaceId: chronosWsId,
      channelId: csGeneralId,
      authorId: marcusId,
      clientMsgId: makeUuid(3, 2010),
      kind: "user",
      body: "Reminder: report suspicious webhook payloads in #threat-intel.",
      createdAt: today(50),
    });
    for (const [chId, lastId, lastAt] of [
      [csThreatId, csThreatLatestId, today(25)],
      [csGeneralId, csGenLatestId, today(50)],
    ] as const) {
      await client.query(
        `UPDATE channels SET last_message_id = $1, last_message_at = $2 WHERE id = $3`,
        [lastId, lastAt, chId],
      );
      await client.query(
        `UPDATE channel_members
         SET last_read_message_id = $1, unread_mention_count = 0
         WHERE channel_id = $2`,
        [lastId, chId],
      );
    }

    await client.query("COMMIT");
    // eslint-disable-next-line no-console
    console.log(
      "Login Demo seed applied successfully (Empulz Core, Kernel Cloud, Chronos Security).",
    );
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    await client.end();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runLoginDemoSeed().catch((err) => {
    // eslint-disable-next-line no-console
    console.error("Login Demo seed failed:", err);
    process.exit(1);
  });
}
