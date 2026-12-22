import { beforeEach, describe, expect, it, vi } from "vitest";
import { BULLMQ_QUEUE_STREAMS_OPTIONS, HIGH_FREQUENCY_JOB_RETENTION } from "@empulz/shared";

const queueInstances: Array<{
  name: string;
  opts: Record<string, unknown>;
  upsertJobScheduler: ReturnType<typeof vi.fn>;
}> = [];

vi.mock("bullmq", () => {
  class MockQueue {
    name: string;
    opts: Record<string, unknown>;
    upsertJobScheduler = vi.fn(async () => ({ id: "sched-job" }));
    on = vi.fn();
    close = vi.fn(async () => undefined);
    constructor(name: string, opts: Record<string, unknown>) {
      this.name = name;
      this.opts = opts;
      queueInstances.push({
        name,
        opts,
        upsertJobScheduler: this.upsertJobScheduler,
      });
    }
  }
  return { Queue: MockQueue };
});

vi.mock("../realtime/valkey.js", () => ({
  attachQueueErrorHandler: vi.fn(),
  createBullMqValkeyClient: vi.fn(() => ({
    status: "ready",
    quit: vi.fn(async () => "OK"),
    disconnect: vi.fn(),
  })),
}));

import { createBullMqCalendarSyncScheduler } from "../integrations/google-sync.js";

describe("google-calendar-sync scheduler retention", () => {
  beforeEach(() => {
    queueInstances.length = 0;
  });

  it("applies HIGH_FREQUENCY_JOB_RETENTION to Queue defaultJobOptions and upsertJobScheduler template opts", async () => {
    const scheduler = createBullMqCalendarSyncScheduler("redis://localhost:6380");
    await scheduler.scheduleMemberSync("ws-1", "user-1");

    expect(queueInstances).toHaveLength(1);
    const q = queueInstances[0]!;
    expect(q.opts.streams).toEqual(BULLMQ_QUEUE_STREAMS_OPTIONS);
    expect(q.opts.defaultJobOptions).toMatchObject(HIGH_FREQUENCY_JOB_RETENTION);
    expect(q.upsertJobScheduler).toHaveBeenCalledTimes(1);
    const template = q.upsertJobScheduler.mock.calls[0]?.[2] as { opts?: unknown };
    expect(template.opts).toEqual(HIGH_FREQUENCY_JOB_RETENTION);

    await scheduler.close?.();
  });
});
