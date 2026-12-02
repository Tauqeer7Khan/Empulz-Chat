import {
  ALL_PERMISSIONS,
  DEFAULT_EVERYONE_PERMISSIONS,
  Permissions,
  computeChannelPermissions,
  hasPermission,
  parsePermissionBits,
  type PermissionOverwriteInput,
} from "@empulz/shared";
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
  categoryId?: string | null;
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
  if (!channel) {
    return { allowed: false, reason: "NOT_FOUND" };
  }

  if ((channel.type === "private" || channel.type === "dm") && !isMember) {
    return { allowed: false, reason: "NOT_FOUND" };
  }

  switch (action) {
    case "read": {
      return { allowed: true };
    }

    case "post": {
      if (channel.archivedAt !== null && channel.archivedAt !== undefined) {
        return { allowed: false, reason: "CHANNEL_ARCHIVED" };
      }

      if (!isMember) {
        return { allowed: false, reason: "NOT_CHANNEL_MEMBER" };
      }

      return { allowed: true };
    }

    case "manage": {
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

interface OverwriteRow {
  channel_id: string | null;
  category_id: string | null;
  target_type: "role" | "user";
  target_id: string;
  allow_permissions: string;
  deny_permissions: string;
}

interface RoleRow {
  id: string;
  name: string;
  permissions_bitwise: string;
}

export interface ResolvedChannelPermissions {
  channel: ChannelRecord;
  isMember: boolean;
  hasCustomAdministrator: boolean;
  computedBits: bigint;
}

/**
 * Resolves Discord-grade 3-tier permission bitfield for a user in a channel:
 * Base (@everyone + member roles) -> Category overwrites -> Channel overwrites.
 */
export async function resolveMemberChannelPermissions(
  db: ChannelAccessDatabase,
  context: ChannelAccessContext,
  channelId: string,
): Promise<ResolvedChannelPermissions | null> {
  const chRes = await db.query(
    `SELECT
       c.id,
       c.workspace_id AS "workspaceId",
       c.type,
       c.category_id AS "categoryId",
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

  const row = chRes.rows[0] as (ChannelRecord & { isMember: boolean }) | undefined;
  if (!row) return null;

  const [memberRolesRes, everyoneRes, overwritesRes, guestRes] = await Promise.all([
    db.query(
      `SELECT r.id, r.name, r.permissions_bitwise
       FROM member_roles mr
       INNER JOIN roles r ON r.id = mr.role_id
       WHERE mr.workspace_id = $1 AND mr.user_id = $2`,
      [row.workspaceId, context.userId],
    ),
    db.query(
      `SELECT id, name, permissions_bitwise
       FROM roles
       WHERE workspace_id = $1 AND name = '@everyone'
       LIMIT 1`,
      [row.workspaceId],
    ),
    db.query(
      `SELECT channel_id, category_id, target_type, target_id, allow_permissions, deny_permissions
       FROM channel_permission_overwrites
       WHERE workspace_id = $1
         AND (channel_id = $2 OR (channel_id IS NULL AND category_id = $3))`,
      [row.workspaceId, row.id, row.categoryId ?? null],
    ),
    db.query(
      `SELECT is_guest FROM workspace_members WHERE workspace_id = $1 AND user_id = $2 LIMIT 1`,
      [row.workspaceId, context.userId],
    ),
  ]);

  const isGuest = Boolean((guestRes.rows[0] as { is_guest?: boolean } | undefined)?.is_guest);

  const memberRoles = memberRolesRes.rows as RoleRow[];
  const everyoneRole = (everyoneRes.rows[0] as RoleRow | undefined) ?? null;
  const overwrites = overwritesRes.rows as OverwriteRow[];

  const baseRoleBits = memberRoles.map((r) => parsePermissionBits(r.permissions_bitwise));
  const hasCustomAdministrator = baseRoleBits.some(
    (bits) => (bits & Permissions.ADMINISTRATOR) !== 0n,
  );

  if (hasCustomAdministrator) {
    return {
      channel: row,
      isMember: row.isMember,
      hasCustomAdministrator: true,
      computedBits: ALL_PERMISSIONS,
    };
  }

  const everyoneRoleBits =
    everyoneRole && typeof everyoneRole.permissions_bitwise === "string"
      ? parsePermissionBits(everyoneRole.permissions_bitwise)
      : DEFAULT_EVERYONE_PERMISSIONS;

  const categoryOverwrites: PermissionOverwriteInput[] = [];
  const channelOverwrites: PermissionOverwriteInput[] = [];

  for (const ow of overwrites) {
    if (!ow.target_type || !ow.target_id) continue;
    const mapped: PermissionOverwriteInput = {
      targetType: ow.target_type,
      targetId: ow.target_id,
      allow: parsePermissionBits(ow.allow_permissions),
      deny: parsePermissionBits(ow.deny_permissions),
    };
    if (ow.channel_id) {
      channelOverwrites.push(mapped);
    } else if (ow.category_id) {
      categoryOverwrites.push(mapped);
    }
  }

  let computedBits = hasRole(context.workspaceRole, "admin")
    ? ALL_PERMISSIONS
    : computeChannelPermissions({
        baseRoleBits,
        everyoneRoleBits,
        everyoneRoleId: everyoneRole?.id ?? null,
        memberRoleIds: memberRoles.map((r) => r.id),
        categoryOverwrites,
        channelOverwrites,
        userId: context.userId,
      });

  if (isGuest) {
    const explicitGuestAllow = channelOverwrites.some(
      (ow) =>
        ow.targetType === "user" &&
        ow.targetId === context.userId &&
        (ow.allow & Permissions.VIEW_CHANNEL) !== 0n &&
        (ow.deny & Permissions.VIEW_CHANNEL) === 0n,
    );
    if (!explicitGuestAllow) {
      computedBits &= ~Permissions.VIEW_CHANNEL;
    }
  }

  return {
    channel: row,
    isMember: row.isMember,
    hasCustomAdministrator: false,
    computedBits,
  };
}

/**
 * canAccessChannel SEAM: the ONLY place channel permission logic lives.
 * Evaluates channel access using Discord-grade bitfield resolution + membership rules.
 */
export async function canAccessChannel(
  db: ChannelAccessDatabase,
  context: ChannelAccessContext,
  channelId: string,
  action: ChannelAction,
): Promise<ChannelAccessResult> {
  const resolved = await resolveMemberChannelPermissions(db, context, channelId);
  if (!resolved) {
    return { allowed: false, reason: "NOT_FOUND" };
  }

  const { channel, isMember, hasCustomAdministrator, computedBits } = resolved;

  // Custom ADMINISTRATOR role bypasses private channel membership and all deny overwrites
  if (hasCustomAdministrator) {
    if (action === "post" && channel.archivedAt !== null && channel.archivedAt !== undefined) {
      return { allowed: false, reason: "CHANNEL_ARCHIVED" };
    }
    return { allowed: true };
  }

  // Private channels and DMs require channel membership unless explicit ADMINISTRATOR
  if ((channel.type === "private" || channel.type === "dm") && !isMember) {
    return { allowed: false, reason: "NOT_FOUND" };
  }

  switch (action) {
    case "read": {
      if (!hasPermission(computedBits, Permissions.VIEW_CHANNEL)) {
        return { allowed: false, reason: "NOT_FOUND" };
      }
      return { allowed: true };
    }

    case "post": {
      if (channel.archivedAt !== null && channel.archivedAt !== undefined) {
        return { allowed: false, reason: "CHANNEL_ARCHIVED" };
      }
      if (!hasPermission(computedBits, Permissions.VIEW_CHANNEL)) {
        return { allowed: false, reason: "NOT_FOUND" };
      }
      if (!hasPermission(computedBits, Permissions.SEND_MESSAGES)) {
        return { allowed: false, reason: "FORBIDDEN" };
      }
      if (!isMember) {
        return { allowed: false, reason: "NOT_CHANNEL_MEMBER" };
      }
      return { allowed: true };
    }

    case "manage": {
      if (
        channel.createdBy === context.userId ||
        hasRole(context.workspaceRole, "admin") ||
        hasPermission(computedBits, Permissions.MANAGE_CHANNELS) ||
        hasPermission(computedBits, Permissions.MANAGE_ROLES)
      ) {
        return { allowed: true };
      }
      return { allowed: false, reason: "FORBIDDEN" };
    }

    default: {
      return { allowed: false, reason: "FORBIDDEN" };
    }
  }
}
