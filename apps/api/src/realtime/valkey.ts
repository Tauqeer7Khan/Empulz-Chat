import type { Queue } from "bullmq";
import { Redis, type RedisOptions } from "ioredis";
import {
  buildBullMqProducerRedisOptions,
  buildRedisConnectionOptions,
} from "@empulz/shared";

function attachRedisErrorHandler(client: Redis, label: string): Redis {
  client.on("error", (err: Error & { code?: string }) => {
    // eslint-disable-next-line no-console
    console.error(`[${label}] Redis error:`, {
      message: err.message,
      code: err.code,
    });
  });
  return client;
}

export function attachQueueErrorHandler(queue: Queue, queueName: string): void {
  queue.on("error", (err: Error & { code?: string }) => {
    // eslint-disable-next-line no-console
    console.error(`[BullMQ Queue:${queueName}] error:`, {
      message: err.message,
      code: err.code,
    });
  });
}

export function createValkeyClient(valkeyUrl: string, overrides: RedisOptions = {}): Redis {
  const client = new Redis(
    valkeyUrl,
    buildRedisConnectionOptions(valkeyUrl, {
      maxRetriesPerRequest: 3,
      enableReadyCheck: true,
      lazyConnect: false,
      ...overrides,
    }),
  );
  return attachRedisErrorHandler(client, "valkey");
}

export function createBullMqValkeyClient(valkeyUrl: string, overrides: RedisOptions = {}): Redis {
  const client = new Redis(valkeyUrl, buildBullMqProducerRedisOptions(valkeyUrl, overrides));
  return attachRedisErrorHandler(client, "bullmq-producer");
}
