import type { Pool } from "pg";
import { workspaceExportJobSchema, type WorkspaceExportJobPayload } from "@empulz/shared";
import { withTenantContext } from "../security/rls-context.js";
import type { StorageService } from "../storage/storage-service.js";

export interface WorkspaceExportArchiveFiles {
  workspace: Record<string, unknown>;
  channels: Array<Record<string, unknown>>;
  messagesByChannel: Record<string, Array<Record<string, unknown>>>;
}

export async function markWorkspaceExportProcessing(
  pool: Pool,
  rawPayload: WorkspaceExportJobPayload,
): Promise<WorkspaceExportJobPayload> {
  const payload = workspaceExportJobSchema.parse(rawPayload);
  await withTenantContext(pool, { workspaceId: payload.workspaceId }, async (_tx, client) => {
    await client.query(
      `UPDATE workspace_exports
       SET status = 'processing'
       WHERE id = $1 AND workspace_id = $2`,
      [payload.exportId, payload.workspaceId],
    );
  });
  return payload;
}

export async function collectWorkspaceExportFiles(
  pool: Pool,
  payload: WorkspaceExportJobPayload,
): Promise<WorkspaceExportArchiveFiles> {
  return withTenantContext(pool, { workspaceId: payload.workspaceId }, async (_tx, client) => {
    const wsRes = await client.query(
      `SELECT id, name, slug, created_at FROM workspaces WHERE id = $1`,
      [payload.workspaceId],
    );
    const workspace = (wsRes.rows[0] as Record<string, unknown> | undefined) ?? {
      id: payload.workspaceId,
    };

    const chRes = await client.query(
      `SELECT id, type, name, topic, description, is_default, is_group_dm, archived_at, created_at
       FROM channels
       WHERE workspace_id = $1
       ORDER BY created_at ASC`,
      [payload.workspaceId],
    );
    const channels = chRes.rows as Array<Record<string, unknown>>;

    const messagesByChannel: Record<string, Array<Record<string, unknown>>> = {};
    for (const ch of channels) {
      const channelId = String(ch.id);
      const msgRes = await client.query(
        `SELECT m.id, m.seq, m.author_id, u.display_name AS author_name, m.kind, m.body,
                m.parent_id, m.created_at, m.edited_at, m.deleted_at,
                COALESCE((
                  SELECT json_agg(json_build_object('emoji', r.emoji, 'userId', r.user_id))
                  FROM message_reactions r
                  WHERE r.message_id = m.id
                ), '[]'::json) AS reactions
         FROM messages m
         LEFT JOIN users u ON u.id = m.author_id
         WHERE m.workspace_id = $1 AND m.channel_id = $2
         ORDER BY m.seq ASC, m.created_at ASC`,
        [payload.workspaceId, channelId],
      );
      messagesByChannel[channelId] = msgRes.rows as Array<Record<string, unknown>>;
    }

    return { workspace, channels, messagesByChannel };
  });
}

export async function completeWorkspaceExport(
  pool: Pool,
  storageService: StorageService,
  payload: WorkspaceExportJobPayload,
  zipBuffer: Buffer,
): Promise<{ storageKey: string; fileSizeBytes: number }> {
  const storageKey = `ws-export--${payload.workspaceId}--${payload.exportId}.zip`;
  if (!storageService.writeObject) {
    throw new Error("StorageService does not support writeObject");
  }

  const { bytesWritten } = await storageService.writeObject({
    storageKey,
    body: zipBuffer,
    mimeType: "application/zip",
    fileName: `workspace-export-${payload.workspaceId}.zip`,
  });

  await withTenantContext(pool, { workspaceId: payload.workspaceId }, async (_tx, client) => {
    await client.query(
      `UPDATE workspace_exports
       SET status = 'completed',
           storage_key = $1,
           file_size_bytes = $2
       WHERE id = $3 AND workspace_id = $4`,
      [storageKey, bytesWritten, payload.exportId, payload.workspaceId],
    );
  });

  return { storageKey, fileSizeBytes: bytesWritten };
}

export async function failWorkspaceExport(
  pool: Pool,
  payload: WorkspaceExportJobPayload,
  error: unknown,
): Promise<void> {
  const message = error instanceof Error ? error.message : String(error);
  await withTenantContext(pool, { workspaceId: payload.workspaceId }, async (_tx, client) => {
    await client.query(
      `UPDATE workspace_exports
       SET status = 'failed',
           error_message = $1
       WHERE id = $2 AND workspace_id = $3`,
      [message.slice(0, 500), payload.exportId, payload.workspaceId],
    );
  });
}
