import { hasRole, type WorkspaceRole } from "./index.js";

export type ChannelAction = "read" | "post" | "manage";

export interface ChannelAccessContext {
  userId: string;
  workspaceRole: WorkspaceRole;
}

export interface ChannelAccessResult {
  allowed: boolean;
  reason?: "NOT_FOUND" | "FORBIDDEN" | "NOT_CHANNEL_MEMBER" | "CHANNEL_ARCHIVED";
}

export interface ChannelRecord {
  id: string;
  workspaceId: string;
  type: "public" | "private" | "dm";
  createdBy: string;
  archivedAt: Date | string | null;
}

export interface ChannelAccessDatabase {
  query: (
    sql: string,
    params?: unknown[],
  ) => Promise<{ rows: unknown[]; rowCount?: number | null }>;
}

/**
 * Pure authorization evaluation logic for channel actions.
 */
export function evaluateChannelAccess(
  channel: ChannelRecord | null | undefined,
  isMember: boolean,
  context: ChannelAccessContext,
  action: ChannelAction,
): ChannelAccessResult {
  // If channel does not exist in the tenant: return NOT_FOUND (404)
  if (!channel) {
    return { allowed: false, reason: "NOT_FOUND" };
  }

  // Private channels and DMs require channel membership.
  // If not a member, return NOT_FOUND (404, never 403) so existence is not leaked.
  if ((channel.type === "private" || channel.type === "dm") && !isMember) {
    return { allowed: false, reason: "NOT_FOUND" };
  }

  switch (action) {
    case "read": {
      // Public channels: any active workspace member can read.
      // Private/DM channels: member check passed above.
      // Archived channels: read is allowed.
      return { allowed: true };
    }

    case "post": {
      // Archived channels: post is strictly denied.
      if (channel.archivedAt !== null && channel.archivedAt !== undefined) {
        return { allowed: false, reason: "CHANNEL_ARCHIVED" };
      }

      // Public channels: post requires channel membership (join first).
      if (!isMember) {
        return { allowed: false, reason: "NOT_CHANNEL_MEMBER" };
      }

      // Member of active public/private/DM channel: post allowed.
      return { allowed: true };
    }

    case "manage": {
      // Manage: workspace admin+ OR channel creator.
      const isCreator = channel.createdBy === context.userId;
      const isAdminOrHigher = hasRole(context.workspaceRole, "admin");

      if (isCreator || isAdminOrHigher) {
        return { allowed: true };
      }

      return { allowed: false, reason: "FORBIDDEN" };
    }

    default: {
      return { allowed: false, reason: "FORBIDDEN" };
    }
  }
}

/**
 * canAccessChannel SEAM: the ONLY place channel permission logic lives.
 * Queries channel and membership under active tenant context, then evaluates access.
 */
export async function canAccessChannel(
  db: ChannelAccessDatabase,
  context: ChannelAccessContext,
  channelId: string,
  action: ChannelAction,
): Promise<ChannelAccessResult> {
  const res = await db.query(
    `SELECT 
       c.id,
       c.workspace_id AS "workspaceId",
       c.type,
       c.created_by AS "createdBy",
       c.archived_at AS "archivedAt",
       (cm.user_id IS NOT NULL) AS "isMember"
     FROM channels c
     LEFT JOIN channel_members cm 
       ON cm.channel_id = c.id 
      AND cm.user_id = $2
     WHERE c.id = $1`,
    [channelId, context.userId],
  );

  const row = res.rows[0] as (ChannelRecord & { isMember: boolean }) | undefined;

  if (!row) {
    return { allowed: false, reason: "NOT_FOUND" };
  }

  const channel: ChannelRecord = {
    id: row.id,
    workspaceId: row.workspaceId,
    type: row.type,
    createdBy: row.createdBy,
    archivedAt: row.archivedAt,
  };

  return evaluateChannelAccess(channel, Boolean(row.isMember), context, action);
}
