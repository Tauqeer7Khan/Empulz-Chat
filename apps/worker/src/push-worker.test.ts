import { describe, expect, it, vi } from "vitest";
import {
  isWithinDndWindow,
  processPushNotificationJob,
  type PushDatabaseDependency,
} from "./push-worker.js";

const USER_ID = "01936b8e-7c00-7000-8000-000000000001";

describe("push-worker (Phase 4.1)", () => {
  it("delivers payload to all active subscriptions and prunes 410 Gone endpoints from PostgreSQL", async () => {
    const deletedIds: string[] = [];
    const subscriptions = [
      {
        id: "sub-active",
        endpoint: "https://push.example.com/active",
        p256dh: "pub-1",
        auth: "auth-1",
      },
      {
        id: "sub-expired",
        endpoint: "https://push.example.com/expired",
        p256dh: "pub-2",
        auth: "auth-2",
      },
    ];

    const db: PushDatabaseDependency = {
      query: async (sql, values) => {
        if (sql.trimStart().startsWith("SELECT")) {
          return { rows: subscriptions, rowCount: subscriptions.length };
        }
        if (sql.trimStart().startsWith("DELETE")) {
          deletedIds.push(String(values?.[0]));
          return { rows: [], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      },
    };

    const sendNotification = vi.fn().mockImplementation(async (sub: { endpoint: string }) => {
      if (sub.endpoint.endsWith("/expired")) {
        const err = new Error("Gone") as Error & { statusCode: number };
        err.statusCode = 410;
        throw err;
      }
      return { statusCode: 201 };
    });

    const result = await processPushNotificationJob(
      {
        type: "send_push",
        userId: USER_ID,
        title: "Alice mentioned you in #general",
        body: "Deployment finished",
        data: { url: "/w/1/c/2" },
      },
      {
        db,
        sender: { sendNotification },
      },
    );

    expect(result).toEqual({ total: 2, sent: 1, removed: 1 });
    expect(sendNotification).toHaveBeenCalledTimes(2);
    expect(deletedIds).toEqual(["sub-expired"]);

    const firstPayload = JSON.parse(sendNotification.mock.calls[0]![1] as string) as {
      title: string;
      body: string;
      data: { url: string };
    };
    expect(firstPayload).toMatchObject({
      title: "Alice mentioned you in #general",
      body: "Deployment finished",
      data: { url: "/w/1/c/2" },
    });
  });

  it("returns zero counts gracefully when user has no subscriptions", async () => {
    const db: PushDatabaseDependency = {
      query: async () => ({ rows: [], rowCount: 0 }),
    };
    const sendNotification = vi.fn();

    const result = await processPushNotificationJob(
      {
        type: "send_push",
        userId: USER_ID,
        title: "Message from Alice",
        body: "Ping",
      },
      {
        db,
        sender: { sendNotification },
      },
    );

    expect(result).toEqual({ total: 0, sent: 0, removed: 0 });
    expect(sendNotification).not.toHaveBeenCalled();
  });

  it("throws on transient delivery failures when all deliveries fail so BullMQ retries", async () => {
    const db: PushDatabaseDependency = {
      query: async () => ({
        rows: [
          {
            id: "sub-1",
            endpoint: "https://push.example.com/transient",
            p256dh: "pub-1",
            auth: "auth-1",
          },
        ],
        rowCount: 1,
      }),
    };

    const sendNotification = vi.fn().mockImplementation(async () => {
      const err = new Error("Push gateway unavailable") as Error & { statusCode: number };
      err.statusCode = 503;
      throw err;
    });

    await expect(
      processPushNotificationJob(
        {
          type: "send_push",
          userId: USER_ID,
          title: "DM",
          body: "Hello",
        },
        {
          db,
          sender: { sendNotification },
        },
      ),
    ).rejects.toThrow("Push gateway unavailable");
  });

  it("suppresses push when channel is muted or mentions_only without mention or in DND window", async () => {
    const sendNotification = vi.fn().mockResolvedValue({ statusCode: 201 });
    const now = new Date("2026-11-30T23:30:00.000Z");

    // 1. Muted channel (future muted_until)
    const mutedDb: PushDatabaseDependency = {
      query: async (sql) => {
        if (sql.includes("channel_notification_preferences")) {
          return {
            rows: [{ level: "muted", muted_until: new Date("2026-12-01T00:30:00.000Z") }],
            rowCount: 1,
          };
        }
        return { rows: [], rowCount: 0 };
      },
    };
    const mutedRes = await processPushNotificationJob(
      {
        type: "send_push",
        userId: USER_ID,
        title: "#general",
        body: "New message",
        data: { workspaceId: "ws-1", channelId: "ch-1", isMention: true },
      },
      { db: mutedDb, sender: { sendNotification }, now },
    );
    expect(mutedRes).toEqual({ sent: 0, removed: 0, total: 0 });
    expect(sendNotification).not.toHaveBeenCalled();

    // 2. mentions_only without mention
    const mentionsDb: PushDatabaseDependency = {
      query: async (sql) => {
        if (sql.includes("channel_notification_preferences")) {
          return { rows: [{ level: "mentions_only", muted_until: null }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      },
    };
    const mentionsRes = await processPushNotificationJob(
      {
        type: "send_push",
        userId: USER_ID,
        title: "#general",
        body: "Regular chatter",
        data: { workspaceId: "ws-1", channelId: "ch-1", isMention: false },
      },
      { db: mentionsDb, sender: { sendNotification }, now },
    );
    expect(mentionsRes).toEqual({ sent: 0, removed: 0, total: 0 });
    expect(sendNotification).not.toHaveBeenCalled();

    // 3. Active overnight DND schedule (22:00 - 08:00 UTC, now is 23:30 UTC)
    expect(isWithinDndWindow("22:00", "08:00", "UTC", now)).toBe(true);
    expect(isWithinDndWindow("22:00", "08:00", "UTC", new Date("2026-11-30T12:00:00.000Z"))).toBe(
      false,
    );

    const dndDb: PushDatabaseDependency = {
      query: async (sql) => {
        if (sql.includes("channel_notification_preferences")) {
          return { rows: [{ level: "all", muted_until: null }], rowCount: 1 };
        }
        if (sql.includes("user_dnd_schedules")) {
          return {
            rows: [
              {
                start_time: "22:00",
                end_time: "08:00",
                timezone: "UTC",
                is_enabled: true,
              },
            ],
            rowCount: 1,
          };
        }
        return { rows: [], rowCount: 0 };
      },
    };
    const dndRes = await processPushNotificationJob(
      {
        type: "send_push",
        userId: USER_ID,
        title: "#general",
        body: "Late night ping",
        data: { workspaceId: "ws-1", channelId: "ch-1", isMention: true },
      },
      { db: dndDb, sender: { sendNotification }, now },
    );
    expect(dndRes).toEqual({ sent: 0, removed: 0, total: 0 });
    expect(sendNotification).not.toHaveBeenCalled();
  });

  it("handles 45s delayed-push checks: skips read/deleted/non-member, sends unread, and respects muted/DND", async () => {
    const CHANNEL_ID = "01936b8e-7c00-7000-8000-000000000010";
    const WORKSPACE_ID = "01936b8e-7c00-7000-8000-000000000020";
    const MSG_ID = "01936b8e-7c00-7000-8000-000000000100";
    const NEWER_MSG_ID = "01936b8e-7c00-7000-8000-000000000200";
    const OLDER_MSG_ID = "01936b8e-7c00-7000-8000-000000000050";
    const subRow = {
      id: "sub-1",
      endpoint: "https://push.example.com/active",
      p256dh: "pub-1",
      auth: "auth-1",
    };

    const makeDb = (
      stateRow: {
        deleted_at: Date | null;
        member_user_id: string | null;
        last_read_message_id: string | null;
      } | null,
      prefRow: { level: string; muted_until: Date | null } | null = null,
    ): PushDatabaseDependency => ({
      query: async (sql) => {
        if (sql.includes("FROM messages m")) {
          return { rows: stateRow ? [stateRow] : [], rowCount: stateRow ? 1 : 0 };
        }
        if (sql.includes("channel_notification_preferences")) {
          return { rows: prefRow ? [prefRow] : [], rowCount: prefRow ? 1 : 0 };
        }
        if (sql.includes("user_dnd_schedules")) {
          return { rows: [], rowCount: 0 };
        }
        if (sql.includes("FROM push_subscriptions")) {
          return { rows: [subRow], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      },
    });

    const jobPayload = {
      type: "send_push" as const,
      userId: USER_ID,
      title: "Alice mentioned you in #general",
      body: "Ping",
      data: { workspaceId: WORKSPACE_ID, channelId: CHANNEL_ID, messageId: MSG_ID },
    };

    // 1. Read before T+45s (last_read_message_id >= messageId) -> skipped
    const sendRead = vi.fn().mockResolvedValue({ statusCode: 201 });
    expect(
      await processPushNotificationJob(jobPayload, {
        db: makeDb({
          deleted_at: null,
          member_user_id: USER_ID,
          last_read_message_id: NEWER_MSG_ID,
        }),
        sender: { sendNotification: sendRead },
      }),
    ).toEqual({ sent: 0, removed: 0, total: 0 });
    expect(sendRead).not.toHaveBeenCalled();

    // 2. Deleted message -> skipped
    const sendDeleted = vi.fn().mockResolvedValue({ statusCode: 201 });
    expect(
      await processPushNotificationJob(jobPayload, {
        db: makeDb({ deleted_at: new Date(), member_user_id: USER_ID, last_read_message_id: null }),
        sender: { sendNotification: sendDeleted },
      }),
    ).toEqual({ sent: 0, removed: 0, total: 0 });
    expect(sendDeleted).not.toHaveBeenCalled();

    // 3. No longer a channel member -> skipped
    const sendNonMember = vi.fn().mockResolvedValue({ statusCode: 201 });
    expect(
      await processPushNotificationJob(jobPayload, {
        db: makeDb({ deleted_at: null, member_user_id: null, last_read_message_id: null }),
        sender: { sendNotification: sendNonMember },
      }),
    ).toEqual({ sent: 0, removed: 0, total: 0 });
    expect(sendNonMember).not.toHaveBeenCalled();

    // 4. Unread, still a member, but channel muted -> skipped
    const sendMuted = vi.fn().mockResolvedValue({ statusCode: 201 });
    expect(
      await processPushNotificationJob(jobPayload, {
        db: makeDb(
          { deleted_at: null, member_user_id: USER_ID, last_read_message_id: OLDER_MSG_ID },
          { level: "muted", muted_until: null },
        ),
        sender: { sendNotification: sendMuted },
      }),
    ).toEqual({ sent: 0, removed: 0, total: 0 });
    expect(sendMuted).not.toHaveBeenCalled();

    // 5. Unread (last_read_message_id < messageId) -> sent
    const sendUnread = vi.fn().mockResolvedValue({ statusCode: 201 });
    expect(
      await processPushNotificationJob(jobPayload, {
        db: makeDb({
          deleted_at: null,
          member_user_id: USER_ID,
          last_read_message_id: OLDER_MSG_ID,
        }),
        sender: { sendNotification: sendUnread },
      }),
    ).toEqual({ sent: 1, removed: 0, total: 1 });
    expect(sendUnread).toHaveBeenCalledTimes(1);
  });
});
