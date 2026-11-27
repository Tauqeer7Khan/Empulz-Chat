import { pgTable, uuid, integer, timestamp, primaryKey, foreignKey } from "drizzle-orm/pg-core";
import { channels } from "./channels.js";
import { workspaces } from "./workspaces.js";
import { users } from "./users.js";

export const channelMembers = pgTable(
  "channel_members",
  {
    channelId: uuid("channel_id").notNull(),
    workspaceId: uuid("workspace_id")
      .references(() => workspaces.id, { onDelete: "cascade" })
      .notNull(),
    userId: uuid("user_id")
      .references(() => users.id, { onDelete: "cascade" })
      .notNull(),
    joinedAt: timestamp("joined_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
    lastReadMessageId: uuid("last_read_message_id"),
    unreadMentionCount: integer("unread_mention_count").default(0).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.channelId, table.userId] }),
    foreignKey({
      columns: [table.channelId, table.workspaceId],
      foreignColumns: [channels.id, channels.workspaceId],
    }).onDelete("cascade"),
  ],
);

export type ChannelMember = typeof channelMembers.$inferSelect;
export type NewChannelMember = typeof channelMembers.$inferInsert;
