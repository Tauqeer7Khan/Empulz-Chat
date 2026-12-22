/**
 * Bounded BullMQ job retention presets and event stream caps for Valkey/Redis
 * running with `maxmemory-policy noeviction`.
 */

export const BULLMQ_QUEUE_STREAMS_OPTIONS = {
  events: { maxLen: 1000 },
} as const;

export const HIGH_FREQUENCY_JOB_RETENTION = {
  removeOnComplete: true,
  removeOnFail: { count: 100, age: 604_800 },
} as const;

export const MAINTENANCE_JOB_RETENTION = {
  removeOnComplete: { count: 30 },
  removeOnFail: { count: 200, age: 2_592_000 },
} as const;

/**
 * Builds a BullMQ-safe custom jobId (BullMQ 6.7+ forbids `:` in custom job IDs).
 */
export function buildBullMqJobId(...parts: string[]): string {
  for (const part of parts) {
    if (!part || part.includes(":")) {
      throw new Error(
        `Invalid BullMQ jobId segment "${part}": must be non-empty and must not contain ':'`,
      );
    }
  }
  return parts.join("-");
}
