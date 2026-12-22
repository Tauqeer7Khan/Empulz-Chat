import { sql } from "drizzle-orm";
import { boolean, index, integer, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { users } from "./users.js";
import { workspaces } from "./workspaces.js";

export const userCalendarConnections = pgTable(
  "user_calendar_connections",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id").references(() => workspaces.id, { onDelete: "cascade" }),
    googleEmail: text("google_email").notNull(),
    encryptedRefreshToken: text("encrypted_refresh_token").notNull(),
    encryptedAccessToken: text("encrypted_access_token"),
    tokenExpiresAt: timestamp("token_expires_at", { withTimezone: true, mode: "date" }),
    syncToken: text("sync_token"),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true, mode: "date" }),
    remindersEnabled: boolean("reminders_enabled").default(true).notNull(),
    reminderLeadMinutes: integer("reminder_lead_minutes").default(60).notNull(),
    reminderSoundEnabled: boolean("reminder_sound_enabled").default(true).notNull(),
    dailyDigestEnabled: boolean("daily_digest_enabled").default(true).notNull(),
    dailyDigestTime: text("daily_digest_time").default("08:00").notNull(),
    dailyDigestTimezone: text("daily_digest_timezone").default("UTC").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
  },
  (table) => [
    unique("user_calendar_connections_user_email_unique").on(table.userId, table.googleEmail),
    index("idx_user_calendar_connections_digest_enabled")
      .on(table.userId)
      .where(sql`daily_digest_enabled = true`),
  ],
);

export type UserCalendarConnection = typeof userCalendarConnections.$inferSelect;
export type NewUserCalendarConnection = typeof userCalendarConnections.$inferInsert;
