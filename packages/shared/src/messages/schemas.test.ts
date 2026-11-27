import { describe, it, expect } from "vitest";
import {
  isValidReactionEmoji,
  sendMessageSchema,
  editMessageSchema,
  listMessagesQuerySchema,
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
        mentions: ["01936b8e-7c00-7000-8000-000000000001"],
      });
      expect(parsed.body).toBe("Hello\tworld\nLine 2");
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
});
