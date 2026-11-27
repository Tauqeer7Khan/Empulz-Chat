import { describe, it, expect } from "vitest";
import type { WorkspaceRole } from "./index.js";
import { canModifyMessage, type MessageModifyAction } from "./message-access.js";

describe("canModifyMessage Authorization Seam", () => {
  const AUTHOR_ID = "user-author";
  const OTHER_ID = "user-other";

  interface TestCase {
    name: string;
    role: WorkspaceRole;
    actorId: string;
    authorId: string;
    deletedAt: Date | null;
    action: MessageModifyAction;
    expectedAllowed: boolean;
    expectedReason?: "FORBIDDEN" | "MESSAGE_DELETED";
  }

  const matrix: TestCase[] = [
    {
      name: "author (member) can edit own active message",
      role: "member",
      actorId: AUTHOR_ID,
      authorId: AUTHOR_ID,
      deletedAt: null,
      action: "edit",
      expectedAllowed: true,
    },
    {
      name: "admin cannot edit another user's message",
      role: "admin",
      actorId: OTHER_ID,
      authorId: AUTHOR_ID,
      deletedAt: null,
      action: "edit",
      expectedAllowed: false,
      expectedReason: "FORBIDDEN",
    },
    {
      name: "owner cannot edit another user's message",
      role: "owner",
      actorId: OTHER_ID,
      authorId: AUTHOR_ID,
      deletedAt: null,
      action: "edit",
      expectedAllowed: false,
      expectedReason: "FORBIDDEN",
    },
    {
      name: "author cannot edit deleted message",
      role: "owner",
      actorId: AUTHOR_ID,
      authorId: AUTHOR_ID,
      deletedAt: new Date("2026-01-01T00:00:00Z"),
      action: "edit",
      expectedAllowed: false,
      expectedReason: "MESSAGE_DELETED",
    },
    {
      name: "non-author gets FORBIDDEN even if message is deleted",
      role: "admin",
      actorId: OTHER_ID,
      authorId: AUTHOR_ID,
      deletedAt: new Date("2026-01-01T00:00:00Z"),
      action: "edit",
      expectedAllowed: false,
      expectedReason: "FORBIDDEN",
    },
    {
      name: "author (member) can delete own message",
      role: "member",
      actorId: AUTHOR_ID,
      authorId: AUTHOR_ID,
      deletedAt: null,
      action: "delete",
      expectedAllowed: true,
    },
    {
      name: "other member cannot delete someone else's message",
      role: "member",
      actorId: OTHER_ID,
      authorId: AUTHOR_ID,
      deletedAt: null,
      action: "delete",
      expectedAllowed: false,
      expectedReason: "FORBIDDEN",
    },
    {
      name: "admin can delete someone else's message",
      role: "admin",
      actorId: OTHER_ID,
      authorId: AUTHOR_ID,
      deletedAt: null,
      action: "delete",
      expectedAllowed: true,
    },
    {
      name: "owner can delete someone else's message",
      role: "owner",
      actorId: OTHER_ID,
      authorId: AUTHOR_ID,
      deletedAt: null,
      action: "delete",
      expectedAllowed: true,
    },
    {
      name: "delete on already-deleted message remains allowed (idempotent)",
      role: "member",
      actorId: AUTHOR_ID,
      authorId: AUTHOR_ID,
      deletedAt: new Date("2026-01-01T00:00:00Z"),
      action: "delete",
      expectedAllowed: true,
    },
  ];

  it.each(matrix)(
    "$name",
    ({ role, actorId, authorId, deletedAt, action, expectedAllowed, expectedReason }) => {
      const result = canModifyMessage(role, actorId, { authorId, deletedAt }, action);
      expect(result.allowed).toBe(expectedAllowed);
      expect(result.reason).toBe(expectedReason);
    },
  );
});
