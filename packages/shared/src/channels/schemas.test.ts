import { describe, it, expect } from "vitest";
import {
  createChannelSchema,
  updateChannelSchema,
  addChannelMemberSchema,
  createDmSchema,
} from "./schemas.js";

describe("Channel Schemas", () => {
  describe("createChannelSchema", () => {
    it("validates valid public channel creation", () => {
      const parsed = createChannelSchema.parse({
        name: "general",
        type: "public",
        topic: "General discussion",
      });
      expect(parsed.name).toBe("general");
      expect(parsed.type).toBe("public");
      expect(parsed.topic).toBe("General discussion");
    });

    it("validates valid private channel creation", () => {
      const parsed = createChannelSchema.parse({
        name: "secret-ops_1",
        type: "private",
      });
      expect(parsed.name).toBe("secret-ops_1");
      expect(parsed.type).toBe("private");
      expect(parsed.topic).toBeUndefined();
    });

    it("rejects invalid channel names", () => {
      expect(() =>
        createChannelSchema.parse({ name: "-start-with-dash", type: "public" }),
      ).toThrow();
      expect(() => createChannelSchema.parse({ name: "Uppercase", type: "public" })).toThrow();
      expect(() => createChannelSchema.parse({ name: "has spaces", type: "public" })).toThrow();
      expect(() => createChannelSchema.parse({ name: "has$symbol", type: "public" })).toThrow();
      expect(() => createChannelSchema.parse({ name: "a".repeat(81), type: "public" })).toThrow();
      expect(() => createChannelSchema.parse({ name: "", type: "public" })).toThrow();
    });

    it("rejects invalid types like dm or random string", () => {
      expect(() => createChannelSchema.parse({ name: "valid", type: "dm" })).toThrow();
      expect(() => createChannelSchema.parse({ name: "valid", type: "group" })).toThrow();
    });

    it("rejects unknown keys due to strict()", () => {
      expect(() =>
        createChannelSchema.parse({
          name: "valid",
          type: "public",
          unknownField: "hack",
        }),
      ).toThrow();
    });

    it("allows client-supplied workspaceId without error so handler can ignore it", () => {
      const parsed = createChannelSchema.parse({
        name: "valid",
        type: "public",
        workspaceId: "client-supplied-ignore-me",
      });
      expect(parsed.workspaceId).toBe("client-supplied-ignore-me");
    });
  });

  describe("updateChannelSchema", () => {
    it("validates partial updates", () => {
      expect(updateChannelSchema.parse({ name: "new-name" }).name).toBe("new-name");
      expect(updateChannelSchema.parse({ topic: "new topic" }).topic).toBe("new topic");
      expect(updateChannelSchema.parse({ topic: null }).topic).toBeNull();
      expect(updateChannelSchema.parse({ description: "Team updates" }).description).toBe(
        "Team updates",
      );
      expect(updateChannelSchema.parse({})).toEqual({});
    });

    it("rejects invalid names or oversized topic/description on update", () => {
      expect(() => updateChannelSchema.parse({ name: "Invalid Name" })).toThrow();
      expect(() => updateChannelSchema.parse({ topic: "t".repeat(256) })).toThrow();
      expect(() => updateChannelSchema.parse({ description: "d".repeat(1001) })).toThrow();
    });
  });

  describe("addChannelMemberSchema", () => {
    it("validates valid UUID", () => {
      const id = "018f3a2b-4c5d-7e8f-9a0b-1c2d3e4f5a6b";
      expect(addChannelMemberSchema.parse({ userId: id }).userId).toBe(id);
    });

    it("rejects non-UUID", () => {
      expect(() => addChannelMemberSchema.parse({ userId: "not-a-uuid" })).toThrow();
    });
  });

  describe("createDmSchema", () => {
    it("validates valid UUID", () => {
      const id = "018f3a2b-4c5d-7e8f-9a0b-1c2d3e4f5a6b";
      expect(createDmSchema.parse({ userId: id }).userId).toBe(id);
    });

    it("rejects non-UUID", () => {
      expect(() => createDmSchema.parse({ userId: "not-a-uuid" })).toThrow();
    });
  });
});
