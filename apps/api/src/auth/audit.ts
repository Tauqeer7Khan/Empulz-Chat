import type { DatabaseDependency } from "../app.js";

export interface AccountAuditParams {
  action:
    | "auth.signup"
    | "auth.login_success"
    | "auth.login_demo" // LOGIN-DEMO (removable)
    | "auth.login_failure"
    | "auth.logout"
    | "auth.refresh_reuse_detected"
    | "auth.verify_email_requested"
    | "auth.email_verified"
    | "auth.password_reset_requested"
    | "auth.password_reset_completed"
    | "auth.password_changed"
    | "auth.session_revoked"
    | "auth.sessions_other_revoked"
    | "auth.data_export_requested"
    | "auth.account_deleted"
    | "auth.account_deletion_scheduled"
    | "auth.account_deletion_cancelled"
    | "auth.mfa_enabled"
    | "auth.mfa_disabled"
    | "auth.mfa_verified"
    | "auth.mfa_failed"
    | "auth.passkey_registered"
    | "auth.passkey_removed"
    | "auth.passkey_login";
  actorId?: string | null;
  actorType?: "user" | "system";
  metadata?: Record<string, unknown>;
  ipAddress?: string;
  userAgent?: string;
}

const FORBIDDEN_METADATA_REGEX = /password|token|hash|secret|cookie/i;

function sanitizeMetadata(metadata?: Record<string, unknown>): Record<string, unknown> {
  if (!metadata) return {};
  const cleaned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(metadata)) {
    if (FORBIDDEN_METADATA_REGEX.test(key) || FORBIDDEN_METADATA_REGEX.test(String(value))) {
      continue;
    }
    cleaned[key] = value;
  }
  return cleaned;
}

export async function recordAccountAuditLog(
  db: DatabaseDependency,
  params: AccountAuditParams,
): Promise<void> {
  const metadata = sanitizeMetadata(params.metadata);
  await db.query(
    `INSERT INTO audit_logs (
      workspace_id,
      actor_id,
      actor_type,
      action,
      metadata,
      ip_address,
      user_agent
    ) VALUES (
      NULL,
      $1,
      $2,
      $3,
      $4::jsonb,
      $5,
      $6
    )`,
    [
      params.actorId ?? null,
      params.actorType ?? (params.actorId ? "user" : "system"),
      params.action,
      JSON.stringify(metadata),
      params.ipAddress ?? null,
      params.userAgent ?? null,
    ],
  );
}
