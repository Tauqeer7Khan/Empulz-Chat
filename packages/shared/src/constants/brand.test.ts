import { describe, expect, it } from "vitest";
import { BRAND, BRAND_NAME } from "./brand";

describe("brand constants", () => {
  it("uses the Empulz Chat name", () => {
    expect(BRAND_NAME).toBe("Empulz Chat");
    expect(BRAND.slug).toBe("empulz-chat");
  });

  it("does not contain the old KOVA codename", () => {
    expect(JSON.stringify(BRAND).toLowerCase()).not.toContain("kova");
  });
});
