import crypto from "node:crypto";
import { describe, it, expect, vi } from "vitest";
import { Worker } from "bullmq";
import { GOOGLE_CALENDAR_SYNC_QUEUE_NAME } from "@empulz/shared";
import { encryptOAuthToken } from "../../api/src/crypto/token-crypto.js";
import { syncMemberGoogleCalendar } from "@empulz/api/integrations";
import { createGoogleCalendarSyncWorker } from "./worker.js";

describe("Google Calendar Sync Worker (DC-6a)", () => {
  const workspaceId = "019672f2-1f8e-7000-8000-000000000001";
  const userId = "019672f2-1f8e-7000-8000-000000000002";
  const encryptionKey = crypto.randomBytes(32).toString("base64");
  const encryptedAccessToken = encryptOAuthToken("ya29.valid_token", encryptionKey, {
    workspaceId,
    userId,
    provider: "google_calendar",
  });

  function createFakePool(memberRow: Record<string, unknown>, onUpdate?: (sql: string) => void) {
    const fakeClient = {
      query: vi.fn(async (sql: string) => {
        if (
          sql.includes("set_config") ||
          sql === "BEGIN" ||
          sql === "COMMIT" ||
          sql === "ROLLBACK"
        ) {
          return { rows: [], rowCount: 0 };
        }
        if (sql.includes("FROM workspace_members")) {
          return { rows: [memberRow], rowCount: 1 };
        }
        if (sql.includes("FROM oauth_connections")) {
          return {
            rows: [
              {
                access_token_ciphertext: encryptedAccessToken,
                refresh_token_ciphertext: null,
                token_expires_at: new Date(Date.now() + 3600_000),
              },
            ],
            rowCount: 1,
          };
        }
        if (sql.includes("UPDATE workspace_members")) {
          onUpdate?.(sql);
          if (sql.includes("SET custom_status_text = NULL")) {
            return { rows: [{ user_id: userId }], rowCount: 1 };
          }
          return {
            rows: [
              {
                custom_status_text: "In a meeting",
                custom_status_emoji: "📅",
                custom_status_expires_at: new Date("2026-11-28T11:30:00.000Z"),
              },
            ],
            rowCount: 1,
          };
        }
        return { rows: [], rowCount: 0 };
      }),
      release: vi.fn(),
    };

    return {
      connect: vi.fn(async () => fakeClient),
    };
  }

  it("creates BullMQ Worker bound to google-calendar-sync queue", async () => {
    const fakeConnection = {
      status: "wait",
      options: { maxRetriesPerRequest: null },
      on: () => fakeConnection,
      once: () => fakeConnection,
      removeListener: () => fakeConnection,
      disconnect: () => undefined,
      quit: async () => "OK",
    };

    const worker = createGoogleCalendarSyncWorker({
      db: {} as never,
      valkey: { publish: async () => 1 },
      connection: fakeConnection as never,
      autorun: false,
    });

    expect(worker).toBeInstanceOf(Worker);
    expect(worker.name).toBe(GOOGLE_CALENDAR_SYNC_QUEUE_NAME);
    await worker.close(true);
  });

  it("sets 'In a meeting' when FreeBusy reports a busy interval and publishes member.status_updated", async () => {
    const updates: string[] = [];
    const pool = createFakePool(
      {
        custom_status_text: null,
        custom_status_emoji: null,
        custom_status_source: "manual",
        custom_status_expires_at: null,
        calendar_sync_enabled: true,
      },
      (sql) => updates.push(sql),
    );
    const published: Array<{ channel: string; payload: Record<string, unknown> }> = [];

    const outcome = await syncMemberGoogleCalendar(
      { workspaceId, userId },
      {
        db: pool as never,
        valkey: {
          ping: async () => "PONG",
          publish: async (channel, msg) => {
            published.push({ channel, payload: JSON.parse(msg) });
            return 1;
          },
        },
        encryptionKey,
        now: () => Date.parse("2026-11-28T11:00:00.000Z"),
        fetchImpl: (async () =>
          new Response(
            JSON.stringify({
              calendars: {
                primary: {
                  busy: [
                    {
                      start: "2026-11-28T11:00:00.000Z",
                      end: "2026-11-28T11:30:00.000Z",
                    },
                  ],
                },
              },
            }),
            { status: 200 },
          )) as unknown as typeof fetch,
      },
    );

    expect(outcome).toEqual({ action: "set_busy" });
    expect(updates).toHaveLength(1);
    expect(published).toHaveLength(1);
    expect(published[0]?.payload).toMatchObject({
      type: "member.status_updated",
      workspaceId,
      data: {
        userId,
        customStatusText: "In a meeting",
        customStatusEmoji: "📅",
      },
    });
  });

  it("does NOT overwrite an active manual status", async () => {
    const updates: string[] = [];
    const fetchSpy = vi.fn();
    const pool = createFakePool(
      {
        custom_status_text: "Deep focus",
        custom_status_emoji: "🎧",
        custom_status_source: "manual",
        custom_status_expires_at: null,
        calendar_sync_enabled: true,
      },
      (sql) => updates.push(sql),
    );

    const outcome = await syncMemberGoogleCalendar(
      { workspaceId, userId },
      {
        db: pool as never,
        valkey: { ping: async () => "PONG", publish: async () => 0 },
        encryptionKey,
        fetchImpl: fetchSpy as unknown as typeof fetch,
      },
    );

    expect(outcome).toEqual({ action: "preserved_manual" });
    expect(updates).toHaveLength(0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("clears calendar-set status when meeting ends and publishes null status", async () => {
    const updates: string[] = [];
    const published: Array<Record<string, unknown>> = [];
    const pool = createFakePool(
      {
        custom_status_text: "In a meeting",
        custom_status_emoji: "📅",
        custom_status_source: "calendar",
        custom_status_expires_at: new Date("2026-11-28T11:30:00.000Z"),
        calendar_sync_enabled: true,
      },
      (sql) => updates.push(sql),
    );

    const outcome = await syncMemberGoogleCalendar(
      { workspaceId, userId },
      {
        db: pool as never,
        valkey: {
          ping: async () => "PONG",
          publish: async (_ch, msg) => {
            published.push(JSON.parse(msg));
            return 1;
          },
        },
        encryptionKey,
        now: () => Date.parse("2026-11-28T11:35:00.000Z"),
        fetchImpl: (async () =>
          new Response(JSON.stringify({ calendars: { primary: { busy: [] } } }), {
            status: 200,
          })) as unknown as typeof fetch,
      },
    );

    expect(outcome).toEqual({ action: "cleared" });
    expect(updates).toHaveLength(1);
    expect(published[0]).toMatchObject({
      type: "member.status_updated",
      workspaceId,
      data: {
        userId,
        customStatusText: null,
        customStatusEmoji: null,
        customStatusExpiresAt: null,
      },
    });
  });
});
