import { pgTable, uuid, varchar, text, boolean, timestamp, primaryKey } from "drizzle-orm/pg-core";
import { workspaces } from "./workspaces.js";
import { users } from "./users.js";

// TEMPORARY: Demo Cut shortcut (replaced by real roles/permissions bitfield in Phase 2)
export type WorkspaceRole = "owner" | "admin" | "member";

export const workspaceMembers = pgTable(
  "workspace_members",
  {
    workspaceId: uuid("workspace_id")
      .references(() => workspaces.id, { onDelete: "cascade" })
      .notNull(),
    userId: uuid("user_id")
      .references(() => users.id, { onDelete: "cascade" })
      .notNull(),
    // TEMPORARY: Demo Cut role column (replaced by roles + member_roles in Phase 2)
    role: text("role").default("member").notNull(),
    isGuest: boolean("is_guest").default(false).notNull(),
    guestExpiresAt: timestamp("guest_expires_at", { withTimezone: true, mode: "date" }),
    statusText: text("status_text"),
    statusEmoji: varchar("status_emoji", { length: 32 }),
    dndUntil: timestamp("dnd_until", { withTimezone: true, mode: "date" }),
    joinedAt: timestamp("joined_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
    timedOutUntil: timestamp("timed_out_until", { withTimezone: true, mode: "date" }),
  },
  (table) => [primaryKey({ columns: [table.workspaceId, table.userId] })],
);

export type WorkspaceMember = typeof workspaceMembers.$inferSelect;
export type NewWorkspaceMember = typeof workspaceMembers.$inferInsert;
