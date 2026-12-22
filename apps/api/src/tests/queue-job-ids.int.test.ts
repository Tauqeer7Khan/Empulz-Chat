import { describe, expect, it } from "vitest";
import { Queue } from "bullmq";
import { Redis } from "ioredis";
import {
  DATA_EXPORT_QUEUE_NAME,
  GOOGLE_CALENDAR_SYNC_QUEUE_NAME,
  MESSAGE_REMINDER_QUEUE_NAME,
} from "@empulz/shared";
import { createBullMqDataExportDispatcher } from "../auth/export-queue.js";
import { getTestValkeyUrl } from "../db/test-setup.js";
import { createBullMqCalendarSyncScheduler } from "../integrations/google-sync.js";
import { createBullMqReminderDispatcher } from "../messages/reminder-queue.js";

const testValkeyUrl = getTestValkeyUrl();

describe("BullMQ Custom Job ID Real-Valkey Regression Tests", () => {
  it("enqueues and cancels reminder jobs using colon-free jobId on real Valkey", async () => {
    const dispatcher = createBullMqReminderDispatcher(testValkeyUrl);
    const valkey = new Redis(testValkeyUrl);
    const reminderId = "01936c00-0000-7000-8000-000000000101";

    try {
      const jobId = await dispatcher.enqueueDelayed(
        {
          reminderId,
          workspaceId: "01936c00-0000-7000-8000-000000000102",
          userId: "01936c00-0000-7000-8000-000000000103",
          messageId: "01936c00-0000-7000-8000-000000000104",
        },
        60_000,
      );
      expect(jobId).toBe(`reminder-${reminderId}`);
      expect(jobId).not.toContain(":");

      const jobExists = await valkey.exists(`bull:${MESSAGE_REMINDER_QUEUE_NAME}:${jobId}`);
      expect(jobExists).toBe(1);

      await dispatcher.cancelJob(jobId);
      const jobExistsAfterCancel = await valkey.exists(
        `bull:${MESSAGE_REMINDER_QUEUE_NAME}:${jobId}`,
      );
      expect(jobExistsAfterCancel).toBe(0);
    } finally {
      await dispatcher.close?.();
      await valkey.quit();
    }
  });

  it("enqueues data_export jobs using colon-free jobId on real Valkey", async () => {
    const dispatcher = createBullMqDataExportDispatcher(testValkeyUrl);
    const valkey = new Redis(testValkeyUrl);
    const exportJobId = "01936c00-0000-7000-8000-000000000201";
    const expectedJobId = `data-export-${exportJobId}`;

    try {
      await dispatcher.enqueue({
        jobId: exportJobId,
        userId: "01936c00-0000-7000-8000-000000000202",
      });

      const jobExists = await valkey.exists(`bull:${DATA_EXPORT_QUEUE_NAME}:${expectedJobId}`);
      expect(jobExists).toBe(1);
    } finally {
      await dispatcher.close?.();
      await valkey.del(`bull:${DATA_EXPORT_QUEUE_NAME}:${expectedJobId}`);
      await valkey.quit();
    }
  });

  it("upserts google-calendar-sync scheduler in place when repeatEveryMs changes on real Valkey", async () => {
    const wsId = "01936c00-0000-7000-8000-000000000301";
    const userId = "01936c00-0000-7000-8000-000000000302";
    const expectedSchedulerId = `gcal-sync-${wsId}-${userId}`;
    const scheduler120 = createBullMqCalendarSyncScheduler(testValkeyUrl, {
      repeatEveryMs: 120_000,
    });
    const scheduler600 = createBullMqCalendarSyncScheduler(testValkeyUrl, {
      repeatEveryMs: 600_000,
    });
    const inspectRedis = new Redis(testValkeyUrl, { maxRetriesPerRequest: null });
    const inspectQueue = new Queue(GOOGLE_CALENDAR_SYNC_QUEUE_NAME, { connection: inspectRedis });

    try {
      await scheduler120.scheduleMemberSync(wsId, userId);
      await scheduler600.scheduleMemberSync(wsId, userId);

      const schedulers = await inspectQueue.getJobSchedulers();
      const matching = schedulers.filter((s) => s.key === expectedSchedulerId);
      expect(matching).toHaveLength(1);
      expect(Number(matching[0]?.every)).toBe(600_000);

      await scheduler600.unscheduleMemberSync(wsId, userId);
      const afterRemove = await inspectQueue.getJobSchedulers();
      expect(afterRemove.some((s) => s.key === expectedSchedulerId)).toBe(false);
    } finally {
      await scheduler120.close?.();
      await scheduler600.close?.();
      await inspectQueue.close();
      await inspectRedis.quit();
    }
  });
});
