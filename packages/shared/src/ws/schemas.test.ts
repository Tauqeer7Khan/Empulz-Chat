import { describe, it, expect } from "vitest";
import { wsClientFrameSchema, WS_PROTOCOL_VERSION } from "./schemas.js";

describe("WebSocket Protocol Schemas", () => {
  it("accepts valid client frames with or without v:1", () => {
    const wsId = "01936b8e-7c00-7000-8000-000000000001";
    expect(wsClientFrameSchema.parse({ type: "auth", ticket: "abc" })).toEqual({
      type: "auth",
      ticket: "abc",
    });
    expect(
      wsClientFrameSchema.parse({ v: WS_PROTOCOL_VERSION, type: "subscribe", workspaceId: wsId }),
    ).toEqual({
      v: 1,
      type: "subscribe",
      workspaceId: wsId,
    });
    expect(wsClientFrameSchema.parse({ type: "unsubscribe", workspaceId: wsId })).toEqual({
      type: "unsubscribe",
      workspaceId: wsId,
    });
    expect(wsClientFrameSchema.parse({ type: "ping" })).toEqual({ type: "ping" });
    expect(
      wsClientFrameSchema.parse({
        type: "typing",
        workspaceId: wsId,
        channelId: "01936b8e-7c00-7000-8000-000000000002",
      }),
    ).toEqual({
      type: "typing",
      workspaceId: wsId,
      channelId: "01936b8e-7c00-7000-8000-000000000002",
    });
  });

  it("rejects extra fields, unknown types, bad version, empty ticket, and non-UUID workspaceId", () => {
    expect(
      wsClientFrameSchema.safeParse({ type: "auth", ticket: "abc", extra: true }).success,
    ).toBe(false);
    expect(wsClientFrameSchema.safeParse({ type: "auth", ticket: "" }).success).toBe(false);
    expect(wsClientFrameSchema.safeParse({ type: "ping", v: 2 }).success).toBe(false);
    expect(
      wsClientFrameSchema.safeParse({ type: "subscribe", workspaceId: "not-a-uuid" }).success,
    ).toBe(false);
    expect(
      wsClientFrameSchema.safeParse({
        type: "typing",
        workspaceId: "01936b8e-7c00-7000-8000-000000000001",
        channelId: "not-a-uuid",
      }).success,
    ).toBe(false);
    expect(
      wsClientFrameSchema.safeParse({
        type: "typing",
        workspaceId: "01936b8e-7c00-7000-8000-000000000001",
        channelId: "01936b8e-7c00-7000-8000-000000000002",
        extra: true,
      }).success,
    ).toBe(false);
    expect(wsClientFrameSchema.safeParse({ type: "unknown" }).success).toBe(false);
  });
});
