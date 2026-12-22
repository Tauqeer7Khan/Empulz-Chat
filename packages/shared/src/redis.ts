export interface RedisTlsOptions {
  rejectUnauthorized: boolean;
}

export interface RedisConnectionOptionsInput {
  maxRetriesPerRequest?: number | null;
  enableReadyCheck?: boolean;
  enableOfflineQueue?: boolean;
  lazyConnect?: boolean;
  retryStrategy?: (times: number) => number;
}

export interface RedisConnectionOptions extends RedisConnectionOptionsInput {
  tls?: RedisTlsOptions;
}

export function isRedisTlsUrl(url: string): boolean {
  return url.trim().toLowerCase().startsWith("rediss://");
}

/**
 * Builds ioredis connection options with automatic TLS support for `rediss://`
 * URLs (e.g. Upstash Redis, AWS ElastiCache).
 */
export function buildRedisConnectionOptions<T extends object = RedisConnectionOptionsInput>(
  url: string,
  overrides: T = {} as T,
): T & { tls?: RedisTlsOptions } {
  return {
    ...overrides,
    ...(isRedisTlsUrl(url) ? { tls: { rejectUnauthorized: false } } : {}),
  };
}

/**
 * Builds BullMQ-compatible ioredis connection options (`maxRetriesPerRequest: null`)
 * with exponential backoff and `rediss://` TLS detection.
 */
export function buildBullMqRedisOptions<T extends object = RedisConnectionOptionsInput>(
  url: string,
  overrides: T = {} as T,
): RedisConnectionOptions & T {
  return buildRedisConnectionOptions(url, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    lazyConnect: false,
    retryStrategy: (times: number) => Math.min(times * 500, 15_000),
    ...overrides,
  });
}

/**
 * Builds fail-fast BullMQ Queue (producer) ioredis options:
 * disables the offline queue and bounds per-request retries.
 */
export function buildBullMqProducerRedisOptions<T extends object = RedisConnectionOptionsInput>(
  url: string,
  overrides: T = {} as T,
): RedisConnectionOptions & T {
  return buildRedisConnectionOptions(url, {
    maxRetriesPerRequest: 3,
    enableReadyCheck: true,
    enableOfflineQueue: false,
    lazyConnect: false,
    retryStrategy: (times: number) => Math.min(times * 500, 15_000),
    ...overrides,
  });
}
