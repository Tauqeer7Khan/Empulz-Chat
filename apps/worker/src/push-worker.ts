import webpush from "web-push";
import { Worker, type Job } from "bullmq";
import type { Redis } from "ioredis";
import {
  PUSH_DELIVERY_QUEUE_NAME,
  pushNotificationJobSchema,
  vapidConfigSchema,
  type PushNotificationJobPayload,
} from "@empulz/shared";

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
    vapidPublicKey?: string;
    vapidPrivateKey?: string;
    vapidSubject?: string;
    sender?: WebPushSender;
    logger?: PushWorkerLogger;
  },
): Promise<{ sent: number; removed: number; total: number }> {
  const payload = pushNotificationJobSchema.parse(rawPayload);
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
        vapidPublicKey: options.vapidPublicKey,
        vapidPrivateKey: options.vapidPrivateKey,
        vapidSubject: options.vapidSubject,
        sender: options.sender,
        logger: options.logger,
      });
    },
    {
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
