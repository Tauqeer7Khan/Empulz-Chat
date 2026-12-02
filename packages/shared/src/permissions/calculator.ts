import { ALL_PERMISSIONS, Permissions } from "./constants.js";

export interface PermissionOverwriteInput {
  targetType: "role" | "user";
  targetId: string;
  allow: bigint;
  deny: bigint;
}

export interface ComputeChannelPermissionsInput {
  baseRoleBits: bigint[];
  everyoneRoleBits?: bigint;
  everyoneRoleId?: string | null;
  memberRoleIds: string[];
  categoryOverwrites?: PermissionOverwriteInput[];
  channelOverwrites?: PermissionOverwriteInput[];
  userId: string;
}

function applyOverwritesLayer(
  initialBits: bigint,
  overwrites: PermissionOverwriteInput[] | undefined,
  everyoneRoleId: string | null | undefined,
  memberRoleIdSet: Set<string>,
  userId: string,
): bigint {
  if (!overwrites || overwrites.length === 0) return initialBits;

  let bits = initialBits;

  // 1. @everyone overwrite
  if (everyoneRoleId) {
    const everyoneOw = overwrites.find(
      (ow) => ow.targetType === "role" && ow.targetId === everyoneRoleId,
    );
    if (everyoneOw) {
      bits = (bits & ~everyoneOw.deny) | everyoneOw.allow;
    }
  }

  // 2. Member role overwrites (combined OR of all member roles)
  let roleAllow = 0n;
  let roleDeny = 0n;
  for (const ow of overwrites) {
    if (
      ow.targetType === "role" &&
      ow.targetId !== everyoneRoleId &&
      memberRoleIdSet.has(ow.targetId)
    ) {
      roleAllow |= ow.allow;
      roleDeny |= ow.deny;
    }
  }
  bits = (bits & ~roleDeny) | roleAllow;

  // 3. Specific user overwrite
  const userOw = overwrites.find((ow) => ow.targetType === "user" && ow.targetId === userId);
  if (userOw) {
    bits = (bits & ~userOw.deny) | userOw.allow;
  }

  return bits;
}

/**
 * Computes effective Discord-grade permission bits for a member in a channel:
 * 1. ADMINISTRATOR bit in any assigned role -> ALL_PERMISSIONS (bypasses overwrites).
 * 2. Base permissions = OR of @everyone + all member roles.
 * 3. Apply category overwrites (@everyone -> member roles -> specific user).
 * 4. Apply channel overwrites (@everyone -> member roles -> specific user).
 */
export function computeChannelPermissions(input: ComputeChannelPermissionsInput): bigint {
  let base = input.everyoneRoleBits ?? 0n;
  for (const roleBits of input.baseRoleBits) {
    base |= roleBits;
  }

  if ((base & Permissions.ADMINISTRATOR) !== 0n) {
    return ALL_PERMISSIONS;
  }

  const memberRoleIdSet = new Set(input.memberRoleIds);

  let bits = applyOverwritesLayer(
    base,
    input.categoryOverwrites,
    input.everyoneRoleId,
    memberRoleIdSet,
    input.userId,
  );

  bits = applyOverwritesLayer(
    bits,
    input.channelOverwrites,
    input.everyoneRoleId,
    memberRoleIdSet,
    input.userId,
  );

  if ((bits & Permissions.ADMINISTRATOR) !== 0n) {
    return ALL_PERMISSIONS;
  }

  return bits;
}

export function hasPermission(computedBits: bigint, permission: bigint): boolean {
  if ((computedBits & Permissions.ADMINISTRATOR) !== 0n) {
    return true;
  }
  return (computedBits & permission) === permission;
}
