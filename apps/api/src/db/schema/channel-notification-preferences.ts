import { sql } from "drizzle-orm";
import { check, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { workspaces } from "./workspaces.js";
import { channels } from "./channels.js";
import { users } from "./users.js";

export const channelNotificationPreferences = pgTable(
  "channel_notification_preferences",
  {
    id: uuid("id")
      .default(sql`uuidv7()`)
      .primaryKey(),
    workspaceId: uuid("workspace_id")
      .references(() => workspaces.id, { onDelete: "cascade" })
      .notNull(),
    channelId: uuid("channel_id")
      .references(() => channels.id, { onDelete: "cascade" })
      .notNull(),
    userId: uuid("user_id")
      .references(() => users.id, { onDelete: "cascade" })
      .notNull(),
    level: text("level").default("all").notNull(),
    mutedUntil: timestamp("muted_until", { withTimezone: true, mode: "date" }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("idx_channel_notif_pref_user_channel").on(table.userId, table.channelId),
    check("chk_channel_notif_level", sql`level IN ('all', 'mentions_only', 'nothing', 'muted')`),
  ],
);

export type ChannelNotificationPreference = typeof channelNotificationPreferences.$inferSelect;
export type NewChannelNotificationPreference = typeof channelNotificationPreferences.$inferInsert;
