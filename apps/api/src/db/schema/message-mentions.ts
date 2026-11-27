import { pgTable, uuid, primaryKey, foreignKey } from "drizzle-orm/pg-core";
import { workspaces } from "./workspaces.js";
import { channels } from "./channels.js";
import { messages } from "./messages.js";
import { users } from "./users.js";

export const messageMentions = pgTable(
  "message_mentions",
  {
    messageId: uuid("message_id").notNull(),
    workspaceId: uuid("workspace_id")
      .references(() => workspaces.id, { onDelete: "cascade" })
      .notNull(),
    channelId: uuid("channel_id").notNull(),
    userId: uuid("user_id")
      .references(() => users.id, { onDelete: "cascade" })
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.messageId, table.userId] }),
    foreignKey({
      columns: [table.messageId, table.workspaceId],
      foreignColumns: [messages.id, messages.workspaceId],
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.channelId, table.workspaceId],
      foreignColumns: [channels.id, channels.workspaceId],
    }).onDelete("cascade"),
  ],
);

export type MessageMention = typeof messageMentions.$inferSelect;
export type NewMessageMention = typeof messageMentions.$inferInsert;
