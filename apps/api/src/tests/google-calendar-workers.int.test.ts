import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import { Redis } from "ioredis";
import {
  getTestMigrationUrl,
  getTestRuntimeUrl,
  getTestValkeyUrl,
  setupTestDatabase,
} from "../db/test-setup.js";
import { encryptOAuthToken } from "../integrations/google/crypto.js";
import {
  buildDailyAgendaSummary,
  processCalendarDailyDigests,
  processCalendarEarlyReminders,
} from "../integrations/google/calendar-workers.js";

const adminUrl = getTestMigrationUrl();
const runtimeUrl = getTestRuntimeUrl();
const testValkeyUrl = getTestValkeyUrl();

describe("Google Calendar Workers Integration Tests", () => {
  let adminClient: pg.Client;
  let appPool: pg.Pool;
  let valkey: Redis;

  beforeAll(async () => {
    await setupTestDatabase();

    adminClient = new pg.Client({ connectionString: adminUrl });
    await adminClient.connect();

    appPool = new pg.Pool({ connectionString: runtimeUrl, max: 10 });
    valkey = new Redis(testValkeyUrl);
  });

  afterAll(async () => {
    await valkey.quit();
    await appPool.end();
    await adminClient.end();
  });

  beforeEach(async () => {
    await adminClient.query(
      "TRUNCATE calendar_events_cache, user_calendar_connections, users, workspaces CASCADE",
    );
  });

  async function seedUserWithConnection(options: {
    email: string;
    remindersEnabled?: boolean;
    leadMinutes?: number;
    soundEnabled?: boolean;
    digestTime?: string;
    digestTimezone?: string;
  }) {
    const userRes = await adminClient.query<{ id: string }>(
      `INSERT INTO users (email, display_name, password_hash)
       VALUES ($1, 'Calendar Tester', 'hash')
       RETURNING id`,
      [options.email],
    );
    const userId = userRes.rows[0]!.id;

    const connRes = await adminClient.query<{ id: string }>(
      `INSERT INTO user_calendar_connections (
         user_id, google_email, encrypted_refresh_token,
         reminders_enabled, reminder_lead_minutes, reminder_sound_enabled,
         daily_digest_enabled, daily_digest_time, daily_digest_timezone
       )
       VALUES ($1, $2, $3, $4, $5, $6, true, $7, $8)
       RETURNING id`,
      [
        userId,
        options.email,
        encryptOAuthToken("mock-refresh-token"),
        options.remindersEnabled ?? true,
        options.leadMinutes ?? 60,
        options.soundEnabled ?? true,
        options.digestTime ?? "08:00",
        options.digestTimezone ?? "UTC",
      ],
    );
    return { userId, connectionId: connRes.rows[0]!.id };
  }

  it("triggers early reminders inside lead window, respects sound flag, and prevents duplicates", async () => {
    const nowMs = Date.UTC(2026, 11, 1, 10, 0, 0);

    const loudUser = await seedUserWithConnection({
      email: "loud@example.com",
      leadMinutes: 60,
      soundEnabled: true,
    });
    const silentUser = await seedUserWithConnection({
      email: "silent@example.com",
      leadMinutes: 30,
      soundEnabled: false,
    });

    // Event in 45m for loudUser (inside 60m lead window)
    await adminClient.query(
      `INSERT INTO calendar_events_cache (
         user_id, connection_id, google_event_id, summary, meeting_link, start_time, end_time
       )
       VALUES ($1, $2, 'ev-loud', 'Architecture Sync', 'https://meet.google.com/aaa-bbbb-ccc', $3, $4)`,
      [
        loudUser.userId,
        loudUser.connectionId,
        new Date(nowMs + 45 * 60_000),
        new Date(nowMs + 75 * 60_000),
      ],
    );

    // Event in 20m for silentUser (inside 30m lead window)
    await adminClient.query(
      `INSERT INTO calendar_events_cache (
         user_id, connection_id, google_event_id, summary, meeting_link, start_time, end_time
       )
       VALUES ($1, $2, 'ev-silent', 'Silent 1:1', 'https://zoom.us/j/123456', $3, $4)`,
      [
        silentUser.userId,
        silentUser.connectionId,
        new Date(nowMs + 20 * 60_000),
        new Date(nowMs + 50 * 60_000),
      ],
    );

    // Far future event (120m away) should NOT trigger
    await adminClient.query(
      `INSERT INTO calendar_events_cache (
         user_id, connection_id, google_event_id, summary, start_time, end_time
       )
       VALUES ($1, $2, 'ev-far', 'Later Meeting', $3, $4)`,
      [
        loudUser.userId,
        loudUser.connectionId,
        new Date(nowMs + 120 * 60_000),
        new Date(nowMs + 150 * 60_000),
      ],
    );

    const notifications: Array<{
      userId: string;
      summary: string;
      silent: boolean;
      message: string;
    }> = [];

    const firstRun = await processCalendarEarlyReminders(appPool, valkey, {
      now: () => nowMs,
      onNotification: (n) => notifications.push(n),
    });

    expect(firstRun.sentCount).toBe(2);
    const loudNotif = notifications.find((n) => n.userId === loudUser.userId)!;
    const silentNotif = notifications.find((n) => n.userId === silentUser.userId)!;

    expect(loudNotif.silent).toBe(false);
    expect(loudNotif.message).toContain("Architecture Sync");
    expect(loudNotif.message).toContain("[Join Meeting](https://meet.google.com/aaa-bbbb-ccc)");

    expect(silentNotif.silent).toBe(true);
    expect(silentNotif.message).toContain("Silent 1:1");

    // Second run must NOT resend already reminded events
    const secondRun = await processCalendarEarlyReminders(appPool, valkey, {
      now: () => nowMs + 60_000,
    });
    expect(secondRun.sentCount).toBe(0);
  });

  it("builds daily agenda with free/busy/lunch blocks and sends deduplicated digest", async () => {
    const agenda = buildDailyAgendaSummary(
      [
        {
          id: "1",
          summary: "Sprint Planning",
          startTime: new Date("2026-12-01T09:00:00Z"),
          endTime: new Date("2026-12-01T11:00:00Z"),
          isAllDay: false,
          meetingLink: null,
        },
        {
          id: "2",
          summary: "Client Demo Presentation",
          startTime: new Date("2026-12-01T12:00:00Z"),
          endTime: new Date("2026-12-01T13:00:00Z"),
          isAllDay: false,
          meetingLink: null,
        },
        {
          id: "3",
          summary: "Project Pitch",
          startTime: new Date("2026-12-01T16:00:00Z"),
          endTime: new Date("2026-12-01T17:00:00Z"),
          isAllDay: false,
          meetingLink: null,
        },
      ],
      { date: "2026-12-01", timezone: "UTC" },
    );

    expect(agenda.summaryText).toContain("Sprint Planning");
    expect(agenda.summaryText).toContain("Free Time (Focus Block)");
    expect(agenda.summaryText).toContain("Lunch Break");
    expect(agenda.summaryText).toContain("Project Pitch");

    const user = await seedUserWithConnection({
      email: "digest@example.com",
      digestTime: "08:00",
      digestTimezone: "UTC",
    });

    await adminClient.query(
      `INSERT INTO calendar_events_cache (
         user_id, connection_id, google_event_id, summary, start_time, end_time
       )
       VALUES ($1, $2, 'ev-digest-1', 'Morning Standup', $3, $4)`,
      [
        user.userId,
        user.connectionId,
        new Date("2026-12-01T09:00:00Z"),
        new Date("2026-12-01T09:30:00Z"),
      ],
    );

    const digests: Array<{ userId: string; summaryText: string }> = [];
    const run1 = await processCalendarDailyDigests(appPool, valkey, {
      now: () => Date.UTC(2026, 11, 1, 8, 5, 0),
      onDigest: (d) => digests.push(d),
    });
    expect(run1.sentCount).toBe(1);
    expect(digests[0]!.summaryText).toContain("Morning Standup");

    // Second run same day is deduplicated via last_digest_date
    const run2 = await processCalendarDailyDigests(appPool, valkey, {
      now: () => Date.UTC(2026, 11, 1, 8, 10, 0),
    });
    expect(run2.sentCount).toBe(0);
  });
});
