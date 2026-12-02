import { sql } from "drizzle-orm";
import { bigint, check, index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { workspaces } from "./workspaces.js";
import { users } from "./users.js";

export const workspaceExports = pgTable(
  "workspace_exports",
  {
    id: uuid("id")
      .default(sql`uuidv7()`)
      .primaryKey(),
    workspaceId: uuid("workspace_id")
      .references(() => workspaces.id, { onDelete: "cascade" })
      .notNull(),
    requesterId: uuid("requester_id")
      .references(() => users.id, { onDelete: "cascade" })
      .notNull(),
    status: text("status").default("pending").notNull(),
    storageKey: text("storage_key"),
    fileSizeBytes: bigint("file_size_bytes", { mode: "number" }),
    errorMessage: text("error_message"),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
  },
  (table) => [
    index("idx_workspace_exports_ws_created").on(table.workspaceId, table.createdAt),
    check(
      "workspace_exports_status_check",
      sql`status IN ('pending', 'processing', 'completed', 'failed')`,
    ),
  ],
);

export type WorkspaceExport = typeof workspaceExports.$inferSelect;
export type NewWorkspaceExport = typeof workspaceExports.$inferInsert;
