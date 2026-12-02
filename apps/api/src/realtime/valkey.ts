import { Redis, type RedisOptions } from "ioredis";
import { buildBullMqRedisOptions, buildRedisConnectionOptions } from "@empulz/shared";

export function createValkeyClient(valkeyUrl: string, overrides: RedisOptions = {}): Redis {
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

export function createBullMqValkeyClient(valkeyUrl: string, overrides: RedisOptions = {}): Redis {
  return new Redis(valkeyUrl, buildBullMqRedisOptions(valkeyUrl, overrides));
}
