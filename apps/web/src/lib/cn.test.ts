import { describe, it, expect } from "vitest";
import { cn } from "./cn";

describe("cn utility helper", () => {
  it("combines class names correctly", () => {
    expect(cn("px-2", "py-1")).toBe("px-2 py-1");
  });

  it("handles conditional class names", () => {
    const isTrue = true;
    const isFalse = false;
    expect(cn("base", isTrue && "active", isFalse && "inactive")).toBe("base active");
  });

  it("resolves Tailwind class conflicts in favor of latter classes", () => {
    expect(cn("px-2", "px-4")).toBe("px-4");
    expect(cn("bg-white", "bg-black")).toBe("bg-black");
    expect(cn("text-sm", "text-base")).toBe("text-base");
  });

  it("handles undefined, null, and empty inputs cleanly", () => {
    expect(cn("first", null, undefined, false, "", "second")).toBe("first second");
  });
});
