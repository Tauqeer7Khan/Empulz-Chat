import { sql } from "drizzle-orm";
import { index, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { messages } from "./messages.js";
import { users } from "./users.js";
import { workspaces } from "./workspaces.js";

export const savedMessages = pgTable(
  "saved_messages",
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
    messageId: uuid("message_id")
      .references(() => messages.id, { onDelete: "cascade" })
      .notNull(),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("idx_saved_messages_user_message").on(table.userId, table.messageId),
    index("idx_saved_messages_user_created").on(table.workspaceId, table.userId, table.id),
  ],
);

export type SavedMessage = typeof savedMessages.$inferSelect;
export type NewSavedMessage = typeof savedMessages.$inferInsert;
