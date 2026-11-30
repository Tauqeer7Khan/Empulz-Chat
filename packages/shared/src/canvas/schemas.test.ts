import { describe, expect, it } from "vitest";
import {
  CANVAS_MAX_EXPECTED_VERSION,
  CANVAS_MAX_TEXT_LENGTH,
  EMPTY_CANVAS_CONTENT,
  canvasContentSchema,
  canvasHistoryQuerySchema,
  putCanvasBodySchema,
} from "./schemas.js";

describe("Canvas Schemas (Phase 13.1)", () => {
  describe("canvasContentSchema", () => {
    it("accepts valid markdown-lite content including empty string", () => {
      expect(canvasContentSchema.parse(EMPTY_CANVAS_CONTENT)).toEqual({
        format: "markdown-lite",
        text: "",
      });
      const sample = { format: "markdown-lite", text: "# Channel Goals\n\nShip v1!" };
      expect(canvasContentSchema.parse(sample)).toEqual(sample);
    });

    it("rejects wrong format", () => {
      expect(() => canvasContentSchema.parse({ format: "html", text: "<p>hello</p>" })).toThrow();
    });

    it("rejects text exceeding max length", () => {
      expect(() =>
        canvasContentSchema.parse({
          format: "markdown-lite",
          text: "a".repeat(CANVAS_MAX_TEXT_LENGTH + 1),
        }),
      ).toThrow();
    });

    it("rejects NUL characters in text", () => {
      expect(() =>
        canvasContentSchema.parse({
          format: "markdown-lite",
          text: "hello\u0000world",
        }),
      ).toThrow();
    });

    it("rejects extra keys due to strict()", () => {
      expect(() =>
        canvasContentSchema.parse({
          format: "markdown-lite",
          text: "ok",
          extra: true,
        }),
      ).toThrow();
    });
  });

  describe("putCanvasBodySchema", () => {
    it("accepts expectedVersion >= 0 integers", () => {
      const parsed = putCanvasBodySchema.parse({
        content: { format: "markdown-lite", text: "Notes" },
        expectedVersion: 0,
      });
      expect(parsed.expectedVersion).toBe(0);
    });

    it("rejects negative or non-integer expectedVersion and unknown keys", () => {
      expect(() =>
        putCanvasBodySchema.parse({
          content: EMPTY_CANVAS_CONTENT,
          expectedVersion: -1,
        }),
      ).toThrow();
      expect(() =>
        putCanvasBodySchema.parse({
          content: EMPTY_CANVAS_CONTENT,
          expectedVersion: 1.5,
        }),
      ).toThrow();
      expect(() =>
        putCanvasBodySchema.parse({
          content: EMPTY_CANVAS_CONTENT,
          expectedVersion: 0,
          injected: "bad",
        }),
      ).toThrow();
    });
    it("accepts max expectedVersion (int32 max) and rejects values above 2147483647", () => {
      expect(
        putCanvasBodySchema.parse({
          content: EMPTY_CANVAS_CONTENT,
          expectedVersion: CANVAS_MAX_EXPECTED_VERSION,
        }).expectedVersion,
      ).toBe(2_147_483_647);
      expect(() =>
        putCanvasBodySchema.parse({
          content: EMPTY_CANVAS_CONTENT,
          expectedVersion: 2_147_483_648,
        }),
      ).toThrow();
    });
  });

  describe("canvasHistoryQuerySchema", () => {
    it("applies default limit 10 and clamps 1..20", () => {
      expect(canvasHistoryQuerySchema.parse({})).toEqual({ limit: 10 });
      expect(() => canvasHistoryQuerySchema.parse({ limit: 21 })).toThrow();
      expect(() => canvasHistoryQuerySchema.parse({ limit: 0 })).toThrow();
      expect(() => canvasHistoryQuerySchema.parse({ cursor: "not-a-uuid" })).toThrow();
    });
  });
});
