import { describe, it, expect } from "vitest";
import {
  isValidReactionEmoji,
  extractSpecialMentions,
  parseMessageMentions,
  sendMessageSchema,
  createMessageSchema,
  presignAttachmentSchema,
  editMessageSchema,
  listMessagesQuerySchema,
  listThreadQuerySchema,
  pinnedMessagesResponseSchema,
  searchMessagesQuerySchema,
  MAX_ATTACHMENT_SIZE_BYTES,
  ALLOWED_ATTACHMENT_MIME_TYPES,
} from "./schemas.js";

describe("Message & Emoji Schemas", () => {
  describe("isValidReactionEmoji", () => {
    it("accepts single emoji graphemes including ZWJ, skin tones, variation selectors, flags, and keycaps", () => {
      for (const emoji of ["👍", "👍🏽", "❤️", "🔥", "👨‍👩‍👧‍👦", "1️⃣", "#️⃣", "🇺🇸"]) {
        expect(isValidReactionEmoji(emoji), `Expected ${emoji} to be valid`).toBe(true);
      }
    });

    it("rejects empty strings, ASCII text, HTML, multiple emoji, whitespace, and >32 UTF-8 bytes", () => {
      for (const invalid of [
        "",
        " ",
        "abc",
        "1",
        "#",
        "<b>",
        "👍 ",
        " 👍",
        "👍👍",
        "🔥🚀",
        "👍a",
        "👨‍👩‍👧‍👦👨‍👩‍👧‍👦", // also >32 bytes and 2 graphemes
      ]) {
        expect(isValidReactionEmoji(invalid), `Expected "${invalid}" to be invalid`).toBe(false);
      }

      // 36-byte valid single ZWJ grapheme exceeds 32-byte UTF-8 cap
      const oversizedEmoji = "👨\u200D👩\u200D👧\u200D👦\u200D👩\u200D👧";
      expect(new TextEncoder().encode(oversizedEmoji).byteLength).toBeGreaterThan(32);
      expect(isValidReactionEmoji(oversizedEmoji)).toBe(false);
    });
  });

  describe("sendMessageSchema", () => {
    it("accepts valid trimmed body with newlines/tabs and up to 20 mention UUIDs", () => {
      const parsed = sendMessageSchema.parse({
        clientMsgId: "550e8400-e29b-41d4-a716-446655440000", // UUIDv4
        body: "  Hello\tworld\nLine 2  ",
        parentId: "01936b8e-7c00-7000-8000-000000000009",
        mentions: ["01936b8e-7c00-7000-8000-000000000001"],
      });
      expect(parsed.body).toBe("Hello\tworld\nLine 2");
      expect(parsed.parentId).toBe("01936b8e-7c00-7000-8000-000000000009");
    });

    it("rejects invalid parentId and parses listThreadQuerySchema", () => {
      expect(
        createMessageSchema.safeParse({
          clientMsgId: "550e8400-e29b-41d4-a716-446655440000",
          body: "reply",
          parentId: "not-a-uuid",
        }).success,
      ).toBe(false);
      expect(listThreadQuerySchema.parse({})).toEqual({ limit: 50 });
      expect(
        listThreadQuerySchema.parse({
          cursor: "01936b8e-7c00-7000-8000-000000000001",
          limit: "25",
        }),
      ).toEqual({
        cursor: "01936b8e-7c00-7000-8000-000000000001",
        limit: 25,
      });
      const pinsParsed = pinnedMessagesResponseSchema.parse({
        pinnedMessages: [
          {
            id: "01936b8e-7c00-7000-8000-000000000001",
            channelId: "01936b8e-7c00-7000-8000-000000000002",
            authorId: "01936b8e-7c00-7000-8000-000000000003",
            author: { displayName: "Alice" },
            kind: "user",
            body: "Pinned msg",
            pinnedAt: "2026-11-29T07:00:00.000Z",
            pinnedBy: "01936b8e-7c00-7000-8000-000000000003",
            pinnedByName: "Alice",
            createdAt: "2026-11-29T06:00:00.000Z",
            editedAt: null,
            deletedAt: null,
          },
        ],
      });
      expect(pinsParsed.pinnedMessages[0]?.pinnedByName).toBe("Alice");
    });

    it("rejects empty/whitespace-only bodies, 4001 chars, control chars, >20 mentions, and extra keys", () => {
      const validId = "550e8400-e29b-41d4-a716-446655440000";
      expect(sendMessageSchema.safeParse({ clientMsgId: validId, body: "" }).success).toBe(false);
      expect(sendMessageSchema.safeParse({ clientMsgId: validId, body: "   \n\t  " }).success).toBe(
        false,
      );
      expect(
        sendMessageSchema.safeParse({ clientMsgId: validId, body: "a".repeat(4001) }).success,
      ).toBe(false);
      expect(
        sendMessageSchema.safeParse({ clientMsgId: validId, body: "bad\u0000text" }).success,
      ).toBe(false);
      expect(sendMessageSchema.safeParse({ clientMsgId: validId, body: "bad\rtext" }).success).toBe(
        false,
      );
      expect(
        sendMessageSchema.safeParse({ clientMsgId: validId, body: "bad\u001Btext" }).success,
      ).toBe(false);
      expect(
        sendMessageSchema.safeParse({
          clientMsgId: validId,
          body: "ok",
          mentions: Array.from(
            { length: 21 },
            (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
          ),
        }).success,
      ).toBe(false);
      expect(
        sendMessageSchema.safeParse({ clientMsgId: validId, body: "ok", extraField: true }).success,
      ).toBe(false);
    });
  });

  describe("editMessageSchema and listMessagesQuerySchema", () => {
    it("enforces message body rules on edit", () => {
      expect(editMessageSchema.parse({ body: " updated " }).body).toBe("updated");
      expect(editMessageSchema.safeParse({ body: "   " }).success).toBe(false);
    });

    it("rejects before and after cursors specified together", () => {
      expect(
        listMessagesQuerySchema.safeParse({
          before: "01936b8e-7c00-7000-8000-000000000001",
          after: "01936b8e-7c00-7000-8000-000000000002",
        }).success,
      ).toBe(false);
      expect(
        listMessagesQuerySchema.parse({
          before: "01936b8e-7c00-7000-8000-000000000001",
          limit: "25",
        }).limit,
      ).toBe(25);
    });
  });

  describe("searchMessagesQuerySchema", () => {
    it("trims q, coerces limit, applies default limit 20, and accepts optional filters", () => {
      const defaults = searchMessagesQuerySchema.parse({ q: "  deploy fix  " });
      expect(defaults).toEqual({ q: "deploy fix", limit: 20 });

      const filtered = searchMessagesQuerySchema.parse({
        q: '"database migration"',
        channelId: "01936b8e-7c00-7000-8000-000000000001",
        authorId: "01936b8e-7c00-7000-8000-000000000002",
        before: "01936b8e-7c00-7000-8000-000000000003",
        limit: "15",
      });
      expect(filtered.limit).toBe(15);
      expect(filtered.channelId).toBe("01936b8e-7c00-7000-8000-000000000001");
      expect(filtered.authorId).toBe("01936b8e-7c00-7000-8000-000000000002");
      expect(filtered.before).toBe("01936b8e-7c00-7000-8000-000000000003");
    });

    it("rejects empty/whitespace q, >200 chars, invalid UUIDs, out-of-range limits, and extra keys", () => {
      expect(searchMessagesQuerySchema.safeParse({ q: "" }).success).toBe(false);
      expect(searchMessagesQuerySchema.safeParse({ q: "   \t\n " }).success).toBe(false);
      expect(searchMessagesQuerySchema.safeParse({ q: "a".repeat(201) }).success).toBe(false);
      expect(
        searchMessagesQuerySchema.safeParse({ q: "test", channelId: "not-a-uuid" }).success,
      ).toBe(false);
      expect(
        searchMessagesQuerySchema.safeParse({ q: "test", authorId: "not-a-uuid" }).success,
      ).toBe(false);
      expect(searchMessagesQuerySchema.safeParse({ q: "test", before: "not-a-uuid" }).success).toBe(
        false,
      );
      expect(searchMessagesQuerySchema.safeParse({ q: "test", limit: 0 }).success).toBe(false);
      expect(searchMessagesQuerySchema.safeParse({ q: "test", limit: 51 }).success).toBe(false);
      expect(searchMessagesQuerySchema.safeParse({ q: "test", offset: 10 }).success).toBe(false);
    });
  });

  describe("presignAttachmentSchema and attachmentIds", () => {
    it("accepts all allowlisted MIME types and valid size up to 10MB", () => {
      for (const mimeType of ALLOWED_ATTACHMENT_MIME_TYPES) {
        const res = presignAttachmentSchema.parse({
          fileName: "report.png",
          fileSize: 1024,
          mimeType,
        });
        expect(res.mimeType).toBe(mimeType);
      }

      const maxRes = presignAttachmentSchema.parse({
        fileName: "archive.zip",
        fileSize: MAX_ATTACHMENT_SIZE_BYTES,
        mimeType: "application/zip",
      });
      expect(maxRes.fileSize).toBe(MAX_ATTACHMENT_SIZE_BYTES);

      const withAttachments = createMessageSchema.parse({
        clientMsgId: "550e8400-e29b-41d4-a716-446655440000",
        body: "See attached",
        attachmentIds: ["01936b8e-7c00-7000-8000-000000000001"],
      });
      expect(withAttachments.attachmentIds).toHaveLength(1);
    });

    it("rejects disallowed MIME types, empty/oversized files, bad filenames, and >5 attachmentIds", () => {
      expect(
        presignAttachmentSchema.safeParse({
          fileName: "malware.exe",
          fileSize: 100,
          mimeType: "application/x-msdownload",
        }).success,
      ).toBe(false);
      expect(
        presignAttachmentSchema.safeParse({
          fileName: "empty.txt",
          fileSize: 0,
          mimeType: "text/plain",
        }).success,
      ).toBe(false);
      expect(
        presignAttachmentSchema.safeParse({
          fileName: "huge.bin",
          fileSize: MAX_ATTACHMENT_SIZE_BYTES + 1,
          mimeType: "application/zip",
        }).success,
      ).toBe(false);
      expect(
        presignAttachmentSchema.safeParse({
          fileName: "   ",
          fileSize: 10,
          mimeType: "text/plain",
        }).success,
      ).toBe(false);

      expect(
        sendMessageSchema.safeParse({
          clientMsgId: "550e8400-e29b-41d4-a716-446655440000",
          body: "Too many",
          attachmentIds: Array.from(
            { length: 6 },
            (_, i) => `01936b8e-7c00-7000-8000-${String(i).padStart(12, "0")}`,
          ),
        }).success,
      ).toBe(false);
    });
  });

  describe("ReDoS-safe mention parser (Phase 3.3)", () => {
    it("extracts @channel, @here, @everyone and user mentions while ignoring code and emails", () => {
      const members = [
        { id: "01936b8e-7c00-7000-8000-000000000001", displayName: "Alice" },
        { id: "01936b8e-7c00-7000-8000-000000000002", displayName: "Alice Cooper" },
      ];
      const body =
        "Hey @Alice Cooper and @channel! Check @here and `@everyone` and user@channel.com";
      const parsed = parseMessageMentions(body, members);

      expect(parsed.specialMentions).toEqual(["channel", "here"]);
      expect(parsed.userMentions).toEqual([
        { id: "01936b8e-7c00-7000-8000-000000000002", name: "Alice Cooper" },
      ]);
      expect(parsed.parsedMentions).toEqual([
        { type: "user", id: "01936b8e-7c00-7000-8000-000000000002", name: "Alice Cooper" },
        { type: "broadcast", handle: "channel" },
        { type: "broadcast", handle: "here" },
      ]);

      expect(extractSpecialMentions("```js\n@channel\n```\nHello @everyone!")).toEqual([
        "everyone",
      ]);
    });

    it("handles pathological adversarial inputs in linear time without ReDoS", () => {
      const evilInput = `${"@".repeat(20_000)}channel_not ${"a".repeat(20_000)} @here`;
      const start = performance.now();
      const result = extractSpecialMentions(evilInput);
      const elapsedMs = performance.now() - start;

      expect(result).toEqual(["here"]);
      expect(elapsedMs).toBeLessThan(50);
    });
  });
});
