import { z } from "zod";

export const webhookNameSchema = z
  .string()
  .trim()
  .min(1, "Webhook name is required")
  .max(64, "Webhook name cannot exceed 64 characters");

export const createWebhookSchema = z
  .object({
    name: webhookNameSchema,
    channelId: z.string().uuid("Invalid channel ID"),
    avatarUrl: z.string().url("Avatar URL must be a valid URL").max(2048).nullable().optional(),
  })
  .strict();

export type CreateWebhookInput = z.infer<typeof createWebhookSchema>;

export const updateWebhookSchema = z
  .object({
    name: webhookNameSchema.optional(),
    channelId: z.string().uuid("Invalid channel ID").optional(),
    avatarUrl: z.string().url("Avatar URL must be a valid URL").max(2048).nullable().optional(),
    isActive: z.boolean().optional(),
  })
  .strict()
  .refine(
    (d) =>
      d.name !== undefined ||
      d.channelId !== undefined ||
      d.avatarUrl !== undefined ||
      d.isActive !== undefined,
    { message: "At least one field must be provided" },
  );

export type UpdateWebhookInput = z.infer<typeof updateWebhookSchema>;

export const ingestWebhookPayloadSchema = z
  .object({
    text: z
      .string()
      .trim()
      .min(1, "Message text is required")
      .max(4000, "Message text cannot exceed 4000 characters"),
    username: z.string().trim().min(1).max(64).optional(),
    avatarUrl: z.string().url().max(2048).optional(),
  })
  .strict();

export type IngestWebhookPayload = z.infer<typeof ingestWebhookPayloadSchema>;

export const webhookDtoSchema = z.object({
  id: z.string().uuid(),
  workspaceId: z.string().uuid(),
  channelId: z.string().uuid(),
  name: z.string(),
  avatarUrl: z.string().nullable(),
  tokenPrefix: z.string(),
  isActive: z.boolean(),
  lastUsedAt: z.string().nullable(),
  createdAt: z.string(),
});

export type WebhookDto = z.infer<typeof webhookDtoSchema>;

export const createdWebhookResponseSchema = z.object({
  webhook: webhookDtoSchema.extend({
    token: z.string(),
    webhookUrl: z.string(),
  }),
});

export type CreatedWebhookResponse = z.infer<typeof createdWebhookResponseSchema>;
