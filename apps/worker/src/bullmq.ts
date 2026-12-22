import type { Queue, Worker } from "bullmq";
import { Redis, type RedisOptions } from "ioredis";
import { buildBullMqRedisOptions, buildRedisConnectionOptions } from "@empulz/shared";

/**
 * Conservative BullMQ worker polling/stall settings to minimize Redis command
 * consumption on free-tier providers such as Upstash.
 */
export const BULLMQ_LOW_OVERHEAD_WORKER_OPTIONS = {
  drainDelay: 5,
  stalledInterval: 60_000,
} as const;

export interface BullMqHandlerLogger {
  warn?: (obj: unknown, msg: string) => void;
  error: (obj: unknown, msg: string) => void;
}

export function attachWorkerHandlers(
  worker: Worker,
  name: string,
  logger?: BullMqHandlerLogger,
): void {
  const logError =
    logger?.error ??
    ((obj: unknown, msg: string) => {
      // eslint-disable-next-line no-console
      console.error(msg, obj);
    });
  const logWarn =
    logger?.warn ??
    ((obj: unknown, msg: string) => {
      // eslint-disable-next-line no-console
      console.warn(msg, obj);
    });

  worker.on("error", (err: Error & { code?: string }) => {
    logError(
      { queue: name, message: err.message, code: err.code },
      "BullMQ worker connection/runtime error",
    );
  });

  worker.on("failed", (job, err) => {
    logError(
      { queue: name, jobId: job?.id, message: err.message },
      "BullMQ job failed",
    );
  });

  worker.on("stalled", (jobId) => {
    logWarn({ queue: name, jobId }, "BullMQ job stalled");
  });
}

export function attachQueueErrorHandler(
  queue: Queue,
  name: string,
  logger?: Pick<BullMqHandlerLogger, "error">,
): void {
  const logError =
    logger?.error ??
    ((obj: unknown, msg: string) => {
      // eslint-disable-next-line no-console
      console.error(msg, obj);
    });

  queue.on("error", (err: Error & { code?: string }) => {
    logError(
      { queue: name, message: err.message, code: err.code },
      "BullMQ cron queue error",
    );
  });
}

export function waitForRedisReady(
  client: Pick<Redis, "status" | "once" | "off">,
  timeoutMs: number,
  label: string,
): Promise<void> {
  if (client.status === "ready") {
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      client.off("ready", onReady);
      client.off("end", onEnd);
    };

    const onReady = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };

    const onEnd = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(`${label} Redis connection closed before becoming ready`));
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(`${label} Redis readiness timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref();

    client.once("ready", onReady);
    client.once("end", onEnd);
  });
}

export async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref();
  });

  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    clearTimeout(timer!);
  }
}

export function createWorkerValkeyClient(valkeyUrl: string, overrides: RedisOptions = {}): Redis {
  return new Redis(
    valkeyUrl,
    buildRedisConnectionOptions(valkeyUrl, {
      maxRetriesPerRequest: 3,
      enableReadyCheck: true,
      lazyConnect: false,
      ...overrides,
    }),
  );
}

export function createBullMqConnection(valkeyUrl: string, overrides: RedisOptions = {}): Redis {
  return new Redis(valkeyUrl, buildBullMqRedisOptions(valkeyUrl, overrides));
}
