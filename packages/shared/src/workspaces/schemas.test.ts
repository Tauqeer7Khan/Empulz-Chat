import { describe, it, expect } from "vitest";
import {
  createWorkspaceInviteSchema,
  createWorkspaceSchema,
  createInviteSchema,
  redeemInviteSchema,
  updateMemberRoleSchema,
  workspaceInviteJobSchema,
} from "./schemas.js";

describe("Workspace Schemas", () => {
  it("validates createWorkspaceSchema", () => {
    expect(createWorkspaceSchema.safeParse({ name: "Acme Corp" }).success).toBe(true);
    expect(createWorkspaceSchema.safeParse({ name: "   " }).success).toBe(false);
    expect(createWorkspaceSchema.safeParse({ name: "A".repeat(129) }).success).toBe(false);
    expect(createWorkspaceSchema.safeParse({ name: "Acme", extra: true }).success).toBe(false);
  });

  it("validates createInviteSchema", () => {
    expect(createInviteSchema.safeParse({}).success).toBe(true);
    expect(createInviteSchema.safeParse({ maxUses: 5, expiresInHours: 24 }).success).toBe(true);
    expect(createInviteSchema.safeParse({ maxUses: null }).success).toBe(true);
    expect(createInviteSchema.safeParse({ maxUses: 0 }).success).toBe(false);
    expect(createInviteSchema.safeParse({ expiresInHours: 200 }).success).toBe(false);
    expect(createInviteSchema.safeParse({ expiresInHours: 0 }).success).toBe(false);
    expect(createInviteSchema.safeParse({ extra: 123 }).success).toBe(false);
  });

  it("validates redeemInviteSchema", () => {
    expect(redeemInviteSchema.safeParse({ token: "abc-token-123" }).success).toBe(true);
    expect(redeemInviteSchema.safeParse({ token: "   " }).success).toBe(false);
    expect(redeemInviteSchema.safeParse({ token: "valid", extra: 1 }).success).toBe(false);
  });

  it("validates updateMemberRoleSchema", () => {
    expect(updateMemberRoleSchema.safeParse({ role: "owner" }).success).toBe(true);
    expect(updateMemberRoleSchema.safeParse({ role: "admin" }).success).toBe(true);
    expect(updateMemberRoleSchema.safeParse({ role: "member" }).success).toBe(true);
    expect(updateMemberRoleSchema.safeParse({ role: "superadmin" }).success).toBe(false);
    expect(updateMemberRoleSchema.safeParse({ role: "admin", extra: true }).success).toBe(false);
  });

  it("validates createWorkspaceInviteSchema and workspaceInviteJobSchema", () => {
    const parsed = createWorkspaceInviteSchema.parse({ email: " Invitee@Acme.Test " });
    expect(parsed).toEqual({ email: "invitee@acme.test", role: "member" });
    expect(createWorkspaceInviteSchema.parse({ email: "a@b.com", role: "admin" }).role).toBe(
      "admin",
    );
    expect(() => createWorkspaceInviteSchema.parse({ email: "a@b.com", role: "owner" })).toThrow();

    const job = workspaceInviteJobSchema.parse({
      type: "workspace_invite",
      email: "User@Acme.Test",
      workspaceName: "Acme",
      inviterName: "Alice",
      role: "admin",
      token: "t".repeat(64),
      inviteUrl: `http://localhost:5173/invite/${"t".repeat(64)}`,
    });
    expect(job.email).toBe("user@acme.test");
  });
});
