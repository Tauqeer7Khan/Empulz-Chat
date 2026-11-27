import type { WorkspaceRole } from "./schemas.js";

export const roleRank: Record<WorkspaceRole, number> = {
  member: 1,
  admin: 2,
  owner: 3,
};

/**
 * Pure authorization check comparing a workspace role against a minimum required role.
 * The server remains authoritative; the web uses this only to show/hide controls.
 */
export function hasRole(role: WorkspaceRole | undefined | null, minRole: WorkspaceRole): boolean {
  if (!role) return false;
  return (roleRank[role] ?? 0) >= (roleRank[minRole] ?? 0);
}
