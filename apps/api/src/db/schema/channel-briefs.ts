import { pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { channels } from "./channels.js";
import { users } from "./users.js";
import { workspaces } from "./workspaces.js";

export const channelBriefs = pgTable(
  "channel_briefs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    channelId: uuid("channel_id")
      .notNull()
      .references(() => channels.id, { onDelete: "cascade" }),
    content: text("content").notNull(),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
  },
  (table) => [
    unique("channel_briefs_workspace_channel_unique").on(table.workspaceId, table.channelId),
  ],
);

export type ChannelBrief = typeof channelBriefs.$inferSelect;
export type NewChannelBrief = typeof channelBriefs.$inferInsert;
