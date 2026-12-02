import crypto from "node:crypto";
import type { Redis } from "ioredis";
import type { Pool } from "pg";
import { scheduledMessageJobSchema, type WorkspaceRole } from "@empulz/shared";
import { canAccessChannel } from "../authz/index.js";
import { allocateChannelSeq, appendChannelEvent } from "../realtime/channel-events.js";
import { publishWorkspaceEvent } from "../realtime/events.js";
import { withTenantContext } from "../security/rls-context.js";

export async function processScheduledMessageJob(
  pool: Pool,
  valkey: Pick<Redis, "publish">,
  rawPayload: unknown,
): Promise<{ sent: boolean; messageId?: string }> {
  const payload = scheduledMessageJobSchema.parse(rawPayload);

  const outcome = await withTenantContext(
    pool,
    { workspaceId: payload.workspaceId, userId: payload.userId },
    async (_tx, client) => {
      const schedRes = await client.query<{
        id: string;
        body: string;
        status: string;
      }>(
        `SELECT id, body, status
         FROM scheduled_messages
         WHERE id = $1 AND workspace_id = $2
         FOR UPDATE`,
        [payload.scheduledMessageId, payload.workspaceId],
      );

      const sched = schedRes.rows[0];
      if (!sched || sched.status !== "pending") {
        return { sent: false as const };
      }

      const memberRes = await client.query<{ role: string; display_name: string }>(
        `SELECT wm.role, u.display_name
         FROM workspace_members wm
         JOIN users u ON u.id = wm.user_id
         WHERE wm.workspace_id = $1 AND wm.user_id = $2 AND u.deleted_at IS NULL`,
        [payload.workspaceId, payload.userId],
      );
      const member = memberRes.rows[0];
      if (!member) {
        await client.query(`UPDATE scheduled_messages SET status = 'failed' WHERE id = $1`, [
          sched.id,
        ]);
        return { sent: false as const };
      }

      const access = await canAccessChannel(
        client,
        {
          userId: payload.userId,
          workspaceRole: member.role as WorkspaceRole,
        },
        payload.channelId,
        "post",
      );
      if (!access.allowed) {
        await client.query(`UPDATE scheduled_messages SET status = 'failed' WHERE id = $1`, [
          sched.id,
        ]);
        return { sent: false as const };
      }

      const seq = await allocateChannelSeq(client, payload.channelId);
      const clientMsgId = crypto.randomUUID();

      const msgRes = await client.query<{
        id: string;
        created_at: Date;
      }>(
        `INSERT INTO messages (workspace_id, channel_id, seq, author_id, client_msg_id, kind, body)
         VALUES ($1, $2, $3, $4, $5, 'user', $6)
         RETURNING id, created_at`,
        [payload.workspaceId, payload.channelId, seq, payload.userId, clientMsgId, sched.body],
      );
      const msgRow = msgRes.rows[0]!;
      const displayName = member.display_name ?? "Member";

      const messageDto = {
        id: msgRow.id,
        channelId: payload.channelId,
        seq,
        authorId: payload.userId,
        author: { displayName },
        kind: "user" as const,
        body: sched.body,
        parentId: null,
        replyCount: 0,
        lastReplyAt: null,
        pinnedAt: null,
        pinnedBy: null,
        pinnedByName: null,
        createdAt: msgRow.created_at.toISOString(),
        editedAt: null,
        deletedAt: null,
        reactions: [],
        mentions: [],
        specialMentions: [],
        parsedMentions: [],
        unfurls: [],
        attachments: [],
      };

      await appendChannelEvent(client, {
        workspaceId: payload.workspaceId,
        channelId: payload.channelId,
        seq,
        type: "message.created",
        payload: messageDto,
      });

      await client.query(`UPDATE scheduled_messages SET status = 'sent' WHERE id = $1`, [sched.id]);

      return {
        sent: true as const,
        message: messageDto,
      };
    },
  );

  if (!outcome.sent) {
    return { sent: false };
  }

  await publishWorkspaceEvent(valkey, {
    type: "message.created",
    workspaceId: payload.workspaceId,
    channelId: payload.channelId,
    data: outcome.message,
  });

  return { sent: true, messageId: outcome.message.id };
}
