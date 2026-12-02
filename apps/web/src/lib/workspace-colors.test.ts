import { describe, expect, it } from "vitest";
import { getWorkspaceBadgeTone, WORKSPACE_BADGE_PALETTE } from "./workspace-colors";

describe("getWorkspaceBadgeTone", () => {
  it("returns the same tone deterministically for identical workspace ids", () => {
    const first = getWorkspaceBadgeTone("00000000-0000-4000-8000-000000000101");
    const second = getWorkspaceBadgeTone("00000000-0000-4000-8000-000000000101");
    expect(first).toEqual(second);
    expect(WORKSPACE_BADGE_PALETTE).toContain(first);
  });

  it("distributes distinct workspace ids across multiple palette colors", () => {
    const tones = new Set(
      [
        "ws-alpha-001",
        "ws-beta-002",
        "ws-gamma-003",
        "ws-delta-004",
        "ws-epsilon-005",
        "ws-zeta-006",
        "ws-eta-007",
        "ws-theta-008",
      ].map((id) => getWorkspaceBadgeTone(id).active),
    );
    expect(tones.size).toBeGreaterThan(1);
  });

  it("handles empty seed strings safely", () => {
    const tone = getWorkspaceBadgeTone("");
    expect(tone.active).toBeTruthy();
    expect(tone.inactive).toBeTruthy();
    expect(tone.indicator).toBeTruthy();
  });
});
