import { describe, expect, it, vi } from "vitest";
import { processPushNotificationJob, type PushDatabaseDependency } from "./push-worker.js";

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
});
