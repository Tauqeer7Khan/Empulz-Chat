import { sql } from "drizzle-orm";
import { index, integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { users } from "./users.js";
import { workspaces } from "./workspaces.js";

export const workspaceImportJobs = pgTable(
  "workspace_import_jobs",
  {
    id: uuid("id")
      .default(sql`gen_random_uuid()`)
      .primaryKey(),
    workspaceId: uuid("workspace_id")
      .references(() => workspaces.id, { onDelete: "cascade" })
      .notNull(),
    sourceType: text("source_type").notNull(),
    status: text("status").default("pending").notNull(),
    totalChannels: integer("total_channels").default(0).notNull(),
    totalMessages: integer("total_messages").default(0).notNull(),
    totalUsers: integer("total_users").default(0).notNull(),
    importedChannels: integer("imported_channels").default(0).notNull(),
    importedMessages: integer("imported_messages").default(0).notNull(),
    importedUsers: integer("imported_users").default(0).notNull(),
    errorMessage: text("error_message"),
    fileStorageKey: text("file_storage_key").notNull(),
    createdBy: uuid("created_by")
      .references(() => users.id, { onDelete: "cascade" })
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
    completedAt: timestamp("completed_at", { withTimezone: true, mode: "date" }),
  },
  (table) => [index("idx_import_jobs_workspace").on(table.workspaceId, table.createdAt.desc())],
);

export type WorkspaceImportJob = typeof workspaceImportJobs.$inferSelect;
export type NewWorkspaceImportJob = typeof workspaceImportJobs.$inferInsert;
