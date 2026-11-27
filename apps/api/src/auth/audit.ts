import type { DatabaseDependency } from "../app.js";

export interface AccountAuditParams {
  action:
    | "auth.signup"
    | "auth.login_success"
    | "auth.login_failure"
    | "auth.logout"
    | "auth.refresh_reuse_detected";
  actorId?: string | null;
  actorType?: "user" | "system";
  metadata?: Record<string, unknown>;
  ipAddress?: string;
  userAgent?: string;
}

const REDACTED_KEYS = new Set([
  "password",
  "token",
  "refreshToken",
  "accessToken",
  "secret",
  "authorization",
  "cookie",
]);

function sanitizeMetadata(metadata?: Record<string, unknown>): Record<string, unknown> {
  if (!metadata) return {};
  const cleaned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(metadata)) {
    if (REDACTED_KEYS.has(key.toLowerCase())) {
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
