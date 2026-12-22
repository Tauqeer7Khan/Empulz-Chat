import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  BULLMQ_QUEUE_STREAMS_OPTIONS,
  HIGH_FREQUENCY_JOB_RETENTION,
  MAINTENANCE_JOB_RETENTION,
} from "@empulz/shared";

const queueInstances: Array<{
  name: string;
  opts: Record<string, unknown>;
  upsertJobScheduler: ReturnType<typeof vi.fn>;
}> = [];

vi.mock("bullmq", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("bullmq");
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
  return {
    ...actual,
    Queue: MockQueue,
  };
});

import { registerAccountPurgeCron } from "./account-purge-worker.js";
import { registerAnalyticsRollupCron } from "./analytics-worker.js";
import { registerCalendarDigestCron } from "./calendar-digest-worker.js";
import { registerCalendarReminderCron } from "./calendar-reminder-worker.js";
import { registerEphemeralPurgeCron } from "./ephemeral-purge-worker.js";
import { registerGuestExpiryCron } from "./guest-expiry-worker.js";

describe("Worker cron queue retention and stream caps", () => {
  beforeEach(() => {
    queueInstances.length = 0;
  });

  const fakeConn = {} as never;

  it("applies HIGH_FREQUENCY_JOB_RETENTION and events maxLen=1000 to high-frequency crons", async () => {
    await registerCalendarReminderCron(fakeConn);
    await registerCalendarDigestCron(fakeConn);

    expect(queueInstances).toHaveLength(2);
    for (const q of queueInstances) {
      expect(q.opts.streams).toEqual(BULLMQ_QUEUE_STREAMS_OPTIONS);
      expect(q.opts.defaultJobOptions).toEqual(HIGH_FREQUENCY_JOB_RETENTION);
      expect(q.upsertJobScheduler).toHaveBeenCalledTimes(1);
      const template = q.upsertJobScheduler.mock.calls[0]?.[2] as { opts?: unknown };
      expect(template.opts).toEqual(HIGH_FREQUENCY_JOB_RETENTION);
    }
  });

  it("applies MAINTENANCE_JOB_RETENTION and events maxLen=1000 to maintenance crons", async () => {
    await registerAccountPurgeCron(fakeConn);
    await registerEphemeralPurgeCron(fakeConn);
    await registerGuestExpiryCron(fakeConn);
    await registerAnalyticsRollupCron(fakeConn);

    expect(queueInstances).toHaveLength(4);
    for (const q of queueInstances) {
      expect(q.opts.streams).toEqual(BULLMQ_QUEUE_STREAMS_OPTIONS);
      expect(q.opts.defaultJobOptions).toEqual(MAINTENANCE_JOB_RETENTION);
      expect(q.upsertJobScheduler).toHaveBeenCalledTimes(1);
      const template = q.upsertJobScheduler.mock.calls[0]?.[2] as { opts?: unknown };
      expect(template.opts).toEqual(MAINTENANCE_JOB_RETENTION);
    }
  });
});
