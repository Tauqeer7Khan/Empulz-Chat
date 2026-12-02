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
