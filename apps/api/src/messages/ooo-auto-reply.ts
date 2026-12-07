import crypto from "node:crypto";
import type { Pool } from "pg";
import type { ValkeyDependency } from "../app.js";
import { allocateChannelSeq, appendChannelEvent } from "../realtime/channel-events.js";
import { publishWorkspaceEvent, type EventLogger } from "../realtime/events.js";
import { withTenantContext } from "../security/rls-context.js";
import { fetchHydratedMessageById, toPublicDto } from "./routes.js";

const OOO_REPLY_TTL_SECONDS = 86_400; // 24 hours

/**
 * Mirrors active/inactive OOO status onto the user's `workspace_members` custom
 * status across all workspaces they belong to (respecting workspace RLS).
 */
export async function syncOooMemberStatus(
  pool: Pool,
  userId: string,
  opts: {
    enabled: boolean;
    statusEmoji?: string;
    endTime?: Date | null;
    source?: "manual" | "calendar";
  },
): Promise<void> {
  const wsRows = await withTenantContext(pool, { userId }, async (_tx, client) => {
    const res = await client.query<{ workspace_id: string }>(
      `SELECT workspace_id FROM workspace_members WHERE user_id = $1`,
      [userId],
    );
    return res.rows;
  });

  const statusSource = opts.source ?? "manual";
  for (const { workspace_id: workspaceId } of wsRows) {
    await withTenantContext(pool, { workspaceId, userId }, async (_tx, client) => {
      if (opts.enabled) {
        await client.query(
          `UPDATE workspace_members
           SET custom_status_emoji = $1,
               custom_status_text = 'Out of Office',
               custom_status_source = $2,
               custom_status_expires_at = $3
           WHERE workspace_id = $4 AND user_id = $5`,
          [opts.statusEmoji || "🌴", statusSource, opts.endTime ?? null, workspaceId, userId],
        );
      } else {
        await client.query(
          `UPDATE workspace_members
           SET custom_status_emoji = NULL,
               custom_status_text = NULL,
               custom_status_source = 'manual',
               custom_status_expires_at = NULL
           WHERE workspace_id = $1 AND user_id = $2 AND custom_status_text = 'Out of Office'`,
          [workspaceId, userId],
        );
      }
    });
  }
}

export interface OooAutoReplyParams {
  pool: Pool;
  valkey: ValkeyDependency;
  workspaceId: string;
  channelId: string;
  senderId: string;
  recipientId: string;
  logger?: EventLogger;
  now?: Date;
}

/**
 * Sends an automated Out-of-Office system reply in a 1-on-1 DM channel if the
 * recipient has an active OOO schedule and has not already auto-replied to this
 * sender in the last 24 hours.
 */
export async function maybeSendOooAutoReply(
  params: OooAutoReplyParams,
): Promise<{ sent: boolean; messageId?: string }> {
  const { pool, valkey, workspaceId, channelId, senderId, recipientId, logger } = params;
  const now = params.now ?? new Date();

  if (senderId === recipientId) {
    return { sent: false };
  }

  // 1. Check recipient's OOO configuration under their RLS context
  const ooo = await withTenantContext(pool, { userId: recipientId }, async (_tx, client) => {
    const res = await client.query<{
      enabled: boolean;
      message: string;
      start_time: Date | null;
      end_time: Date | null;
    }>(
      `SELECT enabled, message, start_time, end_time
       FROM user_out_of_office
       WHERE user_id = $1
       LIMIT 1`,
      [recipientId],
    );
    return res.rows[0] ?? null;
  });

  if (!ooo || !ooo.enabled) {
    return { sent: false };
  }
  if (ooo.start_time && now < new Date(ooo.start_time)) {
    return { sent: false };
  }
  if (ooo.end_time && now > new Date(ooo.end_time)) {
    return { sent: false };
  }

  // 2. Enforce 1 auto-reply per sender per 24 hours via Valkey
  const rlKey = `rl:ooo_reply:${recipientId}:${senderId}`;
  const valkeySet = valkey as unknown as {
    set?: (
      key: string,
      value: string,
      exFlag: "EX",
      ttl: number,
      nxFlag: "NX",
    ) => Promise<string | null>;
  };
  if (typeof valkeySet.set === "function") {
    const acquired = await valkeySet.set(rlKey, "1", "EX", OOO_REPLY_TTL_SECONDS, "NX");
    if (acquired !== "OK") {
      return { sent: false };
    }
  }

  // 3. Insert system auto-reply message authored by recipient
  const replyText = `[Out of Office]: ${ooo.message?.trim() || "I am currently out of office."}`;
  const clientMsgId = crypto.randomUUID();

  const hydrated = await withTenantContext(
    pool,
    { workspaceId, userId: recipientId },
    async (_tx, client) => {
      await client.query(`SELECT last_seq FROM channels WHERE id = $1 FOR UPDATE`, [channelId]);
      const seq = await allocateChannelSeq(client, channelId);
      const insertRes = await client.query<{ id: string }>(
        `INSERT INTO messages (workspace_id, channel_id, seq, author_id, client_msg_id, kind, body)
         VALUES ($1, $2, $3, $4, $5, 'system', $6)
         RETURNING id`,
        [workspaceId, channelId, seq, recipientId, clientMsgId, replyText],
      );
      const messageId = insertRes.rows[0]!.id;

      await appendChannelEvent(client, {
        workspaceId,
        channelId,
        seq,
        type: "message.created",
        messageId,
        actorUserId: recipientId,
        payload: {
          messageId,
          kind: "system",
        },
      });

      return fetchHydratedMessageById(client, channelId, messageId, recipientId);
    },
  );

  if (!hydrated) {
    return { sent: false };
  }

  await publishWorkspaceEvent(
    valkey,
    {
      type: "message.created",
      workspaceId,
      channelId,
      data: toPublicDto(hydrated),
    },
    logger,
  );

  return { sent: true, messageId: hydrated.id };
}
