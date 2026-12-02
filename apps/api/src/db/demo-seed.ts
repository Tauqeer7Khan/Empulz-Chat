import crypto from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { hashPassword } from "../auth/argon2.js";
import { allocateChannelSeq, appendChannelEvent } from "../realtime/channel-events.js";
import { createSafeStorageKey, getDefaultStorageDir } from "../storage/storage-service.js";
import { assertLocalhost, loadEnvIfPresent } from "./seed.js";

export const DEMO_PASSWORD = "Password123!";
const DEMO_WORKSPACE_ID = "01936c00-0000-7000-8000-000000000001";

// Minimal valid 1x1 PNG image + valid PDF bytes for realistic demo attachment rendering/download
const DEMO_PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
  "base64",
);
const DEMO_PDF_BYTES = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n", "utf8");

function makeDmHash(userA: string, userB: string): string {
  return crypto.createHash("sha256").update([userA, userB].sort().join(":")).digest("hex");
}

function makeUuid(seq: number): string {
  return `01936c00-0001-7000-8000-${String(seq).padStart(12, "0")}`;
}

export async function runDemoSeed(targetUrl?: string): Promise<void> {
  loadEnvIfPresent();
  const connectionString = targetUrl ?? process.env.DATABASE_MIGRATION_URL;
  if (!connectionString) {
    throw new Error(
      "DATABASE_MIGRATION_URL environment variable is required for demo seed, but was not set.",
    );
  }

  assertLocalhost(connectionString);

  const client = new pg.Client({ connectionString });
  await client.connect();

  try {
    const passwordHash = await hashPassword(DEMO_PASSWORD);
    const now = Date.now();
    const yesterday = (hoursOffset: number) =>
      new Date(now - 24 * 3600_000 + hoursOffset * 3600_000);
    const today = (minutesAgo: number) => new Date(now - minutesAgo * 60_000);

    await client.query("BEGIN");

    // 1. Workspace: Acme Labs
    const wsRes = await client.query<{ id: string }>(
      `INSERT INTO workspaces (id, slug, name)
       VALUES ($1, 'acme-labs', 'Acme Labs')
       ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name
       RETURNING id`,
      [DEMO_WORKSPACE_ID],
    );
    const workspaceId = wsRes.rows[0]!.id;

    // 2. Demo Users (verified, password = Password123!)
    const upsertUser = async (defaultId: string, email: string, displayName: string) => {
      const res = await client.query<{ id: string }>(
        `INSERT INTO users (id, email, display_name, password_hash, email_verified_at)
         VALUES ($1, $2, $3, $4, now())
         ON CONFLICT (email) DO UPDATE SET
           display_name = EXCLUDED.display_name,
           password_hash = EXCLUDED.password_hash,
           email_verified_at = COALESCE(users.email_verified_at, now())
         RETURNING id`,
        [defaultId, email, displayName, passwordHash],
      );
      return res.rows[0]!.id;
    };

    const aliceId = await upsertUser(
      "01936c00-0000-7000-8000-00000000000a",
      "alice@acme.test",
      "Alice Chen",
    );
    const bobId = await upsertUser(
      "01936c00-0000-7000-8000-00000000000b",
      "bob@acme.test",
      "Bob Martinez",
    );
    const charlieId = await upsertUser(
      "01936c00-0000-7000-8000-00000000000c",
      "charlie@acme.test",
      "Charlie Kim",
    );

    // 3. Workspace Members + Statuses
    await client.query(
      `INSERT INTO workspace_members (
         workspace_id, user_id, role, custom_status_text, custom_status_emoji, custom_status_source, custom_status_expires_at
       ) VALUES
         ($1, $2, 'owner', 'Building the future 🚀', '🚀', 'manual', NULL),
         ($1, $3, 'admin', 'In a meeting', '📅', 'calendar', $5),
         ($1, $4, 'member', NULL, NULL, 'manual', NULL)
       ON CONFLICT (workspace_id, user_id) DO UPDATE SET
         role = EXCLUDED.role,
         custom_status_text = EXCLUDED.custom_status_text,
         custom_status_emoji = EXCLUDED.custom_status_emoji,
         custom_status_source = EXCLUDED.custom_status_source,
         custom_status_expires_at = EXCLUDED.custom_status_expires_at`,
      [workspaceId, aliceId, bobId, charlieId, new Date(now + 45 * 60_000)],
    );

    // 4. Channels (#general, #engineering, #random, #leadership, Alice<->Charlie DM)
    const ensureNamedChannel = async (
      defaultId: string,
      name: string,
      type: "public" | "private",
      topic: string,
      createdBy: string,
    ) => {
      const existing = await client.query<{ id: string }>(
        `SELECT id FROM channels WHERE workspace_id = $1 AND name = $2`,
        [workspaceId, name],
      );
      if (existing.rows[0]) {
        await client.query(`UPDATE channels SET topic = $1, archived_at = NULL WHERE id = $2`, [
          topic,
          existing.rows[0].id,
        ]);
        return existing.rows[0].id;
      }
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO channels (id, workspace_id, type, name, topic, created_by)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id`,
        [defaultId, workspaceId, type, name, topic, createdBy],
      );
      return inserted.rows[0]!.id;
    };

    const generalId = await ensureNamedChannel(
      "01936c00-0000-7000-8000-000000000101",
      "general",
      "public",
      "Company-wide announcements & discussion",
      aliceId,
    );
    const engineeringId = await ensureNamedChannel(
      "01936c00-0000-7000-8000-000000000102",
      "engineering",
      "public",
      "Architecture, PRs & deploy discussions",
      aliceId,
    );
    const randomId = await ensureNamedChannel(
      "01936c00-0000-7000-8000-000000000103",
      "random",
      "public",
      "Watercooler chatter & pet photos",
      bobId,
    );
    const leadershipId = await ensureNamedChannel(
      "01936c00-0000-7000-8000-000000000104",
      "leadership",
      "private",
      "Confidential planning & hiring sync",
      aliceId,
    );

    const dmHash = makeDmHash(aliceId, charlieId);
    const existingDm = await client.query<{ id: string }>(
      `SELECT id FROM channels WHERE workspace_id = $1 AND dm_hash = $2`,
      [workspaceId, dmHash],
    );
    const dmId =
      existingDm.rows[0]?.id ??
      (
        await client.query<{ id: string }>(
          `INSERT INTO channels (id, workspace_id, type, name, dm_hash, created_by)
           VALUES ($1, $2, 'dm', NULL, $3, $4)
           RETURNING id`,
          ["01936c00-0000-7000-8000-000000000105", workspaceId, dmHash, aliceId],
        )
      ).rows[0]!.id;

    // Channel memberships
    const ensureMembers = async (channelId: string, userIds: string[]) => {
      for (const uid of userIds) {
        await client.query(
          `INSERT INTO channel_members (channel_id, workspace_id, user_id)
           VALUES ($1, $2, $3)
           ON CONFLICT (channel_id, user_id) DO NOTHING`,
          [channelId, workspaceId, uid],
        );
      }
    };

    await ensureMembers(generalId, [aliceId, bobId, charlieId]);
    await ensureMembers(engineeringId, [aliceId, bobId, charlieId]);
    await ensureMembers(randomId, [aliceId, bobId, charlieId]);
    await ensureMembers(leadershipId, [aliceId, bobId]);
    await ensureMembers(dmId, [aliceId, charlieId]);

    // 5. Messages & Activity (idempotent by channel + author + client_msg_id)
    interface SeedMsg {
      id: string;
      channelId: string;
      authorId: string;
      clientMsgId: string;
      kind: "user" | "system";
      body: string;
      createdAt: Date;
      editedAt?: Date | null;
      deletedAt?: Date | null;
    }

    const seedMsg = async (m: SeedMsg): Promise<string> => {
      const existing = await client.query<{ id: string }>(
        `SELECT id FROM messages WHERE channel_id = $1 AND author_id = $2 AND client_msg_id = $3`,
        [m.channelId, m.authorId, m.clientMsgId],
      );
      if (existing.rows[0]) {
        return existing.rows[0].id;
      }
      const seq = await allocateChannelSeq(client, m.channelId);
      const res = await client.query<{ id: string }>(
        `INSERT INTO messages (
           id, workspace_id, channel_id, seq, author_id, client_msg_id, kind, body, edited_at, deleted_at, created_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         RETURNING id`,
        [
          m.id,
          workspaceId,
          m.channelId,
          seq,
          m.authorId,
          m.clientMsgId,
          m.kind,
          m.body,
          m.editedAt ?? null,
          m.deletedAt ?? null,
          m.createdAt,
        ],
      );
      await appendChannelEvent(client, {
        workspaceId,
        channelId: m.channelId,
        seq,
        type: "message.created",
        messageId: res.rows[0]!.id,
        actorUserId: m.authorId,
        payload: { messageId: res.rows[0]!.id, kind: m.kind },
      });
      return res.rows[0]!.id;
    };

    // #general messages
    await seedMsg({
      id: makeUuid(1),
      channelId: generalId,
      authorId: aliceId,
      clientMsgId: "11111111-1111-4111-8111-000000000001",
      kind: "system",
      body: "joined the channel",
      createdAt: yesterday(1),
    });
    const genWelcomeId = await seedMsg({
      id: makeUuid(2),
      channelId: generalId,
      authorId: aliceId,
      clientMsgId: "11111111-1111-4111-8111-000000000002",
      kind: "user",
      body: "Welcome to **Acme Labs** on *Empulz Chat*! Highlights for today's demo:\n- Multi-tenant PostgreSQL RLS + UUIDv7\n- Persist-first WebSocket fan-out\n- GitHub & Google Calendar integrations",
      createdAt: yesterday(2),
    });
    await seedMsg({
      id: makeUuid(3),
      channelId: generalId,
      authorId: bobId,
      clientMsgId: "11111111-1111-4111-8111-000000000003",
      kind: "user",
      body: "Morning team! All services are green on staging.",
      createdAt: today(45),
      editedAt: today(40),
    });
    const genAttachId = await seedMsg({
      id: makeUuid(4),
      channelId: generalId,
      authorId: aliceId,
      clientMsgId: "11111111-1111-4111-8111-000000000004",
      kind: "user",
      body: "Sharing the updated architecture diagram and demo specs below:",
      createdAt: today(12),
    });

    const storageDir = getDefaultStorageDir();
    await fsp.mkdir(storageDir, { recursive: true });
    const demoAttachments = [
      {
        id: "01936c00-0002-7000-8000-000000000001",
        storageKey: createSafeStorageKey(
          workspaceId,
          "00000000-0000-4000-8000-000000000101",
          "architecture-diagram.png",
        ),
        fileName: "architecture-diagram.png",
        mimeType: "image/png",
        bytes: DEMO_PNG_BYTES,
      },
      {
        id: "01936c00-0002-7000-8000-000000000002",
        storageKey: createSafeStorageKey(
          workspaceId,
          "00000000-0000-4000-8000-000000000102",
          "acme-specs.pdf",
        ),
        fileName: "acme-specs.pdf",
        mimeType: "application/pdf",
        bytes: DEMO_PDF_BYTES,
      },
    ];

    for (const att of demoAttachments) {
      await fsp.writeFile(path.join(storageDir, att.storageKey), att.bytes);
      await fsp.writeFile(
        path.join(storageDir, `${att.storageKey}.meta.json`),
        JSON.stringify({
          mimeType: att.mimeType,
          fileName: att.fileName,
          size: att.bytes.byteLength,
        }),
        "utf8",
      );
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
          att.id,
          workspaceId,
          genAttachId,
          aliceId,
          att.fileName,
          att.bytes.byteLength,
          att.mimeType,
          att.storageKey,
          today(12),
        ],
      );
    }

    // #engineering messages
    await seedMsg({
      id: makeUuid(10),
      channelId: engineeringId,
      authorId: aliceId,
      clientMsgId: "11111111-1111-4111-8111-000000000010",
      kind: "system",
      body: "joined the channel",
      createdAt: yesterday(3),
    });
    await seedMsg({
      id: makeUuid(11),
      channelId: engineeringId,
      authorId: bobId,
      clientMsgId: "11111111-1111-4111-8111-000000000011",
      kind: "system",
      body: "joined the channel",
      createdAt: yesterday(3),
    });
    const engCodeId = await seedMsg({
      id: makeUuid(12),
      channelId: engineeringId,
      authorId: aliceId,
      clientMsgId: "11111111-1111-4111-8111-000000000012",
      kind: "user",
      body: "Here is the SSRF host allowlist guard for our fetcher:\n```ts\nconst host = new URL(rawUrl).hostname.toLowerCase();\nif (host !== 'api.github.com') throw new NonAllowlistedHostError(host);\n```",
      createdAt: yesterday(4),
    });
    const engDeletedId = await seedMsg({
      id: makeUuid(13),
      channelId: engineeringId,
      authorId: charlieId,
      clientMsgId: "11111111-1111-4111-8111-000000000013",
      kind: "user",
      body: "",
      createdAt: today(55),
      deletedAt: today(50),
    });
    const engMentionId = await seedMsg({
      id: makeUuid(14),
      channelId: engineeringId,
      authorId: bobId,
      clientMsgId: "11111111-1111-4111-8111-000000000014",
      kind: "user",
      body: "@Charlie Kim can you review the concurrent rendering fix in https://github.com/facebook/react/issues/1000 before release?",
      createdAt: today(20),
    });
    const engFeedMsgId = await seedMsg({
      id: makeUuid(15),
      channelId: engineeringId,
      authorId: aliceId,
      clientMsgId: "11111111-1111-4111-8111-000000000015",
      kind: "user",
      body: "GitHub activity for **facebook/react** (1 recent item):\n- [PR #28000] Improve scheduler priority lane yielding (merged) — @acdlite\nhttps://github.com/facebook/react/pull/28000",
      createdAt: today(15),
    });

    // #leadership & DM messages
    const leadMsgId = await seedMsg({
      id: makeUuid(20),
      channelId: leadershipId,
      authorId: aliceId,
      clientMsgId: "11111111-1111-4111-8111-000000000020",
      kind: "user",
      body: "Private leadership check-in: Q4 enterprise launch targets look solid.",
      createdAt: today(30),
    });
    const dmMsgId = await seedMsg({
      id: makeUuid(21),
      channelId: dmId,
      authorId: charlieId,
      clientMsgId: "11111111-1111-4111-8111-000000000021",
      kind: "user",
      body: "Hey Alice, ready to run through the live demo whenever you are!",
      createdAt: today(10),
    });

    // Mention on @Charlie Kim
    await client.query(
      `INSERT INTO message_mentions (message_id, workspace_id, channel_id, user_id)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (message_id, user_id) DO NOTHING`,
      [engMentionId, workspaceId, engineeringId, charlieId],
    );

    // Reactions
    const reactions: Array<[string, string, string]> = [
      [genWelcomeId, aliceId, "🚀"],
      [genWelcomeId, bobId, "🚀"],
      [genWelcomeId, charlieId, "👍"],
      [engCodeId, bobId, "👀"],
      [engCodeId, charlieId, "❤️"],
      [engMentionId, aliceId, "👍"],
    ];
    for (const [msgId, userId, emoji] of reactions) {
      await client.query(
        `INSERT INTO message_reactions (message_id, workspace_id, user_id, emoji)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (message_id, user_id, emoji) DO NOTHING`,
        [msgId, workspaceId, userId, emoji],
      );
    }

    // Pre-populated GitHub link_unfurls card
    await client.query(
      `INSERT INTO link_unfurls (
         message_id, channel_id, workspace_id, url, kind, title, subtitle, state, metadata
       ) VALUES (
         $1, $2, $3,
         'https://github.com/facebook/react/issues/1000',
         'github_issue',
         'Ensure deterministic state batching across concurrent updates',
         'facebook/react #1000',
         'open',
         $4::jsonb
       )
       ON CONFLICT (message_id, url) DO UPDATE SET
         title = EXCLUDED.title,
         state = EXCLUDED.state,
         metadata = EXCLUDED.metadata`,
      [
        engMentionId,
        engineeringId,
        workspaceId,
        JSON.stringify({
          owner: "facebook",
          repo: "react",
          number: 1000,
          author: "gaearon",
          summary: "Deterministic scheduling and state reconciliation verification.",
        }),
      ],
    );

    await client.query(
      `INSERT INTO link_unfurls (
         message_id, channel_id, workspace_id, url, kind, title, subtitle, state, metadata
       ) VALUES (
         $1, $2, $3,
         'https://github.com/facebook/react/pull/28000',
         'github_pr',
         'Improve scheduler priority lane yielding for concurrent transitions',
         'facebook/react #28000',
         'merged',
         $4::jsonb
       )
       ON CONFLICT (message_id, url) DO UPDATE SET
         title = EXCLUDED.title,
         state = EXCLUDED.state,
         metadata = EXCLUDED.metadata`,
      [
        engFeedMsgId,
        engineeringId,
        workspaceId,
        JSON.stringify({
          owner: "facebook",
          repo: "react",
          number: 28000,
          author: "acdlite",
          summary: "Yields main-thread control between urgent priority transition lanes.",
        }),
      ],
    );

    // Sync channels.last_message_id and channel_members.last_read_message_id
    await client.query(
      `UPDATE channels SET last_message_id = $1, last_message_at = $2 WHERE id = $3`,
      [genAttachId, today(12), generalId],
    );
    await client.query(
      `UPDATE channels SET last_message_id = $1, last_message_at = $2 WHERE id = $3`,
      [engFeedMsgId, today(15), engineeringId],
    );
    await client.query(
      `UPDATE channels SET last_message_id = $1, last_message_at = $2 WHERE id = $3`,
      [leadMsgId, today(30), leadershipId],
    );
    await client.query(
      `UPDATE channels SET last_message_id = $1, last_message_at = $2 WHERE id = $3`,
      [dmMsgId, today(10), dmId],
    );

    for (const [chId, lastId] of [
      [generalId, genAttachId],
      [engineeringId, engFeedMsgId],
      [leadershipId, leadMsgId],
      [dmId, dmMsgId],
    ] as const) {
      await client.query(
        `UPDATE channel_members
         SET last_read_message_id = $1, unread_mention_count = 0
         WHERE channel_id = $2`,
        [lastId, chId],
      );
    }

    // Keep unused reference silenced cleanly
    void engDeletedId;

    await client.query("COMMIT");
    // eslint-disable-next-line no-console
    console.log("Demo seed applied successfully (Workspace: Acme Labs, slug: acme-labs).");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    await client.end();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runDemoSeed().catch((err) => {
    // eslint-disable-next-line no-console
    console.error("Demo seed failed:", err);
    process.exit(1);
  });
}
