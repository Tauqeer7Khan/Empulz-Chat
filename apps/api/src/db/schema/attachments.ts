import { sql } from "drizzle-orm";
import {
  pgTable,
  uuid,
  varchar,
  integer,
  text,
  timestamp,
  check,
  index,
} from "drizzle-orm/pg-core";
import { workspaces } from "./workspaces.js";
import { messages } from "./messages.js";
import { users } from "./users.js";

export const attachments = pgTable(
  "attachments",
  {
    id: uuid("id")
      .default(sql`uuidv7()`)
      .primaryKey(),
    workspaceId: uuid("workspace_id")
      .references(() => workspaces.id, { onDelete: "cascade" })
      .notNull(),
    messageId: uuid("message_id").references(() => messages.id, { onDelete: "cascade" }),
    uploaderId: uuid("uploader_id")
      .references(() => users.id, { onDelete: "cascade" })
      .notNull(),
    fileName: varchar("file_name", { length: 255 }).notNull(),
    fileSize: integer("file_size").notNull(),
    mimeType: varchar("mime_type", { length: 100 }).notNull(),
    storageKey: text("storage_key").notNull().unique(),
    status: varchar("status", { length: 20 }).default("pending").notNull(),
    thumbnailStorageKey: text("thumbnail_storage_key"),
    width: integer("width"),
    height: integer("height"),
    quarantineStatus: varchar("quarantine_status", { length: 20 }).default("pending").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
  },
  (table) => [
    index("idx_attachments_workspace_message").on(table.workspaceId, table.messageId),
    check("attachments_file_size_check", sql`file_size >= 1 AND file_size <= 10485760`),
    check("attachments_status_check", sql`status IN ('pending', 'ready')`),
    check(
      "attachments_quarantine_status_check",
      sql`quarantine_status IN ('pending', 'clean', 'infected')`,
    ),
  ],
);

export type Attachment = typeof attachments.$inferSelect;
export type NewAttachment = typeof attachments.$inferInsert;
