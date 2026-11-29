import { z } from "zod";

export const CHANNEL_TYPES = ["public", "private", "dm"] as const;
export type ChannelType = (typeof CHANNEL_TYPES)[number];

export const channelNameSchema = z
  .string()
  .trim()
  .min(1, "Channel name is required")
  .max(80, "Channel name too long")
  .regex(
    /^[a-z0-9][a-z0-9_-]{0,79}$/,
    "Channel name must start with a lowercase letter or number and contain only lowercase letters, numbers, underscores, and hyphens",
  );

export const createChannelSchema = z
  .object({
    name: channelNameSchema,
    type: z.enum(["public", "private"]),
    topic: z.string().trim().max(250, "Topic too long").nullable().optional(),
    workspaceId: z.string().optional(), // Client-supplied workspaceId must be ignored
  })
  .strict();

export const updateChannelSchema = z
  .object({
    name: channelNameSchema.optional(),
    topic: z.string().trim().max(255, "Topic too long").nullable().optional(),
    description: z.string().trim().max(1000, "Description too long").nullable().optional(),
    workspaceId: z.string().optional(), // Client-supplied workspaceId must be ignored
  })
  .strict();

export const addChannelMemberSchema = z
  .object({
    userId: z.string().uuid("Invalid user ID"),
    workspaceId: z.string().optional(), // Client-supplied workspaceId must be ignored
  })
  .strict();

export const createDmSchema = z
  .object({
    userId: z.string().uuid("Invalid user ID"),
    workspaceId: z.string().optional(), // Client-supplied workspaceId must be ignored
  })
  .strict();

export type CreateChannelInput = z.infer<typeof createChannelSchema>;
export type UpdateChannelInput = z.infer<typeof updateChannelSchema>;
export type AddChannelMemberInput = z.infer<typeof addChannelMemberSchema>;
export type CreateDmInput = z.infer<typeof createDmSchema>;
