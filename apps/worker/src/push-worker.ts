import * as webpush from "web-push";
import { Worker, type Job } from "bullmq";
import type { Redis } from "ioredis";
import type { Pool } from "pg";
import {
  evaluateQuietHours,
  isDesktopHeartbeatActive,
  withTenantContext,
  type NotificationScheduleConfig,
} from "@empulz/api/integrations";
import {
  PUSH_DELIVERY_QUEUE_NAME,
  pushNotificationJobSchema,
  vapidConfigSchema,
  type PushNotificationJobPayload,
} from "@empulz/shared";
import { BULLMQ_LOW_OVERHEAD_WORKER_OPTIONS } from "./bullmq.js";

export interface PushDatabaseDependency {
  query(
    queryText: string,
    values?: unknown[],
  ): Promise<{ rows?: unknown[]; rowCount?: number | null }>;
}

export interface PushWorkerLogger {
  info?: (obj: unknown, msg?: string) => void;
  warn?: (obj: unknown, msg: string) => void;
  error: (obj: unknown, msg: string) => void;
}

export interface WebPushSender {
  sendNotification(
    subscription: webpush.PushSubscription,
    payload: string,
    options?: webpush.RequestOptions,
  ): Promise<unknown>;
}

export interface CreatePushWorkerOptions {
  db: PushDatabaseDependency;
  connection: Redis;
  vapidPublicKey?: string;
  vapidPrivateKey?: string;
  vapidSubject?: string;
  sender?: WebPushSender;
  logger?: PushWorkerLogger;
  concurrency?: number;
  autorun?: boolean;
}

interface StoredPushSubscriptionRow {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

interface ChannelPrefRow {
  level?: "all" | "mentions_only" | "nothing" | "muted";
  muted_until?: Date | string | null;
}

interface DndScheduleRow {
  start_time?: string;
  end_time?: string;
  timezone?: string;
  is_enabled?: boolean;
}

function parseHhMmMinutes(hhmm: string): number | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm.trim());
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

export function isWithinDndWindow(
  startTime: string,
  endTime: string,
  timezone: string,
  now: Date = new Date(),
): boolean {
  const startMin = parseHhMmMinutes(startTime);
  const endMin = parseHhMmMinutes(endTime);
  if (startMin === null || endMin === null || startMin === endMin) {
    return false;
  }

  let currentHhMm: string;
  try {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: timezone,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(now);
    const hour = parts.find((p) => p.type === "hour")?.value ?? "00";
    const minute = parts.find((p) => p.type === "minute")?.value ?? "00";
    currentHhMm = `${hour === "24" ? "00" : hour}:${minute}`;
  } catch {
    const utcHour = String(now.getUTCHours()).padStart(2, "0");
    const utcMin = String(now.getUTCMinutes()).padStart(2, "0");
    currentHhMm = `${utcHour}:${utcMin}`;
  }

  const nowMin = parseHhMmMinutes(currentHhMm);
  if (nowMin === null) return false;

  if (startMin < endMin) {
    return nowMin >= startMin && nowMin < endMin;
  }
  // Overnight window (e.g. 22:00 -> 08:00)
  return nowMin >= startMin || nowMin < endMin;
}

function getHttpStatusCode(err: unknown): number | undefined {
  if (typeof err === "object" && err !== null && "statusCode" in err) {
    const code = (err as { statusCode?: unknown }).statusCode;
    return typeof code === "number" ? code : undefined;
  }
  return undefined;
}

/**
 * Dispatches a single Web Push job across all active browser subscriptions for `userId`,
 * pruning any expired/gone (410/404) subscriptions from PostgreSQL automatically.
 */
export async function processPushNotificationJob(
  rawPayload: PushNotificationJobPayload,
  deps: {
    db: PushDatabaseDependency;
    valkey?: Redis;
    vapidPublicKey?: string;
    vapidPrivateKey?: string;
    vapidSubject?: string;
    sender?: WebPushSender;
    logger?: PushWorkerLogger;
    now?: Date;
  },
): Promise<{
  sent: number;
  removed: number;
  total: number;
  suppressed?: boolean;
  reason?: string;
}> {
  const payload = pushNotificationJobSchema.parse(rawPayload);
  const now = deps.now ?? new Date();
  const channelId =
    typeof payload.data?.channelId === "string" ? payload.data.channelId : undefined;
  const workspaceId =
    typeof payload.data?.workspaceId === "string" ? payload.data.workspaceId : undefined;
  const messageId =
    typeof payload.data?.messageId === "string" ? payload.data.messageId : undefined;
  const hasMention = payload.data?.isMention === false ? false : true;

  const queryTenant = async (
    queryText: string,
    values?: unknown[],
  ): Promise<{ rows?: unknown[]; rowCount?: number | null }> => {
    const maybePool = deps.db as unknown as Partial<Pool>;
    if (workspaceId && typeof maybePool.connect === "function") {
      return withTenantContext(
        maybePool as Pool,
        { workspaceId, userId: payload.userId },
        async (_tx, client) => client.query(queryText, values),
      );
    }
    return deps.db.query(queryText, values);
  };

  if (channelId && messageId) {
    const stateRes = await queryTenant(
      `SELECT
         m.deleted_at,
         cm.user_id AS member_user_id,
         cm.last_read_message_id
       FROM messages m
       LEFT JOIN channel_members cm
         ON cm.channel_id = m.channel_id AND cm.user_id = $2
       WHERE m.id = $1 AND m.channel_id = $3
       LIMIT 1`,
      [messageId, payload.userId, channelId],
    );
    const stateRow = (stateRes.rows?.[0] ?? null) as {
      deleted_at?: Date | string | null;
      member_user_id?: string | null;
      last_read_message_id?: string | null;
    } | null;

    if (!stateRow || stateRow.deleted_at !== null) {
      return { sent: 0, removed: 0, total: 0 };
    }
    if (!stateRow.member_user_id) {
      return { sent: 0, removed: 0, total: 0 };
    }
    if (stateRow.last_read_message_id && stateRow.last_read_message_id >= messageId) {
      return { sent: 0, removed: 0, total: 0 };
    }
  }

  if (channelId) {
    const prefRes = await queryTenant(
      `SELECT level, muted_until
       FROM channel_notification_preferences
       WHERE user_id = $1 AND channel_id = $2`,
      [payload.userId, channelId],
    );
    const pref = (prefRes.rows?.[0] ?? null) as ChannelPrefRow | null;
    if (pref?.level === "nothing") {
      return { sent: 0, removed: 0, total: 0 };
    }
    if (pref?.level === "muted") {
      if (!pref.muted_until || new Date(pref.muted_until) > now) {
        return { sent: 0, removed: 0, total: 0 };
      }
    }
    if (pref?.level === "mentions_only" && !hasMention) {
      return { sent: 0, removed: 0, total: 0 };
    }
  }

  if (workspaceId) {
    const dndRes = await queryTenant(
      `SELECT start_time, end_time, timezone, is_enabled
       FROM user_dnd_schedules
       WHERE user_id = $1 AND workspace_id = $2`,
      [payload.userId, workspaceId],
    );
    const dnd = (dndRes.rows?.[0] ?? null) as DndScheduleRow | null;
    if (
      dnd?.is_enabled &&
      dnd.start_time &&
      dnd.end_time &&
      isWithinDndWindow(dnd.start_time, dnd.end_time, dnd.timezone ?? "UTC", now)
    ) {
      return { sent: 0, removed: 0, total: 0 };
    }
  }

  // Check user-level work-hour quiet hours schedule
  const workScheduleRes = await queryTenant(
    `SELECT enabled, timezone, schedule
     FROM notification_schedules
     WHERE user_id = $1
     LIMIT 1`,
    [payload.userId],
  );
  const workSchedule = (workScheduleRes.rows?.[0] ?? null) as NotificationScheduleConfig | null;
  if (workSchedule && evaluateQuietHours(workSchedule, now)) {
    return { sent: 0, removed: 0, total: 0, suppressed: true, reason: "quiet_hours" };
  }

  // Suppress mobile push if the user has an active desktop heartbeat within the last 45s
  if (deps.valkey && (await isDesktopHeartbeatActive(deps.valkey, payload.userId, now.getTime()))) {
    return { sent: 0, removed: 0, total: 0, suppressed: true, reason: "desktop_active" };
  }

  const vapid = vapidConfigSchema.parse({
    VAPID_PUBLIC_KEY: deps.vapidPublicKey,
    VAPID_PRIVATE_KEY: deps.vapidPrivateKey,
    VAPID_SUBJECT: deps.vapidSubject,
  });

  const sender: WebPushSender = deps.sender ?? webpush;
  const subRes = await deps.db.query(
    `SELECT id, endpoint, p256dh, auth
     FROM push_subscriptions
     WHERE user_id = $1
     ORDER BY created_at ASC`,
    [payload.userId],
  );
  const subscriptions = (subRes.rows ?? []) as StoredPushSubscriptionRow[];
  if (subscriptions.length === 0) {
    return { sent: 0, removed: 0, total: 0 };
  }

  const serialized = JSON.stringify({
    title: payload.title,
    body: payload.body,
    ...(payload.icon ? { icon: payload.icon } : {}),
    ...(payload.data ? { data: payload.data } : {}),
  });

  let sent = 0;
  let removed = 0;
  let lastTransientError: unknown = null;

  for (const sub of subscriptions) {
    try {
      await sender.sendNotification(
        {
          endpoint: sub.endpoint,
          keys: {
            p256dh: sub.p256dh,
            auth: sub.auth,
          },
        },
        serialized,
        {
          vapidDetails: {
            subject: vapid.VAPID_SUBJECT,
            publicKey: vapid.VAPID_PUBLIC_KEY,
            privateKey: vapid.VAPID_PRIVATE_KEY,
          },
        },
      );
      sent += 1;
    } catch (err) {
      const statusCode = getHttpStatusCode(err);
      if (statusCode === 410 || statusCode === 404) {
        await deps.db.query(`DELETE FROM push_subscriptions WHERE id = $1`, [sub.id]);
        removed += 1;
        deps.logger?.warn?.(
          { userId: payload.userId, subscriptionId: sub.id, statusCode },
          "Removed expired Web Push subscription",
        );
      } else {
        lastTransientError = err;
        deps.logger?.error(
          { err, userId: payload.userId, subscriptionId: sub.id },
          "Failed to deliver Web Push notification",
        );
      }
    }
  }

  if (lastTransientError && sent === 0) {
    throw lastTransientError;
  }

  deps.logger?.info?.(
    { userId: payload.userId, total: subscriptions.length, sent, removed },
    "Processed Web Push notification job",
  );
  return { sent, removed, total: subscriptions.length };
}

/**
 * Builds the BullMQ worker that processes outbound `send_push` jobs.
 */
export function createPushNotificationWorker(
  options: CreatePushWorkerOptions,
): Worker<PushNotificationJobPayload> {
  const worker = new Worker<PushNotificationJobPayload>(
    PUSH_DELIVERY_QUEUE_NAME,
    async (job: Job<PushNotificationJobPayload>) => {
      return processPushNotificationJob(job.data, {
        db: options.db,
        valkey: options.connection,
        vapidPublicKey: options.vapidPublicKey,
        vapidPrivateKey: options.vapidPrivateKey,
        vapidSubject: options.vapidSubject,
        sender: options.sender,
        logger: options.logger,
      });
    },
    {
      ...BULLMQ_LOW_OVERHEAD_WORKER_OPTIONS,
      connection: options.connection,
      concurrency: options.concurrency ?? 5,
      autorun: options.autorun ?? true,
    },
  );

  worker.on("failed", (job, err) => {
    options.logger?.error(
      { jobId: job?.id, userId: job?.data?.userId, err },
      "Web Push delivery job failed",
    );
  });

  return worker;
}
