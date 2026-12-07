import type { Pool } from "pg";

/**
 * Hard-deletes all ephemeral messages whose TTL (`ephemeral_expires_at`) has elapsed.
 * Uses the SECURITY DEFINER SQL function `purge_expired_ephemeral_messages()` so
 * it works cleanly under both `empulz_app` (RLS-enforced) and admin/worker roles.
 */
export async function purgeExpiredEphemeralMessages(pool: Pool): Promise<{ purgedCount: number }> {
  const res = await pool.query<{ purged_count: number }>(
    `SELECT purge_expired_ephemeral_messages() AS purged_count`,
  );
  return {
    purgedCount: Number(res.rows[0]?.purged_count ?? 0),
  };
}
