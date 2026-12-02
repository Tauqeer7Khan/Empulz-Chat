import { z } from "zod";

const bigIntStringSchema = z
  .string()
  .trim()
  .regex(/^(0|[1-9]\d*|0x[0-9a-fA-F]+)$/, "Must be a non-negative integer or hex string");

export const upsertChannelOverwriteSchema = z
  .object({
    targetType: z.enum(["role", "user"]),
    targetId: z.string().uuid(),
    categoryId: z.string().uuid().nullable().optional(),
    allowPermissions: bigIntStringSchema.default("0"),
    denyPermissions: bigIntStringSchema.default("0"),
  })
  .strict();

export type UpsertChannelOverwriteInput = z.infer<typeof upsertChannelOverwriteSchema>;

export const channelOverwriteDtoSchema = z.object({
  id: z.string().uuid(),
  workspaceId: z.string().uuid(),
  channelId: z.string().uuid().nullable(),
  categoryId: z.string().uuid().nullable(),
  targetType: z.enum(["role", "user"]),
  targetId: z.string().uuid(),
  allowPermissions: z.string(),
  denyPermissions: z.string(),
  createdAt: z.string(),
});

export type ChannelOverwriteDto = z.infer<typeof channelOverwriteDtoSchema>;
