import { describe, it, expect } from "vitest";
import {
  evaluateChannelAccess,
  canAccessChannel,
  type ChannelRecord,
  type ChannelAccessContext,
  type ChannelAction,
} from "./channel-access.js";

describe("canAccessChannel Authorization Seam", () => {
  const baseChannel: ChannelRecord = {
    id: "018f3a2b-0000-7000-8000-000000000001",
    workspaceId: "018f3a2b-0000-7000-8000-000000000002",
    type: "public",
    createdBy: "018f3a2b-0000-7000-8000-000000000003",
    archivedAt: null,
  };

  const creatorContext: ChannelAccessContext = {
    userId: "018f3a2b-0000-7000-8000-000000000003",
    workspaceRole: "member",
  };

  const adminContext: ChannelAccessContext = {
    userId: "018f3a2b-0000-7000-8000-000000000004",
    workspaceRole: "admin",
  };

  const ownerContext: ChannelAccessContext = {
    userId: "018f3a2b-0000-7000-8000-000000000005",
    workspaceRole: "owner",
  };

  const regularMemberContext: ChannelAccessContext = {
    userId: "018f3a2b-0000-7000-8000-000000000006",
    workspaceRole: "member",
  };

  describe("Table-Driven Permission Matrix", () => {
    interface MatrixTestCase {
      name: string;
      channel: ChannelRecord | null;
      isMember: boolean;
      context: ChannelAccessContext;
      action: ChannelAction;
      expectedAllowed: boolean;
      expectedReason?: string;
    }

    const testCases: MatrixTestCase[] = [
      // 1. Non-existent channel -> NOT_FOUND
      {
        name: "non-existent channel returns NOT_FOUND for read",
        channel: null,
        isMember: false,
        context: regularMemberContext,
        action: "read",
        expectedAllowed: false,
        expectedReason: "NOT_FOUND",
      },
      {
        name: "non-existent channel returns NOT_FOUND for post",
        channel: null,
        isMember: false,
        context: regularMemberContext,
        action: "post",
        expectedAllowed: false,
        expectedReason: "NOT_FOUND",
      },
      {
        name: "non-existent channel returns NOT_FOUND for manage",
        channel: null,
        isMember: false,
        context: adminContext,
        action: "manage",
        expectedAllowed: false,
        expectedReason: "NOT_FOUND",
      },

      // 2. Public Channels
      {
        name: "public channel: any workspace member can read (non-channel-member)",
        channel: { ...baseChannel, type: "public" },
        isMember: false,
        context: regularMemberContext,
        action: "read",
        expectedAllowed: true,
      },
      {
        name: "public channel: post requires channel membership (denied when not joined)",
        channel: { ...baseChannel, type: "public" },
        isMember: false,
        context: regularMemberContext,
        action: "post",
        expectedAllowed: false,
        expectedReason: "NOT_CHANNEL_MEMBER",
      },
      {
        name: "public channel: post allowed when channel member",
        channel: { ...baseChannel, type: "public" },
        isMember: true,
        context: regularMemberContext,
        action: "post",
        expectedAllowed: true,
      },
      {
        name: "public channel: manage denied for regular non-creator member",
        channel: { ...baseChannel, type: "public" },
        isMember: true,
        context: regularMemberContext,
        action: "manage",
        expectedAllowed: false,
        expectedReason: "FORBIDDEN",
      },
      {
        name: "public channel: manage allowed for creator (even regular member)",
        channel: { ...baseChannel, type: "public" },
        isMember: true,
        context: creatorContext,
        action: "manage",
        expectedAllowed: true,
      },
      {
        name: "public channel: manage allowed for workspace admin",
        channel: { ...baseChannel, type: "public" },
        isMember: true,
        context: adminContext,
        action: "manage",
        expectedAllowed: true,
      },
      {
        name: "public channel: manage allowed for workspace owner",
        channel: { ...baseChannel, type: "public" },
        isMember: true,
        context: ownerContext,
        action: "manage",
        expectedAllowed: true,
      },

      // 3. Private Channels
      {
        name: "private channel: non-member gets NOT_FOUND on read (zero existence leakage)",
        channel: { ...baseChannel, type: "private" },
        isMember: false,
        context: regularMemberContext,
        action: "read",
        expectedAllowed: false,
        expectedReason: "NOT_FOUND",
      },
      {
        name: "private channel: non-member gets NOT_FOUND on post (zero existence leakage)",
        channel: { ...baseChannel, type: "private" },
        isMember: false,
        context: regularMemberContext,
        action: "post",
        expectedAllowed: false,
        expectedReason: "NOT_FOUND",
      },
      {
        name: "private channel: non-member gets NOT_FOUND on manage (zero existence leakage)",
        channel: { ...baseChannel, type: "private" },
        isMember: false,
        context: adminContext,
        action: "manage",
        expectedAllowed: false,
        expectedReason: "NOT_FOUND",
      },
      {
        name: "private channel: member can read",
        channel: { ...baseChannel, type: "private" },
        isMember: true,
        context: regularMemberContext,
        action: "read",
        expectedAllowed: true,
      },
      {
        name: "private channel: member can post",
        channel: { ...baseChannel, type: "private" },
        isMember: true,
        context: regularMemberContext,
        action: "post",
        expectedAllowed: true,
      },
      {
        name: "private channel: member cannot manage unless creator or admin",
        channel: { ...baseChannel, type: "private" },
        isMember: true,
        context: regularMemberContext,
        action: "manage",
        expectedAllowed: false,
        expectedReason: "FORBIDDEN",
      },
      {
        name: "private channel: creator member can manage",
        channel: { ...baseChannel, type: "private" },
        isMember: true,
        context: creatorContext,
        action: "manage",
        expectedAllowed: true,
      },

      // 4. Direct Messages (DMs)
      {
        name: "DM: non-member gets NOT_FOUND on read",
        channel: { ...baseChannel, type: "dm" },
        isMember: false,
        context: regularMemberContext,
        action: "read",
        expectedAllowed: false,
        expectedReason: "NOT_FOUND",
      },
      {
        name: "DM: non-member gets NOT_FOUND on post",
        channel: { ...baseChannel, type: "dm" },
        isMember: false,
        context: regularMemberContext,
        action: "post",
        expectedAllowed: false,
        expectedReason: "NOT_FOUND",
      },
      {
        name: "DM: member can read",
        channel: { ...baseChannel, type: "dm" },
        isMember: true,
        context: regularMemberContext,
        action: "read",
        expectedAllowed: true,
      },
      {
        name: "DM: member can post",
        channel: { ...baseChannel, type: "dm" },
        isMember: true,
        context: regularMemberContext,
        action: "post",
        expectedAllowed: true,
      },

      // 5. Archived Channels
      {
        name: "archived channel: read is allowed for public channel",
        channel: { ...baseChannel, type: "public", archivedAt: new Date() },
        isMember: false,
        context: regularMemberContext,
        action: "read",
        expectedAllowed: true,
      },
      {
        name: "archived channel: read is allowed for private channel member",
        channel: { ...baseChannel, type: "private", archivedAt: new Date() },
        isMember: true,
        context: regularMemberContext,
        action: "read",
        expectedAllowed: true,
      },
      {
        name: "archived channel: post is DENIED with CHANNEL_ARCHIVED",
        channel: { ...baseChannel, type: "public", archivedAt: new Date() },
        isMember: true,
        context: regularMemberContext,
        action: "post",
        expectedAllowed: false,
        expectedReason: "CHANNEL_ARCHIVED",
      },
      {
        name: "archived channel: manage is allowed for admin to permit unarchiving",
        channel: { ...baseChannel, type: "public", archivedAt: new Date() },
        isMember: true,
        context: adminContext,
        action: "manage",
        expectedAllowed: true,
      },
    ];

    for (const tc of testCases) {
      it(tc.name, () => {
        const result = evaluateChannelAccess(tc.channel, tc.isMember, tc.context, tc.action);
        expect(result.allowed).toBe(tc.expectedAllowed);
        if (tc.expectedReason) {
          expect(result.reason).toBe(tc.expectedReason);
        }
      });
    }
  });

  describe("canAccessChannel DB execution", () => {
    it("executes query and maps row correctly", async () => {
      const mockDb = {
        query: async () => ({
          rows: [
            {
              id: baseChannel.id,
              workspaceId: baseChannel.workspaceId,
              type: "public",
              createdBy: baseChannel.createdBy,
              archivedAt: null,
              isMember: true,
            },
          ],
        }),
      };

      const result = await canAccessChannel(mockDb, regularMemberContext, baseChannel.id, "read");
      expect(result.allowed).toBe(true);
    });

    it("returns NOT_FOUND if DB returns 0 rows", async () => {
      const mockDb = {
        query: async () => ({ rows: [] }),
      };

      const result = await canAccessChannel(mockDb, regularMemberContext, baseChannel.id, "read");
      expect(result.allowed).toBe(false);
      expect(result.reason).toBe("NOT_FOUND");
    });
  });
});
