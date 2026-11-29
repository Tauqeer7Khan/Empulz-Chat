import { describe, expect, it } from "vitest";
import {
  DEV_VAPID_PRIVATE_KEY,
  DEV_VAPID_PUBLIC_KEY,
  DEV_VAPID_SUBJECT,
  pushNotificationJobSchema,
  pushSubscriptionSchema,
  pushUnsubscribeSchema,
  vapidConfigSchema,
} from "./schemas";

describe("push notification schemas (Phase 4.1)", () => {
  it("defaults VAPID config to safe dev keypair when unset or blank", () => {
    const parsed = vapidConfigSchema.parse({});
    expect(parsed.VAPID_PUBLIC_KEY).toBe(DEV_VAPID_PUBLIC_KEY);
    expect(parsed.VAPID_PRIVATE_KEY).toBe(DEV_VAPID_PRIVATE_KEY);
    expect(parsed.VAPID_SUBJECT).toBe(DEV_VAPID_SUBJECT);

    const blank = vapidConfigSchema.parse({
      VAPID_PUBLIC_KEY: "  ",
      VAPID_PRIVATE_KEY: "",
      VAPID_SUBJECT: "",
    });
    expect(blank.VAPID_PUBLIC_KEY).toBe(DEV_VAPID_PUBLIC_KEY);
    expect(blank.VAPID_PRIVATE_KEY).toBe(DEV_VAPID_PRIVATE_KEY);
    expect(blank.VAPID_SUBJECT).toBe(DEV_VAPID_SUBJECT);
  });

  it("validates pushSubscriptionSchema and pushUnsubscribeSchema", () => {
    const sub = pushSubscriptionSchema.parse({
      endpoint: "https://push.example.com/sub/abc",
      keys: { p256dh: "p256dh-key", auth: "auth-key" },
      userAgent: "Mozilla/5.0",
    });
    expect(sub.endpoint).toBe("https://push.example.com/sub/abc");

    expect(() =>
      pushSubscriptionSchema.parse({
        endpoint: "not-a-url",
        keys: { p256dh: "k", auth: "a" },
      }),
    ).toThrow();

    expect(
      pushUnsubscribeSchema.parse({ endpoint: "https://push.example.com/sub/abc" }).endpoint,
    ).toBe("https://push.example.com/sub/abc");
  });

  it("validates pushNotificationJobSchema", () => {
    const job = pushNotificationJobSchema.parse({
      type: "send_push",
      userId: "01936b8e-7c00-7000-8000-000000000010",
      title: "Alice in #general",
      body: "Hey @Bob check this out",
      data: { url: "/w/1/c/2", workspaceId: "1", channelId: "2" },
    });
    expect(job.type).toBe("send_push");
    expect(job.data?.url).toBe("/w/1/c/2");
  });
});
