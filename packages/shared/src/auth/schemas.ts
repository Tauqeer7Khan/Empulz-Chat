import { z } from "zod";
import { workspaceInviteJobSchema } from "../workspaces/schemas.js";

function hasControlCharacters(str: string): boolean {
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if ((code >= 0 && code <= 31) || (code >= 127 && code <= 159)) {
      return true;
    }
  }
  return false;
}

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254, "Email cannot exceed 254 characters")
  .email("Invalid email address");

export const displayNameSchema = z
  .string()
  .trim()
  .min(1, "Display name cannot be empty")
  .max(80, "Display name cannot exceed 80 characters")
  .refine((val) => !hasControlCharacters(val), {
    message: "Display name cannot contain control characters",
  });

export const avatarUrlSchema = z
  .string()
  .max(2048, "avatarUrl cannot exceed 2048 characters")
  .refine(
    (val) => {
      try {
        const u = new URL(val);
        return u.protocol === "https:";
      } catch {
        return false;
      }
    },
    { message: "avatarUrl must be a valid https URL" },
  )
  .nullable();

export const passwordSchema = z
  .string()
  .min(10, "Password must be at least 10 characters")
  .max(128, "Password must be at most 128 characters");

export const signupSchema = z
  .object({
    email: emailSchema,
    password: passwordSchema,
    displayName: displayNameSchema,
    turnstileToken: z.string().min(1).max(4096).optional(),
  })
  .strict();

export type SignupInput = z.infer<typeof signupSchema>;

export const loginSchema = z
  .object({
    email: emailSchema,
    password: z.string().min(1, "Password is required").max(128),
    turnstileToken: z.string().min(1).max(4096).optional(),
  })
  .strict();

export type LoginInput = z.infer<typeof loginSchema>;

export const updateMeSchema = z
  .object({
    displayName: displayNameSchema.optional(),
    avatarUrl: avatarUrlSchema.optional(),
  })
  .strict()
  .refine((data) => data.displayName !== undefined || data.avatarUrl !== undefined, {
    message: "At least one field must be provided",
  });

export type UpdateMeInput = z.infer<typeof updateMeSchema>;

export const verifyEmailRequestSchema = z
  .object({
    email: emailSchema.optional(),
  })
  .strict();

export type VerifyEmailRequestInput = z.infer<typeof verifyEmailRequestSchema>;

export const verifyEmailConfirmSchema = z
  .object({
    token: z
      .string()
      .trim()
      .min(16, "Verification token is invalid")
      .max(128, "Verification token is invalid"),
  })
  .strict();

export type VerifyEmailConfirmInput = z.infer<typeof verifyEmailConfirmSchema>;

export const EMAIL_DELIVERY_QUEUE_NAME = "email_delivery" as const;

export const verifyEmailJobSchema = z
  .object({
    type: z.literal("verify_email"),
    email: emailSchema,
    displayName: z.string().min(1).max(128),
    token: z.string().min(16).max(128),
    verificationUrl: z.string().url(),
  })
  .strict();

export type VerifyEmailJobPayload = z.infer<typeof verifyEmailJobSchema>;

export const forgotPasswordRequestSchema = z
  .object({
    email: emailSchema,
  })
  .strict();

export type ForgotPasswordRequestInput = z.infer<typeof forgotPasswordRequestSchema>;

export const resetPasswordConfirmSchema = z
  .object({
    token: z.string().trim().min(16, "Reset token is invalid").max(128, "Reset token is invalid"),
    newPassword: passwordSchema,
  })
  .strict();

export type ResetPasswordConfirmInput = z.infer<typeof resetPasswordConfirmSchema>;

export const resetPasswordJobSchema = z
  .object({
    type: z.literal("reset_password"),
    email: emailSchema,
    displayName: z.string().min(1).max(128),
    token: z.string().min(16).max(128),
    resetUrl: z.string().url(),
  })
  .strict();

export type ResetPasswordJobPayload = z.infer<typeof resetPasswordJobSchema>;

export const emailDeliveryJobSchema = z.discriminatedUnion("type", [
  verifyEmailJobSchema,
  resetPasswordJobSchema,
  workspaceInviteJobSchema,
]);

export type EmailDeliveryJobPayload = z.infer<typeof emailDeliveryJobSchema>;

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, "Current password is required").max(128),
    newPassword: passwordSchema,
    revokeOtherSessions: z.boolean().optional().default(true),
  })
  .strict()
  .refine((data) => data.currentPassword !== data.newPassword, {
    message: "New password must be different from current password",
    path: ["newPassword"],
  });

export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;

export const auditLogQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(50),
    before: z
      .string()
      .uuid()
      .or(z.iso.datetime({ offset: true }))
      .optional(),
    action: z.string().trim().min(1).max(100).optional(),
    actorId: z.string().uuid().optional(),
  })
  .strict();

export type AuditLogQueryInput = z.infer<typeof auditLogQuerySchema>;

export const DATA_EXPORT_QUEUE_NAME = "data_export" as const;

export const dataExportJobStatusEnum = z.enum(["pending", "processing", "completed", "failed"]);
export type DataExportJobStatus = z.infer<typeof dataExportJobStatusEnum>;

export const dataExportJobPayloadSchema = z
  .object({
    jobId: z.string().uuid(),
    userId: z.string().uuid(),
  })
  .strict();

export type DataExportJobPayload = z.infer<typeof dataExportJobPayloadSchema>;

export const deleteAccountSchema = z
  .object({
    currentPassword: z.string().min(1, "Current password is required").max(128),
  })
  .strict();

export type DeleteAccountInput = z.infer<typeof deleteAccountSchema>;

export const cancelDeletionSchema = z
  .object({
    email: emailSchema,
    password: z.string().min(1, "Password is required").max(128),
  })
  .strict();

export type CancelDeletionInput = z.infer<typeof cancelDeletionSchema>;

export const mfaTotpEnableSchema = z
  .object({
    code: z
      .string()
      .trim()
      .regex(/^\d{6}$/, "Verification code must be 6 digits"),
  })
  .strict();

export const mfaTotpDisableSchema = z
  .object({
    password: z.string().min(1, "Password is required").max(128),
    code: z.string().trim().min(6, "Verification code is required").max(20),
  })
  .strict();

export const mfaVerifySchema = z
  .object({
    mfaTicket: z.string().min(10, "Invalid MFA ticket"),
    code: z.string().trim().min(6, "Verification code is required").max(20),
    isRecoveryCode: z.boolean().optional().default(false),
  })
  .strict();

export const passkeyRegisterVerifySchema = z
  .object({
    response: z.record(z.string(), z.unknown()),
    name: z.string().trim().min(1).max(64).optional(),
  })
  .strict();

export const passkeyAuthOptionsSchema = z
  .object({
    email: emailSchema.optional(),
  })
  .strict();

export const passkeyAuthVerifySchema = z
  .object({
    response: z.record(z.string(), z.unknown()),
  })
  .strict();
