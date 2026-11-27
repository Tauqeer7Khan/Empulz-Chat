import { hasRole, type WorkspaceRole } from "./index.js";

export type MessageModifyAction = "edit" | "delete";

export interface MessageAuthzRecord {
  authorId: string;
  deletedAt: Date | string | null;
}

export interface MessageModifyResult {
  allowed: boolean;
  reason?: "FORBIDDEN" | "MESSAGE_DELETED";
}

/**
 * Pure authorization check for message edit/delete operations.
 * - edit: author only, and message must not already be soft-deleted
 * - delete: author OR workspace admin+ (via hasRole)
 */
export function canModifyMessage(
  role: WorkspaceRole,
  userId: string,
  message: MessageAuthzRecord,
  action: MessageModifyAction,
): MessageModifyResult {
  const isAuthor = message.authorId === userId;

  if (action === "edit") {
    if (!isAuthor) {
      return { allowed: false, reason: "FORBIDDEN" };
    }
    if (message.deletedAt !== null && message.deletedAt !== undefined) {
      return { allowed: false, reason: "MESSAGE_DELETED" };
    }
    return { allowed: true };
  }

  if (isAuthor || hasRole(role, "admin")) {
    return { allowed: true };
  }

  return { allowed: false, reason: "FORBIDDEN" };
}
