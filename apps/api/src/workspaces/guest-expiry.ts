import type { Redis } from "ioredis";
import type { Pool } from "pg";
import { withTenantContext } from "../security/rls-context.js";
import { CTRL_MEMBERSHIP_CHANNEL, publishControlEvent } from "../realtime/events.js";
import { recordTenantAuditLog } from "./audit.js";

export interface PurgeExpiredGuestsResult {
  revokedCount: number;
}

/**
 * Revokes expired guest memberships (`guest_expires_at < now()`), removes their channel/role
 * memberships, logs `workspace.guest_expired`, and evicts active WebSocket sessions.
 */
export async function purgeExpiredGuestMemberships(
  pool: Pool,
  valkey?: Pick<Redis, "publish">,
): Promise<PurgeExpiredGuestsResult> {
  const workspacesRes = await pool.query<{ workspace_id: string }>(
    `SELECT workspace_id FROM find_workspaces_with_expired_guests()`,
  );
  let revokedCount = 0;

  for (const row of workspacesRes.rows) {
    const ws = { id: row.workspace_id };
    const expiredUsers = await withTenantContext(
      pool,
      { workspaceId: ws.id },
      async (_tx, client) => {
        const deletedRes = await client.query<{ user_id: string }>(
          `DELETE FROM workspace_members
         WHERE workspace_id = $1
           AND guest_expires_at IS NOT NULL
           AND guest_expires_at < now()
         RETURNING user_id`,
          [ws.id],
        );
        if (deletedRes.rows.length === 0) return [] as string[];

        const userIds = deletedRes.rows.map((r) => r.user_id);

        await client.query(
          `DELETE FROM channel_members
         WHERE workspace_id = $1 AND user_id = ANY($2::uuid[])`,
          [ws.id, userIds],
        );

        await client.query(
          `DELETE FROM member_roles
         WHERE workspace_id = $1 AND user_id = ANY($2::uuid[])`,
          [ws.id, userIds],
        );

        for (const userId of userIds) {
          await recordTenantAuditLog(client, {
            workspaceId: ws.id,
            actorId: userId,
            actorType: "system",
            action: "workspace.guest_expired",
            metadata: { userId },
          });
        }

        return userIds;
      },
    );

    revokedCount += expiredUsers.length;

    if (valkey) {
      for (const userId of expiredUsers) {
        await publishControlEvent(valkey as Redis, CTRL_MEMBERSHIP_CHANNEL, {
          type: "member.removed",
          workspaceId: ws.id,
          userId,
        });
        await publishControlEvent(valkey as Redis, CTRL_MEMBERSHIP_CHANNEL, {
          type: "member.evicted",
          workspaceId: ws.id,
          userId,
          reason: "permissions_revoked",
        });
      }
    }
  }

  return { revokedCount };
}
