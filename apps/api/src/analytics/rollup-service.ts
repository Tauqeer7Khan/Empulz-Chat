import type { Pool } from "pg";

export interface DailyAnalyticsRollupResult {
  targetDate: string;
  processedCount: number;
}

function getYesterdayUtcDate(): string {
  const d = new Date(Date.now() - 86_400_000);
  return d.toISOString().slice(0, 10);
}

/**
 * Triggers `compute_daily_analytics_rollup(target_date)` across all workspaces.
 * Defaults `targetDate` to yesterday (UTC `YYYY-MM-DD`).
 */
export async function runDailyAnalyticsRollup(
  pool: Pool,
  targetDate?: string,
): Promise<DailyAnalyticsRollupResult> {
  const resolvedDate = targetDate ?? getYesterdayUtcDate();
  const res = await pool.query<{ processed_count: number }>(
    `SELECT compute_daily_analytics_rollup($1::date) AS processed_count`,
    [resolvedDate],
  );
  return {
    targetDate: resolvedDate,
    processedCount: Number(res.rows[0]?.processed_count ?? 0),
  };
}
