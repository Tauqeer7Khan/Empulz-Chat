import crypto from "node:crypto";
import type { Pool } from "pg";
import { dataExportJobPayloadSchema, type DataExportJobPayload } from "@empulz/shared";
import { withTenantContext } from "../security/rls-context.js";
import { buildAttachmentUrl, type StorageService } from "../storage/storage-service.js";

export interface DataExportLogger {
  info?: (obj: unknown, msg?: string) => void;
  warn?: (obj: unknown, msg: string) => void;
  error?: (obj: unknown, msg: string) => void;
}

export interface ProcessDataExportDeps {
  db: Pool;
  storageService: Pick<StorageService, "writeObject">;
  logger?: DataExportLogger;
}

interface ExportUserRow {
  id: string;
  email: string;
  display_name: string;
  avatar_url: string | null;
  email_verified_at: Date | null;
  created_at: Date;
  deleted_at: Date | null;
}

interface ExportMembershipRow {
  workspace_id: string;
  role: string;
  status_text: string | null;
  joined_at: Date;
}

interface ExportWorkspaceRow {
  id: string;
  name: string;
  slug: string;
}

interface ExportChannelRow {
  id: string;
  name: string;
  type: string;
}

interface ExportMessageRow {
  id: string;
  channel_id: string;
  parent_id: string | null;
  kind: string;
  body: string;
  created_at: Date;
  edited_at: Date | null;
  deleted_at: Date | null;
}

/**
 * Generates a structured JSON archive of a user's profile, workspace memberships,
 * and authored messages, writes it to the configured storage driver, and updates
 * the data_export_jobs record with a 24-hour expiration.
 */
export async function processDataExportJob(
  rawPayload: DataExportJobPayload,
  deps: ProcessDataExportDeps,
): Promise<{ status: "completed" | "skipped"; jobId: string; storageKey?: string }> {
  const payload = dataExportJobPayloadSchema.parse(rawPayload);
  const { jobId, userId } = payload;

  if (!deps.storageService.writeObject) {
    throw new Error("Configured StorageService does not support writeObject");
  }

  const claimRes = await deps.db.query<{ id: string }>(
    `UPDATE data_export_jobs
     SET status = 'processing'
     WHERE id = $1 AND user_id = $2
     RETURNING id`,
    [jobId, userId],
  );
  if (!claimRes.rows || claimRes.rows.length === 0) {
    return { status: "skipped", jobId };
  }

  try {
    const userRes = await deps.db.query<ExportUserRow>(
      `SELECT id, email, display_name, avatar_url, email_verified_at, created_at, deleted_at
       FROM users
       WHERE id = $1`,
      [userId],
    );
    const user = userRes.rows?.[0];
    if (!user || user.deleted_at) {
      throw new Error("Cannot export data for missing or deleted user account");
    }

    const memberships = await withTenantContext(deps.db, { userId }, async (_tx, client) => {
      const res = await client.query<ExportMembershipRow>(
        `SELECT workspace_id, role, status_text, joined_at
         FROM workspace_members
         WHERE user_id = $1
         ORDER BY joined_at ASC`,
        [userId],
      );
      return res.rows;
    });

    const workspaceSummaries: Array<{
      workspaceId: string;
      name: string;
      slug: string;
      role: string;
      statusText: string | null;
      joinedAt: string;
      channels: Array<{ id: string; name: string; type: string }>;
    }> = [];

    const authoredMessages: Array<{
      id: string;
      workspaceId: string;
      channelId: string;
      channelName: string | null;
      parentId: string | null;
      kind: string;
      body: string;
      createdAt: string;
      editedAt: string | null;
      deletedAt: string | null;
    }> = [];

    for (const membership of memberships) {
      const workspaceData = await withTenantContext(
        deps.db,
        { workspaceId: membership.workspace_id, userId },
        async (_tx, client) => {
          const wsRes = await client.query<ExportWorkspaceRow>(
            `SELECT id, name, slug FROM workspaces WHERE id = $1`,
            [membership.workspace_id],
          );
          const ws = wsRes.rows[0];
          const chRes = await client.query<ExportChannelRow>(
            `SELECT c.id, c.name, c.type
             FROM channels c
             JOIN channel_members cm
               ON cm.channel_id = c.id AND cm.workspace_id = c.workspace_id
             WHERE c.workspace_id = $1 AND cm.user_id = $2
             ORDER BY c.name ASC`,
            [membership.workspace_id, userId],
          );
          const msgRes = await client.query<ExportMessageRow>(
            `SELECT id, channel_id, parent_id, kind, body, created_at, edited_at, deleted_at
             FROM messages
             WHERE workspace_id = $1 AND author_id = $2
             ORDER BY created_at ASC`,
            [membership.workspace_id, userId],
          );
          return {
            workspace: ws,
            channels: chRes.rows,
            messages: msgRes.rows,
          };
        },
      );

      if (!workspaceData.workspace) {
        continue;
      }

      const channelNameById = new Map<string, string>();
      for (const ch of workspaceData.channels) {
        channelNameById.set(ch.id, ch.name);
      }

      workspaceSummaries.push({
        workspaceId: workspaceData.workspace.id,
        name: workspaceData.workspace.name,
        slug: workspaceData.workspace.slug,
        role: membership.role,
        statusText: membership.status_text,
        joinedAt: new Date(membership.joined_at).toISOString(),
        channels: workspaceData.channels,
      });

      for (const msg of workspaceData.messages) {
        authoredMessages.push({
          id: msg.id,
          workspaceId: workspaceData.workspace.id,
          channelId: msg.channel_id,
          channelName: channelNameById.get(msg.channel_id) ?? null,
          parentId: msg.parent_id,
          kind: msg.kind,
          body: msg.body,
          createdAt: new Date(msg.created_at).toISOString(),
          editedAt: msg.edited_at ? new Date(msg.edited_at).toISOString() : null,
          deletedAt: msg.deleted_at ? new Date(msg.deleted_at).toISOString() : null,
        });
      }
    }

    const archive = {
      exportVersion: 1,
      exportedAt: new Date().toISOString(),
      jobId,
      user: {
        id: user.id,
        email: user.email,
        displayName: user.display_name,
        avatarUrl: user.avatar_url,
        emailVerifiedAt: user.email_verified_at
          ? new Date(user.email_verified_at).toISOString()
          : null,
        createdAt: new Date(user.created_at).toISOString(),
      },
      workspaces: workspaceSummaries,
      messages: authoredMessages,
    };

    const jsonBuffer = Buffer.from(JSON.stringify(archive, null, 2), "utf8");
    const secretSuffix = crypto.randomBytes(16).toString("hex");
    // Keep total key <= 100 chars to satisfy Fastify default :storageKey maxParamLength
    const storageKey = `export--${jobId}--${secretSuffix}.json`;
    const fileName = `empulz-data-export-${jobId}.json`;

    await deps.storageService.writeObject({
      storageKey,
      body: jsonBuffer,
      mimeType: "application/json",
      fileName,
    });

    const downloadUrl = buildAttachmentUrl(storageKey);

    await deps.db.query(
      `UPDATE data_export_jobs
       SET status = 'completed',
           storage_key = $2,
           download_url = $3,
           expires_at = now() + interval '24 hours'
       WHERE id = $1`,
      [jobId, storageKey, downloadUrl],
    );

    deps.logger?.info?.({ jobId, userId, storageKey }, "Account GDPR data export completed");

    return { status: "completed", jobId, storageKey };
  } catch (err) {
    await deps.db
      .query(`UPDATE data_export_jobs SET status = 'failed' WHERE id = $1`, [jobId])
      .catch(() => undefined);
    deps.logger?.error?.({ jobId, userId, err }, "Account GDPR data export failed");
    throw err;
  }
}
