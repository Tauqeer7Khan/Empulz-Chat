import type { PoolClient } from "pg";

export interface TenantAuditParams {
  workspaceId: string;
  action:
    | "workspace.created"
    | "workspace.export_requested"
    | "invite.created"
    | "invite.revoked"
    | "invite.redeemed"
    | "workspace.invite_created"
    | "workspace.invite_accepted"
    | "workspace.member_auto_joined"
    | "workspace.guest_expired"
    | "governance.domain_rule_upserted"
    | "governance.domain_rule_deleted"
    | "governance.allowlist_added"
    | "governance.allowlist_deleted"
    | "member.guest_expiry_updated"
    | "member.removed"
    | "member.left"
    | "member.role_changed"
    | "channel.created"
    | "channel.archived"
    | "channel.unarchived"
    | "channel.joined"
    | "channel.left"
    | "channel.member_added"
    | "channel.member_removed"
    | "channel.updated"
    | "channel.frozen"
    | "channel.unfrozen"
    | "canvas.updated"
    | "category.created"
    | "category.updated"
    | "category.deleted"
    | "role.created"
    | "role.request_created"
    | "role.request_approved"
    | "role.request_rejected"
    | "message.deleted"
    | "message.pinned"
    | "message.unpinned"
    | "message.reported"
    | "moderation.report_resolved"
    | "moderation.member_timeout"
    | "moderation.member_timeout_removed"
    | "user.warned"
    | "integration.github.connected"
    | "integration.github.disconnected"
    | "integration.google_calendar.connected"
    | "integration.google_calendar.disconnected";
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

export async function recordTenantAuditLog(
  client: PoolClient,
  params: TenantAuditParams,
): Promise<void> {
  const metadata = sanitizeMetadata(params.metadata);
  await client.query(
    `INSERT INTO audit_logs (
      workspace_id,
      actor_id,
      actor_type,
      action,
      metadata,
      ip_address,
      user_agent
    ) VALUES (
      $1,
      $2,
      $3,
      $4,
      $5::jsonb,
      $6,
      $7
    )`,
    [
      params.workspaceId,
      params.actorId ?? null,
      params.actorType ?? "user",
      params.action,
      JSON.stringify(metadata),
      params.ipAddress ?? null,
      params.userAgent ?? null,
    ],
  );
}
