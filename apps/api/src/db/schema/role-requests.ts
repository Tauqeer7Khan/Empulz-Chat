import { sql } from "drizzle-orm";
import { index, pgTable, timestamp, uuid, varchar } from "drizzle-orm/pg-core";
import { roles } from "./roles.js";
import { users } from "./users.js";
import { workspaces } from "./workspaces.js";

export const roleRequests = pgTable(
  "role_requests",
  {
    id: uuid("id")
      .default(sql`uuidv7()`)
      .primaryKey(),
    workspaceId: uuid("workspace_id")
      .references(() => workspaces.id, { onDelete: "cascade" })
      .notNull(),
    userId: uuid("user_id")
      .references(() => users.id, { onDelete: "cascade" })
      .notNull(),
    roleId: uuid("role_id")
      .references(() => roles.id, { onDelete: "cascade" })
      .notNull(),
    status: varchar("status", { length: 32 }).default("pending").notNull(),
    reason: varchar("reason", { length: 500 }),
    reviewedBy: uuid("reviewed_by").references(() => users.id, { onDelete: "set null" }),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true, mode: "date" }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
  },
  (table) => [
    index("idx_role_requests_workspace_status_created").on(
      table.workspaceId,
      table.status,
      table.createdAt,
    ),
  ],
);

export type RoleRequest = typeof roleRequests.$inferSelect;
export type NewRoleRequest = typeof roleRequests.$inferInsert;
