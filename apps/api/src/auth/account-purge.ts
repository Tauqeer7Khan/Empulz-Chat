import type { Pool } from "pg";
import { withTenantContext } from "../security/rls-context.js";

/**
 * Permanently anonymizes accounts whose 30-day deletion grace period has expired.
 */
export async function purgeExpiredDeletedAccounts(pool: Pool): Promise<{ purgedCount: number }> {
  const candidatesRes = await pool.query<{ id: string }>(
    `SELECT id
     FROM users
     WHERE deleted_at IS NOT NULL
       AND email NOT LIKE 'deleted-%@anonymized.local'`,
  );

  let purgedCount = 0;

  for (const candidate of candidatesRes.rows) {
    const userId = candidate.id;

    const shouldPurge = await withTenantContext(pool, { userId }, async (_tx, client) => {
      const reqRes = await client.query<{ id: string }>(
        `SELECT id
         FROM account_deletion_requests
         WHERE user_id = $1
           AND status = 'pending'
           AND scheduled_purge_at <= now()
         LIMIT 1`,
        [userId],
      );
      return reqRes.rows.length > 0;
    });

    if (!shouldPurge) {
      continue;
    }

    const membershipRes = await withTenantContext(pool, { userId }, async (_tx, client) =>
      client.query<{ workspace_id: string }>(
        `SELECT workspace_id FROM workspace_members WHERE user_id = $1`,
        [userId],
      ),
    );

    for (const row of membershipRes.rows) {
      await withTenantContext(
        pool,
        { workspaceId: row.workspace_id, userId },
        async (_tx, client) => {
          await client.query(
            `DELETE FROM channel_members WHERE workspace_id = $1 AND user_id = $2`,
            [row.workspace_id, userId],
          );
          await client.query(
            `DELETE FROM workspace_members WHERE workspace_id = $1 AND user_id = $2`,
            [row.workspace_id, userId],
          );
        },
      );
    }

    await withTenantContext(pool, { userId }, async (_tx, client) => {
      await client.query(`DELETE FROM passkey_credentials WHERE user_id = $1`, [userId]);
      await client.query(
        `UPDATE account_deletion_requests
         SET status = 'completed'
         WHERE user_id = $1 AND status = 'pending'`,
        [userId],
      );
    });

    await pool.query(
      `UPDATE sessions
       SET revoked_at = COALESCE(revoked_at, now())
       WHERE user_id = $1`,
      [userId],
    );

    const anonymizedEmail = `deleted-${userId}@anonymized.local`;
    await pool.query(
      `UPDATE users
       SET display_name = 'Deleted User',
           email = $1,
           avatar_url = NULL,
           password_hash = NULL,
           totp_enabled = false,
           deleted_at = COALESCE(deleted_at, now())
       WHERE id = $2`,
      [anonymizedEmail, userId],
    );

    purgedCount += 1;
  }

  return { purgedCount };
}
