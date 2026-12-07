import { boolean, jsonb, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { channels } from "./channels.js";
import { users } from "./users.js";
import { workspaces } from "./workspaces.js";

export const userKeywordAlerts = pgTable(
  "user_keyword_alerts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    keyword: text("keyword").notNull(),
    isCaseSensitive: boolean("is_case_sensitive").default(false).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
  },
  (table) => [
    unique("user_keyword_alerts_user_workspace_keyword_unique").on(
      table.userId,
      table.workspaceId,
      table.keyword,
    ),
  ],
);

export const notificationSchedules = pgTable("notification_schedules", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  enabled: boolean("enabled").default(false).notNull(),
  timezone: text("timezone").default("UTC").notNull(),
  schedule: jsonb("schedule").default({}).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
});

export const userOutOfOffice = pgTable("user_out_of_office", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  enabled: boolean("enabled").default(false).notNull(),
  message: text("message").default("I am currently out of office.").notNull(),
  startTime: timestamp("start_time", { withTimezone: true, mode: "date" }),
  endTime: timestamp("end_time", { withTimezone: true, mode: "date" }),
  statusEmoji: text("status_emoji").default("🌴").notNull(),
  autoSyncGcal: boolean("auto_sync_gcal").default(true).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
});

export const notifications = pgTable("notifications", {
  id: uuid("id").defaultRandom().primaryKey(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  workspaceId: uuid("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  channelId: uuid("channel_id").references(() => channels.id, { onDelete: "cascade" }),
  messageId: uuid("message_id"),
  reason: text("reason").notNull(),
  metadata: jsonb("metadata").default({}).notNull(),
  readAt: timestamp("read_at", { withTimezone: true, mode: "date" }),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
});

export type UserKeywordAlert = typeof userKeywordAlerts.$inferSelect;
export type NotificationSchedule = typeof notificationSchedules.$inferSelect;
export type UserOutOfOffice = typeof userOutOfOffice.$inferSelect;
export type InAppNotification = typeof notifications.$inferSelect;
