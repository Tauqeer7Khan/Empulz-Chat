import { z } from "zod";

export const roleNameSchema = z
  .string()
  .trim()
  .min(1, "Role name is required")
  .max(64, "Role name cannot exceed 64 characters");

export const roleColorSchema = z
  .string()
  .trim()
  .regex(/^#[0-9a-fA-F]{6}$/, "Color must be a 6-digit hex code (e.g. #6366f1)");

export const createRoleSchema = z
  .object({
    name: roleNameSchema,
    color: roleColorSchema.optional().default("#6366f1"),
    isMentionable: z.boolean().optional().default(false),
    permissionsBitwise: z
      .string()
      .trim()
      .regex(/^(0|[1-9]\d*|0x[0-9a-fA-F]+)$/)
      .optional(),
  })
  .strict();

export type CreateRoleInput = z.infer<typeof createRoleSchema>;

export const roleDtoSchema = z.object({
  id: z.string().uuid(),
  workspaceId: z.string().uuid(),
  name: z.string(),
  color: z.string(),
  isMentionable: z.boolean(),
  permissionsBitwise: z.string().optional(),
  createdAt: z.string(),
});

export type RoleDto = z.infer<typeof roleDtoSchema>;

export const roleRequestStatusEnum = z.enum(["pending", "approved", "rejected"]);
export type RoleRequestStatus = z.infer<typeof roleRequestStatusEnum>;

export const createRoleRequestSchema = z
  .object({
    roleId: z.string().uuid("Invalid role ID"),
    reason: z.string().trim().max(500, "Reason cannot exceed 500 characters").optional(),
  })
  .strict();

export type CreateRoleRequestInput = z.infer<typeof createRoleRequestSchema>;

export const reviewRoleRequestSchema = z
  .object({
    action: z.enum(["approve", "reject"]),
    reason: z.string().trim().max(500, "Reason cannot exceed 500 characters").optional(),
  })
  .strict();

export type ReviewRoleRequestInput = z.infer<typeof reviewRoleRequestSchema>;

export const roleRequestDtoSchema = z.object({
  id: z.string().uuid(),
  workspaceId: z.string().uuid(),
  userId: z.string().uuid(),
  userDisplayName: z.string(),
  userEmail: z.string(),
  roleId: z.string().uuid(),
  roleName: z.string(),
  roleColor: z.string(),
  status: roleRequestStatusEnum,
  reason: z.string().nullable(),
  reviewedBy: z.string().uuid().nullable(),
  reviewedAt: z.string().nullable(),
  createdAt: z.string(),
});

export type RoleRequestDto = z.infer<typeof roleRequestDtoSchema>;
