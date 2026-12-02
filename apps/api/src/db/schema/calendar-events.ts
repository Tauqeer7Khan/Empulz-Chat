import { boolean, index, jsonb, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { userCalendarConnections } from "./calendar-connections.js";
import { users } from "./users.js";

export interface CalendarEventAttendee {
  email?: string;
  displayName?: string;
  responseStatus?: string;
  self?: boolean;
}

export const calendarEventsCache = pgTable(
  "calendar_events_cache",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => userCalendarConnections.id, { onDelete: "cascade" }),
    googleEventId: text("google_event_id").notNull(),
    summary: text("summary").notNull(),
    description: text("description"),
    location: text("location"),
    meetingLink: text("meeting_link"),
    startTime: timestamp("start_time", { withTimezone: true, mode: "date" }).notNull(),
    endTime: timestamp("end_time", { withTimezone: true, mode: "date" }).notNull(),
    isAllDay: boolean("is_all_day").default(false).notNull(),
    status: text("status").default("confirmed").notNull(),
    attendees: jsonb("attendees").$type<CalendarEventAttendee[]>().default([]),
    reminderSentAt: timestamp("reminder_sent_at", { withTimezone: true, mode: "date" }),
    lastDigestDate: text("last_digest_date"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
  },
  (table) => [
    unique("calendar_events_cache_user_event_unique").on(table.userId, table.googleEventId),
    index("idx_calendar_events_cache_user_start").on(table.userId, table.startTime),
    index("idx_calendar_events_cache_start_reminder").on(table.startTime, table.reminderSentAt),
    index("idx_calendar_events_cache_connection").on(table.connectionId),
  ],
);

export type CalendarEventCacheRow = typeof calendarEventsCache.$inferSelect;
export type NewCalendarEventCacheRow = typeof calendarEventsCache.$inferInsert;
