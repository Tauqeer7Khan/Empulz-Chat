import { z } from "zod";

export const PUSH_DELIVERY_QUEUE_NAME = "push_notifications";

// Valid P-256 ECDSA VAPID keypair used strictly in development and automated test environments.
export const DEV_VAPID_PUBLIC_KEY =
  "BDz4w9HhPlVxq1AC0lK4kVPVLLMm7JyoewpIu8FHbetn6q3ypr0AZe-wj12ZYb9uQxajvya2pIp9-h29RZh2uk4";
export const DEV_VAPID_PRIVATE_KEY = "XJiLlC89we3ub89oUQHOgnyaQVMUuEwwaNQfWH3VH9Y";
export const DEV_VAPID_SUBJECT = "mailto:notifications@localhost";

function emptyStringToUndefined(val: unknown): unknown {
  return typeof val === "string" && val.trim() === "" ? undefined : val;
}

export const vapidConfigSchema = z.object({
  VAPID_PUBLIC_KEY: z.preprocess(
    emptyStringToUndefined,
    z.string().trim().min(1).default(DEV_VAPID_PUBLIC_KEY),
  ),
  VAPID_PRIVATE_KEY: z.preprocess(
    emptyStringToUndefined,
    z.string().trim().min(1).default(DEV_VAPID_PRIVATE_KEY),
  ),
  VAPID_SUBJECT: z.preprocess(
    emptyStringToUndefined,
    z.string().trim().min(1).default(DEV_VAPID_SUBJECT),
  ),
});

export type VapidConfig = z.infer<typeof vapidConfigSchema>;

export const pushSubscriptionSchema = z.object({
  endpoint: z.string().url().max(2048),
  keys: z.object({
    p256dh: z.string().min(1).max(512),
    auth: z.string().min(1).max(512),
  }),
  userAgent: z.string().max(512).optional(),
});

export type PushSubscriptionInput = z.infer<typeof pushSubscriptionSchema>;

export const pushUnsubscribeSchema = z.object({
  endpoint: z.string().url().max(2048),
});

export type PushUnsubscribeInput = z.infer<typeof pushUnsubscribeSchema>;

export const pushNotificationJobSchema = z.object({
  type: z.literal("send_push"),
  userId: z.string().uuid(),
  title: z.string().min(1).max(160),
  body: z.string().max(500),
  icon: z.string().optional(),
  data: z.record(z.string(), z.unknown()).optional(),
});

export type PushNotificationJobPayload = z.infer<typeof pushNotificationJobSchema>;
