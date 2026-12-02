import { z } from "zod";

export const WORKSPACE_ROLES = ["owner", "admin", "member"] as const;
export type WorkspaceRole = (typeof WORKSPACE_ROLES)[number];

export const createWorkspaceSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, "Workspace name is required")
      .max(128, "Workspace name too long"),
    workspaceId: z.string().optional(), // Client-supplied workspaceId must be ignored
  })
  .strict();

export const createInviteSchema = z
  .object({
    maxUses: z.number().int().positive().nullable().optional(),
    expiresInHours: z.number().int().min(1).max(168).default(168).optional(),
    workspaceId: z.string().optional(), // Client-supplied workspaceId must be ignored
  })
  .strict();

export const createWorkspaceInviteSchema = z
  .object({
    email: z.string().trim().toLowerCase().max(254).email("Invalid email address"),
    role: z.enum(["admin", "member"]).default("member"),
    workspaceId: z.string().optional(), // Client-supplied workspaceId must be ignored
  })
  .strict();

export const workspaceInviteJobSchema = z
  .object({
    type: z.literal("workspace_invite"),
    email: z.string().trim().toLowerCase().email(),
    workspaceName: z.string().min(1).max(128),
    inviterName: z.string().min(1).max(128),
    role: z.string().min(1).max(32),
    token: z.string().min(16).max(128),
    inviteUrl: z.string().url(),
  })
  .strict();

export const redeemInviteSchema = z
  .object({
    token: z.string().trim().min(1, "Invite token is required"),
    workspaceId: z.string().optional(), // Client-supplied workspaceId must be ignored
  })
  .strict();

export const updateMemberRoleSchema = z
  .object({
    role: z.enum(WORKSPACE_ROLES),
    workspaceId: z.string().optional(), // Client-supplied workspaceId must be ignored
  })
  .strict();

export const updateMemberStatusSchema = z
  .object({
    customStatusText: z
      .string()
      .trim()
      .max(100, "Status text must be at most 100 characters")
      .nullable(),
    customStatusEmoji: z
      .string()
      .trim()
      .max(32, "Status emoji must be at most 32 characters")
      .nullable(),
    customStatusExpiresAt: z.iso.datetime({ offset: true }).nullable().optional(),
  })
  .strict();

export type CreateWorkspaceInput = z.infer<typeof createWorkspaceSchema>;
export type CreateInviteInput = z.infer<typeof createInviteSchema>;
export type CreateWorkspaceInviteInput = z.infer<typeof createWorkspaceInviteSchema>;
export type WorkspaceInviteJobPayload = z.infer<typeof workspaceInviteJobSchema>;
export type RedeemInviteInput = z.infer<typeof redeemInviteSchema>;
export type UpdateMemberRoleInput = z.infer<typeof updateMemberRoleSchema>;
export type UpdateMemberStatusInput = z.infer<typeof updateMemberStatusSchema>;

export const WORKSPACE_EXPORT_QUEUE_NAME = "workspace_export" as const;
export const PURGE_DELETED_ACCOUNTS_QUEUE_NAME = "purge_deleted_accounts" as const;

export const workspaceExportJobSchema = z
  .object({
    exportId: z.string().uuid(),
    workspaceId: z.string().uuid(),
    requesterId: z.string().uuid(),
  })
  .strict();

export type WorkspaceExportJobPayload = z.infer<typeof workspaceExportJobSchema>;

export const workspaceExportDtoSchema = z.object({
  id: z.string().uuid(),
  workspaceId: z.string().uuid(),
  requesterId: z.string().uuid(),
  status: z.enum(["pending", "processing", "completed", "failed"]),
  fileSizeBytes: z.number().int().nullable(),
  errorMessage: z.string().nullable(),
  downloadUrl: z.string().nullable(),
  expiresAt: z.string(),
  createdAt: z.string(),
});

export type WorkspaceExportDto = z.infer<typeof workspaceExportDtoSchema>;
