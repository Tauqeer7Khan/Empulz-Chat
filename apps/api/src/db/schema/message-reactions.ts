import { sql } from "drizzle-orm";
import { pgTable, uuid, text, timestamp, primaryKey, foreignKey, check } from "drizzle-orm/pg-core";
import { workspaces } from "./workspaces.js";
import { messages } from "./messages.js";
import { users } from "./users.js";

export const messageReactions = pgTable(
  "message_reactions",
  {
    messageId: uuid("message_id").notNull(),
    workspaceId: uuid("workspace_id")
      .references(() => workspaces.id, { onDelete: "cascade" })
      .notNull(),
    userId: uuid("user_id")
      .references(() => users.id, { onDelete: "cascade" })
      .notNull(),
    emoji: text("emoji").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.messageId, table.userId, table.emoji] }),
    foreignKey({
      columns: [table.messageId, table.workspaceId],
      foreignColumns: [messages.id, messages.workspaceId],
    }).onDelete("cascade"),
    check("message_reactions_emoji_bytes_check", sql`octet_length(emoji) BETWEEN 1 AND 32`),
  ],
);

export type MessageReaction = typeof messageReactions.$inferSelect;
export type NewMessageReaction = typeof messageReactions.$inferInsert;
