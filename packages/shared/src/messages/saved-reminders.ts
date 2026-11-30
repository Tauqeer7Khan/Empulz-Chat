import { z } from "zod";

export const MESSAGE_REMINDER_QUEUE_NAME = "message-reminder-delivery" as const;

export const messageReminderJobSchema = z
  .object({
    reminderId: z.string().uuid(),
    workspaceId: z.string().uuid(),
    userId: z.string().uuid(),
    messageId: z.string().uuid(),
  })
  .strict();

export type MessageReminderJobPayload = z.infer<typeof messageReminderJobSchema>;

export const saveMessageSchema = z
  .object({
    note: z.string().trim().max(500, "Note cannot exceed 500 characters").nullable().optional(),
  })
  .strict();

export type SaveMessageInput = z.infer<typeof saveMessageSchema>;

export const listSavedMessagesQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(50).default(20),
    cursor: z.string().uuid().optional(),
  })
  .strict();

export type ListSavedMessagesQuery = z.infer<typeof listSavedMessagesQuerySchema>;

export const createReminderSchema = z
  .object({
    dueAt: z.iso.datetime({ offset: true }).optional(),
    delaySeconds: z
      .number()
      .int()
      .min(60, "Reminder must be at least 60 seconds in the future")
      .max(31536000)
      .optional(),
  })
  .strict()
  .refine((data) => Boolean(data.dueAt) !== (data.delaySeconds !== undefined), {
    message: "Provide either dueAt or delaySeconds",
  });

export type CreateReminderInput = z.infer<typeof createReminderSchema>;

export const savedMessageDtoSchema = z.object({
  id: z.string().uuid(),
  workspaceId: z.string().uuid(),
  userId: z.string().uuid(),
  messageId: z.string().uuid(),
  note: z.string().nullable(),
  createdAt: z.string(),
  message: z.object({
    id: z.string().uuid(),
    channelId: z.string().uuid(),
    channelName: z.string().nullable(),
    channelType: z.enum(["public", "private", "dm"]),
    body: z.string().nullable(),
    createdAt: z.string(),
    author: z.object({
      id: z.string().uuid(),
      displayName: z.string(),
      avatarUrl: z.string().nullable(),
    }),
  }),
});

export type SavedMessageDto = z.infer<typeof savedMessageDtoSchema>;

export const messageReminderDtoSchema = z.object({
  id: z.string().uuid(),
  workspaceId: z.string().uuid(),
  userId: z.string().uuid(),
  messageId: z.string().uuid(),
  dueAt: z.string(),
  status: z.enum(["pending", "completed", "cancelled"]),
  bullmqJobId: z.string().nullable(),
  createdAt: z.string(),
});

export type MessageReminderDto = z.infer<typeof messageReminderDtoSchema>;
