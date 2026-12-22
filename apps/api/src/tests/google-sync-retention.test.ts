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

import {
  createBullMqCalendarSyncScheduler,
  syncMemberGoogleCalendar,
} from "../integrations/google-sync.js";

describe("google-calendar-sync scheduler retention", () => {
  beforeEach(() => {
    queueInstances.length = 0;
  });

  it("applies HIGH_FREQUENCY_JOB_RETENTION, default 600000ms interval, and unchanged scheduler ID", async () => {
    const scheduler = createBullMqCalendarSyncScheduler("redis://localhost:6380");
    await scheduler.scheduleMemberSync("ws-1", "user-1");

    expect(queueInstances).toHaveLength(1);
    const q = queueInstances[0]!;
    expect(q.opts.streams).toEqual(BULLMQ_QUEUE_STREAMS_OPTIONS);
    expect(q.opts.defaultJobOptions).toMatchObject(HIGH_FREQUENCY_JOB_RETENTION);
    expect(q.upsertJobScheduler).toHaveBeenCalledTimes(1);
    const [schedId, repeatOpts, template] = q.upsertJobScheduler.mock.calls[0] as [
      string,
      { every?: number },
      { opts?: unknown },
    ];
    expect(schedId).toBe("gcal-sync-ws-1-user-1");
    expect(repeatOpts).toEqual({ every: 600_000 });
    expect(template.opts).toEqual(HIGH_FREQUENCY_JOB_RETENTION);

    await scheduler.close?.();
  });

  it("supports custom repeatEveryMs override and skips inactive users without calling Google API", async () => {
    const scheduler = createBullMqCalendarSyncScheduler("redis://localhost:6380", {
      repeatEveryMs: 180_000,
    });
    await scheduler.scheduleMemberSync("ws-2", "user-2");
    const [, repeatOpts] = queueInstances[0]!.upsertJobScheduler.mock.calls[0] as [
      string,
      { every?: number },
    ];
    expect(repeatOpts).toEqual({ every: 180_000 });
    await scheduler.close?.();

    const nowMs = Date.UTC(2026, 11, 22, 12, 0, 0);
    const staleDate = new Date(nowMs - 10 * 86_400_000); // 10 days ago > default 7 days
    const client = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes("FROM workspace_members")) {
          return {
            rows: [
              {
                custom_status_text: null,
                custom_status_emoji: null,
                custom_status_source: "manual",
                custom_status_expires_at: null,
                calendar_sync_enabled: true,
              },
            ],
            rowCount: 1,
          };
        }
        if (sql.includes("FROM sessions")) {
          return { rows: [{ last_seen_at: staleDate }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      }),
      release: vi.fn(),
    };
    const db = {
      query: client.query,
      connect: vi.fn(async () => client),
    };
    const fetchImpl = vi.fn();

    const outcome = await syncMemberGoogleCalendar(
      {
        workspaceId: "01936c00-0000-7000-8000-000000000001",
        userId: "01936c00-0000-7000-8000-000000000002",
      },
      {
        db,
        valkey: { ping: async () => "PONG", publish: async () => 1 },
        inactiveDays: 7,
        now: () => nowMs,
        fetchImpl: fetchImpl as unknown as typeof fetch,
      },
    );

    expect(outcome).toEqual({ action: "skipped", reason: "inactive" });
    expect(fetchImpl).not.toHaveBeenCalled();

    // When inactiveDays is 0 (default, disabled), sessions are not queried for inactivity skip
    const defaultClientQuery = vi.fn(async (sql: string) => {
      if (sql.includes("FROM workspace_members")) {
        return {
          rows: [
            {
              custom_status_text: null,
              custom_status_emoji: null,
              custom_status_source: "manual",
              custom_status_expires_at: null,
              calendar_sync_enabled: true,
            },
          ],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 0 };
    });
    const defaultOutcome = await syncMemberGoogleCalendar(
      {
        workspaceId: "01936c00-0000-7000-8000-000000000001",
        userId: "01936c00-0000-7000-8000-000000000002",
      },
      {
        db: {
          query: defaultClientQuery,
          connect: vi.fn(async () => ({ query: defaultClientQuery, release: vi.fn() })),
        } as unknown as Parameters<typeof syncMemberGoogleCalendar>[1]["db"],
        valkey: { ping: async () => "PONG", publish: async () => 1 },
        now: () => nowMs,
        fetchImpl: fetchImpl as unknown as typeof fetch,
      },
    );
    expect(defaultOutcome).toEqual({ action: "skipped" });
    expect(defaultClientQuery.mock.calls.some(([sql]) => String(sql).includes("FROM sessions"))).toBe(
      false,
    );
  });
});
