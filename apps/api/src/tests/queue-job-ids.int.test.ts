import { describe, expect, it } from "vitest";
import { Redis } from "ioredis";
import { DATA_EXPORT_QUEUE_NAME, MESSAGE_REMINDER_QUEUE_NAME } from "@empulz/shared";
import { createBullMqDataExportDispatcher } from "../auth/export-queue.js";
import { getTestValkeyUrl } from "../db/test-setup.js";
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
});
