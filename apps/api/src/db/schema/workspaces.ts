import { sql } from "drizzle-orm";
import { pgTable, uuid, varchar, bigint, integer, boolean, timestamp } from "drizzle-orm/pg-core";

export const workspaces = pgTable("workspaces", {
  id: uuid("id")
    .default(sql`uuidv7()`)
    .primaryKey(),
  slug: varchar("slug", { length: 64 }).notNull().unique(),
  name: varchar("name", { length: 128 }).notNull(),
  storageUsedBytes: bigint("storage_used_bytes", { mode: "number" }).default(0).notNull(),
  permissionsVersion: integer("permissions_version").default(1).notNull(),
  require2fa: boolean("require_2fa").default(false).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
});

export type Workspace = typeof workspaces.$inferSelect;
export type NewWorkspace = typeof workspaces.$inferInsert;
