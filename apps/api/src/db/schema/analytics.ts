import { sql } from "drizzle-orm";
import { date, index, integer, jsonb, pgTable, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { workspaces } from "./workspaces.js";

export interface TopAnalyticsChannel {
  channelId: string;
  name: string;
  messageCount: number;
}

export const analyticsDailyRollups = pgTable(
  "analytics_daily_rollups",
  {
    id: uuid("id")
      .default(sql`gen_random_uuid()`)
      .primaryKey(),
    workspaceId: uuid("workspace_id")
      .references(() => workspaces.id, { onDelete: "cascade" })
      .notNull(),
    date: date("date", { mode: "string" }).notNull(),
    dailyActiveUsers: integer("daily_active_users").default(0).notNull(),
    totalMessages: integer("total_messages").default(0).notNull(),
    publicMessages: integer("public_messages").default(0).notNull(),
    privateMessages: integer("private_messages").default(0).notNull(),
    dmMessages: integer("dm_messages").default(0).notNull(),
    filesUploaded: integer("files_uploaded").default(0).notNull(),
    topChannels: jsonb("top_channels")
      .$type<TopAnalyticsChannel[]>()
      .default(sql`'[]'::jsonb`)
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
  },
  (table) => [
    unique("analytics_daily_rollups_workspace_id_date_key").on(table.workspaceId, table.date),
    index("idx_analytics_workspace_date").on(table.workspaceId, table.date),
  ],
);

export type AnalyticsDailyRollup = typeof analyticsDailyRollups.$inferSelect;
export type NewAnalyticsDailyRollup = typeof analyticsDailyRollups.$inferInsert;
