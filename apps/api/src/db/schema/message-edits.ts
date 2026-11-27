import { sql } from "drizzle-orm";
import { pgTable, uuid, text, timestamp, foreignKey, check } from "drizzle-orm/pg-core";
import { workspaces } from "./workspaces.js";
import { messages } from "./messages.js";
import { users } from "./users.js";

export const messageEdits = pgTable(
  "message_edits",
  {
    id: uuid("id")
      .default(sql`uuidv7()`)
      .primaryKey(),
    messageId: uuid("message_id").notNull(),
    workspaceId: uuid("workspace_id")
      .references(() => workspaces.id, { onDelete: "cascade" })
      .notNull(),
    previousBody: text("previous_body").notNull(),
    editedBy: uuid("edited_by")
      .references(() => users.id, { onDelete: "cascade" })
      .notNull(),
    editedAt: timestamp("edited_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.messageId, table.workspaceId],
      foreignColumns: [messages.id, messages.workspaceId],
    }).onDelete("cascade"),
    check("message_edits_body_length_check", sql`char_length(previous_body) <= 4000`),
  ],
);

export type MessageEdit = typeof messageEdits.$inferSelect;
export type NewMessageEdit = typeof messageEdits.$inferInsert;
