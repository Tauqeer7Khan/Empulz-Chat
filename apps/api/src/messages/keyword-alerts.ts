import type { Pool } from "pg";
import type { WorkspaceRole } from "@empulz/shared";
import type { ValkeyDependency } from "../app.js";
import { canAccessChannel } from "../authz/index.js";
import { isUserInQuietHours } from "../authz/quiet-hours.js";
import { CTRL_USER_CHANNEL, publishControlEvent, type EventLogger } from "../realtime/events.js";
import { withTenantContext } from "../security/rls-context.js";

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function keywordMatchesText(plainText: string, keyword: string, isCaseSensitive: boolean): boolean {
  const trimmed = keyword.trim();
  if (!trimmed || !plainText) return false;

  const escaped = escapeRegExp(trimmed);
  const startsWithWord = /^\w/.test(trimmed);
  const endsWithWord = /\w$/.test(trimmed);
  const pattern = `${startsWithWord ? "\\b" : ""}${escaped}${endsWithWord ? "\\b" : ""}`;
  const regex = new RegExp(pattern, isCaseSensitive ? "" : "i");
  return regex.test(plainText);
}

export interface KeywordMatchParams {
  pool: Pool;
  valkey: ValkeyDependency;
  workspaceId: string;
  channelId: string;
  senderId: string;
  messageId: string;
  plainText: string;
  logger?: EventLogger;
}

export async function matchMessageKeywords(
  params: KeywordMatchParams,
): Promise<Array<{ userId: string; keyword: string }>> {
  const { pool, valkey, workspaceId, channelId, senderId, messageId, plainText, logger } = params;
  if (!plainText.trim()) return [];

  // 1. Load workspace keyword alerts & filter authorized recipients
  const authorizedMatches = await withTenantContext(
    pool,
    { workspaceId, userId: senderId },
    async (_tx, client) => {
      const alertsRes = await client.query<{
        id: string;
        user_id: string;
        keyword: string;
        is_case_sensitive: boolean;
      }>(`SELECT id, user_id, keyword, is_case_sensitive FROM find_workspace_keyword_alerts($1)`, [
        workspaceId,
      ]);

      if (alertsRes.rows.length === 0) return [];

      // Pick first matching keyword per distinct recipient (excluding sender)
      const matchedByUser = new Map<string, string>();
      for (const row of alertsRes.rows) {
        if (row.user_id === senderId) continue;
        if (matchedByUser.has(row.user_id)) continue;
        if (keywordMatchesText(plainText, row.keyword, row.is_case_sensitive)) {
          matchedByUser.set(row.user_id, row.keyword);
        }
      }

      if (matchedByUser.size === 0) return [];

      const candidateIds = Array.from(matchedByUser.keys());
      const rolesRes = await client.query<{ user_id: string; role: WorkspaceRole }>(
        `SELECT user_id, role
         FROM workspace_members
         WHERE workspace_id = $1 AND user_id = ANY($2::uuid[])`,
        [workspaceId, candidateIds],
      );
      const roleMap = new Map<string, WorkspaceRole>();
      for (const r of rolesRes.rows) {
        roleMap.set(r.user_id, r.role);
      }

      const verified: Array<{ userId: string; keyword: string }> = [];
      for (const [targetUserId, keyword] of matchedByUser.entries()) {
        const memberRole = roleMap.get(targetUserId);
        if (!memberRole) continue;
        const access = await canAccessChannel(
          client,
          { userId: targetUserId, workspaceRole: memberRole },
          channelId,
          "read",
        );
        if (access.allowed) {
          verified.push({ userId: targetUserId, keyword });
        }
      }

      return verified;
    },
  );

  if (authorizedMatches.length === 0) return [];

  // 2. Persist in-app notifications (per recipient RLS context) and emit WS alert
  for (const match of authorizedMatches) {
    const inQuietHours = await isUserInQuietHours(pool, match.userId);

    await withTenantContext(pool, { workspaceId, userId: match.userId }, async (_tx, client) => {
      await client.query(
        `INSERT INTO notifications (user_id, workspace_id, channel_id, message_id, reason, metadata)
         VALUES ($1, $2, $3, $4, 'keyword_alert', $5::jsonb)`,
        [
          match.userId,
          workspaceId,
          channelId,
          messageId,
          JSON.stringify({
            keyword: match.keyword,
            messageId,
            channelId,
            silent: inQuietHours,
          }),
        ],
      );
    });

    await publishControlEvent(
      valkey,
      CTRL_USER_CHANNEL,
      {
        type: "notification.keyword_alert",
        workspaceId,
        userId: match.userId,
        channelId,
        messageId,
        keyword: match.keyword,
        silent: inQuietHours,
      },
      logger,
    );
  }

  return authorizedMatches;
}
