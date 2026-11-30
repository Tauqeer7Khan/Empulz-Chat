import type { Pool } from "pg";
import { messageReminderJobSchema, type MessageReminderJobPayload } from "@empulz/shared";
import { CTRL_USER_CHANNEL, publishControlEvent } from "../realtime/events.js";
import { withTenantContext } from "../security/rls-context.js";
import type { ValkeyDependency } from "../app.js";

export interface ReminderProcessorLogger {
  info?: (obj: unknown, msg?: string) => void;
  warn?: (obj: unknown, msg: string) => void;
  error?: (obj: unknown, msg: string) => void;
}

export interface ProcessMessageReminderDeps {
  db: Pool;
  valkey: Pick<ValkeyDependency, "publish">;
  logger?: ReminderProcessorLogger;
}

/**
 * Marks a pending reminder as completed and dispatches a `notification.reminder_due`
 * control event to the user's personal real-time channel.
 */
export async function processMessageReminderJob(
  rawPayload: MessageReminderJobPayload,
  deps: ProcessMessageReminderDeps,
): Promise<{ status: "completed" | "skipped"; reminderId: string }> {
  const payload = messageReminderJobSchema.parse(rawPayload);
  const { reminderId, workspaceId, userId, messageId } = payload;

  const outcome = await withTenantContext(deps.db, { workspaceId, userId }, async (_tx, client) => {
    const updRes = await client.query<{ id: string }>(
      `UPDATE message_reminders
       SET status = 'completed'
       WHERE id = $1 AND workspace_id = $2 AND user_id = $3 AND status = 'pending'
       RETURNING id`,
      [reminderId, workspaceId, userId],
    );
    if (updRes.rows.length === 0) {
      return null;
    }
    const msgRes = await client.query<{ channel_id: string }>(
      `SELECT channel_id FROM messages WHERE id = $1 AND workspace_id = $2`,
      [messageId, workspaceId],
    );
    return {
      channelId: msgRes.rows[0]?.channel_id ?? "",
    };
  });

  if (!outcome) {
    return { status: "skipped", reminderId };
  }

  await publishControlEvent(
    deps.valkey,
    CTRL_USER_CHANNEL,
    {
      type: "notification.reminder_due",
      workspaceId,
      userId,
      channelId: outcome.channelId,
      messageId,
      reminderId,
    },
    deps.logger as { error: (obj: unknown, msg: string) => void },
  );

  deps.logger?.info?.({ reminderId, userId, messageId }, "Message reminder delivered");
  return { status: "completed", reminderId };
}
