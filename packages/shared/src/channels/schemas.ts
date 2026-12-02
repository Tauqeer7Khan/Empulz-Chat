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

export const channelCategoryNameSchema = z
  .string()
  .trim()
  .min(1, "Category name is required")
  .max(64, "Category name cannot exceed 64 characters");

export const createChannelCategorySchema = z
  .object({
    name: channelCategoryNameSchema,
    position: z.number().int().min(0).max(10000).optional().default(0),
    isCollapsedDefault: z.boolean().optional().default(false),
  })
  .strict();

export const updateChannelCategorySchema = z
  .object({
    name: channelCategoryNameSchema.optional(),
    position: z.number().int().min(0).max(10000).optional(),
    isCollapsedDefault: z.boolean().optional(),
  })
  .strict()
  .refine(
    (data) =>
      data.name !== undefined ||
      data.position !== undefined ||
      data.isCollapsedDefault !== undefined,
    { message: "At least one field must be provided" },
  );

export const channelCategoryDtoSchema = z.object({
  id: z.string().uuid(),
  workspaceId: z.string().uuid(),
  name: z.string(),
  position: z.number().int(),
  isCollapsedDefault: z.boolean(),
  createdAt: z.string(),
});

export type CreateChannelCategoryInput = z.infer<typeof createChannelCategorySchema>;
export type UpdateChannelCategoryInput = z.infer<typeof updateChannelCategorySchema>;
export type ChannelCategoryDto = z.infer<typeof channelCategoryDtoSchema>;

export const SLOW_MODE_PRESETS = [0, 5, 10, 15, 30, 60, 300, 900, 3600] as const;

export const freezeChannelSchema = z
  .object({
    frozen: z.boolean(),
  })
  .strict();
export type FreezeChannelInput = z.infer<typeof freezeChannelSchema>;

export const reportMessageSchema = z
  .object({
    reason: z.enum(["spam", "harassment", "inappropriate", "other"]),
    details: z.string().trim().max(1000, "Details too long").optional(),
  })
  .strict();
export type ReportMessageInput = z.infer<typeof reportMessageSchema>;

export const resolveModerationReportSchema = z
  .object({
    action: z.enum(["dismiss", "delete_message", "warn_user", "delete_and_warn"]),
    warnUser: z.boolean().optional(),
    note: z.string().trim().max(1000, "Note too long").optional(),
  })
  .strict();
export type ResolveModerationReportInput = z.infer<typeof resolveModerationReportSchema>;

export const createChannelSchema = z
  .object({
    name: channelNameSchema,
    type: z.enum(["public", "private"]),
    topic: z.string().trim().max(250, "Topic too long").nullable().optional(),
    categoryId: z.string().uuid("Invalid category ID").nullable().optional(),
    isAnnouncement: z.boolean().optional(),
    isDefault: z.boolean().optional(),
    slowModeSeconds: z.number().int().min(0).max(21600).optional(),
    position: z.number().int().min(0).max(10000).optional(),
    workspaceId: z.string().optional(), // Client-supplied workspaceId must be ignored
  })
  .strict();

export const updateChannelSchema = z
  .object({
    name: channelNameSchema.optional(),
    topic: z.string().trim().max(255, "Topic too long").nullable().optional(),
    description: z.string().trim().max(1000, "Description too long").nullable().optional(),
    categoryId: z.string().uuid("Invalid category ID").nullable().optional(),
    isAnnouncement: z.boolean().optional(),
    isDefault: z.boolean().optional(),
    slowModeSeconds: z.number().int().min(0).max(21600).optional(),
    position: z.number().int().min(0).max(10000).optional(),
    workspaceId: z.string().optional(), // Client-supplied workspaceId must be ignored
  })
  .strict();

export const sharedChannelDtoSchema = z.object({
  id: z.string().uuid(),
  workspaceId: z.string().uuid(),
  type: z.enum(["public", "private", "dm"]),
  name: z.string().nullable(),
  topic: z.string().nullable(),
  description: z.string().nullable().optional(),
  categoryId: z.string().uuid().nullable().optional(),
  isAnnouncement: z.boolean().optional(),
  isDefault: z.boolean().optional(),
  isGroupDm: z.boolean().optional(),
  slowModeSeconds: z.number().int().optional(),
  isFrozen: z.boolean().optional(),
  position: z.number().int().optional(),
  archivedAt: z.string().nullable(),
  archivedBy: z.string().uuid().nullable().optional(),
  createdAt: z.string(),
  isMember: z.boolean().optional(),
  hasUnread: z.boolean().optional(),
  mentionCount: z.number().int().optional(),
});
export type SharedChannelDto = z.infer<typeof sharedChannelDtoSchema>;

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

export const createGroupDmSchema = z
  .object({
    memberIds: z
      .array(z.string().uuid("Invalid member ID"))
      .min(2, "At least 2 other members are required")
      .max(8, "Group DMs support at most 8 additional members (9 total)"),
    name: z.string().trim().min(1, "Name cannot be empty").max(64, "Name too long").optional(),
    workspaceId: z.string().optional(),
  })
  .strict();

export const addGroupDmMemberSchema = z
  .object({
    userId: z.string().uuid("Invalid user ID"),
    workspaceId: z.string().optional(),
  })
  .strict();

export const updateGroupDmSchema = z
  .object({
    name: z.string().trim().min(1, "Name is required").max(64, "Name too long"),
    workspaceId: z.string().optional(),
  })
  .strict();

export type CreateChannelInput = z.infer<typeof createChannelSchema>;
export type UpdateChannelInput = z.infer<typeof updateChannelSchema>;
export type AddChannelMemberInput = z.infer<typeof addChannelMemberSchema>;
export type CreateDmInput = z.infer<typeof createDmSchema>;
export type CreateGroupDmInput = z.infer<typeof createGroupDmSchema>;
export type AddGroupDmMemberInput = z.infer<typeof addGroupDmMemberSchema>;
export type UpdateGroupDmInput = z.infer<typeof updateGroupDmSchema>;
