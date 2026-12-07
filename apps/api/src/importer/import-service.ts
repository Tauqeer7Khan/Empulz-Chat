import crypto from "node:crypto";
import type { Redis } from "ioredis";
import type { Pool, PoolClient } from "pg";
import { getConfig } from "../config.js";
import { withTenantContext } from "../security/rls-context.js";
import { createStorageService, type StorageService } from "../storage/storage-service.js";
import { parsePumbleArchive } from "./pumble-parser.js";
import { parseSlackArchive } from "./slack-parser.js";
import type { ImportSourceType, ParsedImportArchive } from "./types.js";

export const IMPORTER_QUEUE_NAME = "workspace_importer";

export interface ImportJobRow {
  id: string;
  workspace_id: string;
  source_type: ImportSourceType;
  status: "pending" | "processing" | "completed" | "failed";
  total_channels: number;
  total_messages: number;
  total_users: number;
  imported_channels: number;
  imported_messages: number;
  imported_users: number;
  error_message: string | null;
  file_storage_key: string;
  created_by: string;
  created_at: Date;
  updated_at: Date;
  completed_at: Date | null;
}

export function jobRowToDto(row: ImportJobRow) {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    sourceType: row.source_type,
    status: row.status,
    totalChannels: row.total_channels,
    totalMessages: row.total_messages,
    totalUsers: row.total_users,
    importedChannels: row.imported_channels,
    importedMessages: row.imported_messages,
    importedUsers: row.imported_users,
    errorMessage: row.error_message,
    fileStorageKey: row.file_storage_key,
    createdBy: row.created_by,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    completedAt: row.completed_at ? row.completed_at.toISOString() : null,
  };
}

async function streamToBuffer(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

async function resolveJobWorkspaceId(
  pool: Pool,
  valkey: Pick<Redis, "get">,
  jobId: string,
  explicitWorkspaceId?: string,
): Promise<string | null> {
  if (explicitWorkspaceId) return explicitWorkspaceId;
  const cached = await valkey.get(`importer:job_ws:${jobId}`);
  if (cached) return cached;

  // Fallback for direct superuser/admin pool test invocations
  try {
    const res = await pool.query<{ workspace_id: string }>(
      `SELECT workspace_id FROM workspace_import_jobs WHERE id = $1 LIMIT 1`,
      [jobId],
    );
    return res.rows[0]?.workspace_id ?? null;
  } catch {
    return null;
  }
}

async function resolveOrCreateUsers(
  client: PoolClient,
  workspaceId: string,
  archive: ParsedImportArchive,
): Promise<{ userMap: Map<string, string>; importedCount: number }> {
  const userMap = new Map<string, string>();
  if (archive.users.length === 0) return { userMap, importedCount: 0 };

  const candidateEmails = archive.users
    .map((u) => u.email?.toLowerCase())
    .filter((e): e is string => Boolean(e));

  const existingByEmail = new Map<string, string>();
  if (candidateEmails.length > 0) {
    const existingRes = await client.query<{ id: string; email: string }>(
      `SELECT id, LOWER(email) AS email FROM users WHERE LOWER(email) = ANY($1::text[])`,
      [candidateEmails],
    );
    for (const row of existingRes.rows) {
      existingByEmail.set(row.email, row.id);
    }
  }

  let importedCount = 0;
  for (const u of archive.users) {
    let empulzUserId = u.email ? existingByEmail.get(u.email.toLowerCase()) : undefined;

    if (!empulzUserId) {
      const placeholderEmail =
        u.email?.toLowerCase() ??
        `imported+${workspaceId.slice(0, 8)}-${u.externalId.toLowerCase().replace(/[^a-z0-9]/g, "")}@import.empulz.local`;
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO users (email, display_name)
         VALUES ($1, $2)
         ON CONFLICT (email) DO UPDATE SET display_name = users.display_name
         RETURNING id`,
        [placeholderEmail.slice(0, 255), u.displayName.slice(0, 128)],
      );
      empulzUserId = inserted.rows[0]!.id;
      existingByEmail.set(placeholderEmail, empulzUserId);
    }

    await client.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role)
       VALUES ($1, $2, 'member')
       ON CONFLICT (workspace_id, user_id) DO NOTHING`,
      [workspaceId, empulzUserId],
    );

    userMap.set(u.externalId, empulzUserId);
    importedCount++;
  }

  return { userMap, importedCount };
}

async function resolveOrCreateChannels(
  client: PoolClient,
  workspaceId: string,
  creatorUserId: string,
  archive: ParsedImportArchive,
  importedUserIds: string[],
): Promise<{ channelMap: Map<string, string>; importedCount: number }> {
  const channelMap = new Map<string, string>();
  if (archive.channels.length === 0) return { channelMap, importedCount: 0 };

  const existingRes = await client.query<{ id: string; name: string | null }>(
    `SELECT id, LOWER(name) AS name FROM channels WHERE workspace_id = $1 AND type IN ('public', 'private')`,
    [workspaceId],
  );
  const existingByName = new Map<string, string>();
  for (const row of existingRes.rows) {
    if (row.name) existingByName.set(row.name, row.id);
  }

  let importedCount = 0;
  for (const ch of archive.channels) {
    let channelId = existingByName.get(ch.name.toLowerCase());
    if (!channelId) {
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO channels (workspace_id, type, name, topic, description, created_by)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id`,
        [
          workspaceId,
          ch.isPrivate ? "private" : "public",
          ch.name.slice(0, 80),
          ch.topic ? ch.topic.slice(0, 250) : null,
          ch.description ? ch.description.slice(0, 1000) : null,
          creatorUserId,
        ],
      );
      channelId = inserted.rows[0]!.id;
      existingByName.set(ch.name.toLowerCase(), channelId);

      // Ensure creator and imported users have membership in private channels
      if (ch.isPrivate) {
        const membersToAdd = Array.from(new Set([creatorUserId, ...importedUserIds]));
        for (const uid of membersToAdd) {
          await client.query(
            `INSERT INTO channel_members (workspace_id, channel_id, user_id)
             VALUES ($1, $2, $3)
             ON CONFLICT (channel_id, user_id) DO NOTHING`,
            [workspaceId, channelId, uid],
          );
        }
      }
    }

    channelMap.set(ch.name, channelId);
    importedCount++;
  }

  return { channelMap, importedCount };
}

/**
 * Executes an end-to-end workspace import job: downloads the archive from StorageService,
 * parses Slack/Pumble JSON structures, and inserts users, channels, messages, threads, and reactions.
 */
export async function processWorkspaceImport(
  pool: Pool,
  valkey: Pick<Redis, "get" | "set" | "getdel" | "eval">,
  jobId: string,
  deps?: { workspaceId?: string; storageService?: StorageService },
): Promise<{
  importedUsers: number;
  importedChannels: number;
  importedMessages: number;
}> {
  const workspaceId = await resolveJobWorkspaceId(pool, valkey, jobId, deps?.workspaceId);
  if (!workspaceId) {
    throw new Error(`Unable to resolve workspaceId for import job ${jobId}`);
  }

  const jobRow = await withTenantContext(pool, { workspaceId }, async (_tx, client) => {
    const res = await client.query<ImportJobRow>(
      `UPDATE workspace_import_jobs
       SET status = 'processing', error_message = NULL, updated_at = now()
       WHERE id = $1 AND workspace_id = $2
       RETURNING *`,
      [jobId, workspaceId],
    );
    return res.rows[0] ?? null;
  });

  if (!jobRow) {
    throw new Error(`Import job ${jobId} not found in workspace ${workspaceId}`);
  }

  const storageService =
    deps?.storageService ?? createStorageService({ config: getConfig(), valkey });

  try {
    const download = await storageService.openDownload(jobRow.file_storage_key);
    if (!download) {
      throw new Error(`Import archive not found in storage: ${jobRow.file_storage_key}`);
    }
    const zipBuffer = await streamToBuffer(download.stream);

    const archive =
      jobRow.source_type === "pumble"
        ? parsePumbleArchive(zipBuffer)
        : parseSlackArchive(zipBuffer);

    await withTenantContext(pool, { workspaceId }, async (_tx, client) => {
      await client.query(
        `UPDATE workspace_import_jobs
         SET total_users = $2, total_channels = $3, total_messages = $4, updated_at = now()
         WHERE id = $1`,
        [jobId, archive.users.length, archive.channels.length, archive.messages.length],
      );
    });

    const summary = await withTenantContext(
      pool,
      { workspaceId, userId: jobRow.created_by },
      async (_tx, client) => {
        const { userMap, importedCount: importedUsers } = await resolveOrCreateUsers(
          client,
          workspaceId,
          archive,
        );
        await client.query(
          `UPDATE workspace_import_jobs SET imported_users = $2, updated_at = now() WHERE id = $1`,
          [jobId, importedUsers],
        );

        const { channelMap, importedCount: importedChannels } = await resolveOrCreateChannels(
          client,
          workspaceId,
          jobRow.created_by,
          archive,
          Array.from(userMap.values()),
        );
        await client.query(
          `UPDATE workspace_import_jobs SET imported_channels = $2, updated_at = now() WHERE id = $1`,
          [jobId, importedChannels],
        );

        // Group messages by channel and sort chronologically
        const byChannel = new Map<string, typeof archive.messages>();
        for (const msg of archive.messages) {
          const list = byChannel.get(msg.channelName) ?? [];
          list.push(msg);
          byChannel.set(msg.channelName, list);
        }

        let importedMessages = 0;

        for (const [channelName, msgs] of byChannel.entries()) {
          const channelId = channelMap.get(channelName);
          if (!channelId || msgs.length === 0) continue;

          msgs.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());

          // Allocate a contiguous block of monotonic seq numbers for this channel
          const seqRes = await client.query<{ last_seq: string | number }>(
            `UPDATE channels SET last_seq = last_seq + $1 WHERE id = $2 RETURNING last_seq`,
            [msgs.length, channelId],
          );
          const endSeq = Number(seqRes.rows[0]!.last_seq);
          const startSeq = endSeq - msgs.length + 1;

          const externalIdToMessageId = new Map<string, string>();
          const parentReplyCounts = new Map<string, { count: number; lastAt: Date }>();
          let lastMessageId: string | null = null;
          let lastMessageAt: Date | null = null;

          for (let i = 0; i < msgs.length; i++) {
            const m = msgs[i]!;
            const seq = startSeq + i;
            const authorId =
              (m.externalUserId ? userMap.get(m.externalUserId) : undefined) ?? jobRow.created_by;
            const parentId = m.threadExternalId
              ? (externalIdToMessageId.get(m.threadExternalId) ?? null)
              : null;

            const insertedMsg = await client.query<{ id: string }>(
              `INSERT INTO messages (
                 workspace_id, channel_id, seq, author_id, client_msg_id, kind, body, parent_id, created_at
               ) VALUES ($1, $2, $3, $4, $5, 'user', $6, $7, $8)
               RETURNING id`,
              [
                workspaceId,
                channelId,
                seq,
                authorId,
                crypto.randomUUID(),
                m.body.slice(0, 10_000),
                parentId,
                m.createdAt,
              ],
            );
            const messageId = insertedMsg.rows[0]!.id;
            externalIdToMessageId.set(m.externalId, messageId);
            lastMessageId = messageId;
            lastMessageAt = m.createdAt;

            if (parentId) {
              const prev = parentReplyCounts.get(parentId);
              parentReplyCounts.set(parentId, {
                count: (prev?.count ?? 0) + 1,
                lastAt: m.createdAt,
              });
            }

            // Insert reactions
            for (const reaction of m.reactions) {
              for (const extUid of reaction.externalUserIds) {
                const reactorId = userMap.get(extUid);
                if (!reactorId) continue;
                await client.query(
                  `INSERT INTO message_reactions (message_id, workspace_id, user_id, emoji)
                   VALUES ($1, $2, $3, $4)
                   ON CONFLICT (message_id, user_id, emoji) DO NOTHING`,
                  [messageId, workspaceId, reactorId, reaction.emoji],
                );
              }
            }

            importedMessages++;
            if (importedMessages % 100 === 0) {
              await client.query(
                `UPDATE workspace_import_jobs SET imported_messages = $2, updated_at = now() WHERE id = $1`,
                [jobId, importedMessages],
              );
            }
          }

          for (const [parentId, stats] of parentReplyCounts.entries()) {
            await client.query(
              `UPDATE messages
               SET reply_count = reply_count + $2,
                   last_reply_at = GREATEST(COALESCE(last_reply_at, $3), $3)
               WHERE id = $1`,
              [parentId, stats.count, stats.lastAt],
            );
          }

          if (lastMessageId) {
            await client.query(
              `UPDATE channels
               SET last_message_id = $2, last_message_at = $3
               WHERE id = $1`,
              [channelId, lastMessageId, lastMessageAt],
            );
          }
        }

        await client.query(
          `UPDATE workspace_import_jobs
           SET status = 'completed',
               imported_users = $2,
               imported_channels = $3,
               imported_messages = $4,
               completed_at = now(),
               updated_at = now()
           WHERE id = $1`,
          [jobId, importedUsers, importedChannels, importedMessages],
        );

        return { importedUsers, importedChannels, importedMessages };
      },
    );

    return summary;
  } catch (err) {
    const message = err instanceof Error ? err.message : "Workspace import failed";
    await withTenantContext(pool, { workspaceId }, async (_tx, client) => {
      await client.query(
        `UPDATE workspace_import_jobs
         SET status = 'failed', error_message = $2, updated_at = now()
         WHERE id = $1`,
        [jobId, message.slice(0, 2000)],
      );
    });
    throw err;
  }
}
