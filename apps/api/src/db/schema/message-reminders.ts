import { sql } from "drizzle-orm";
import { index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { messages } from "./messages.js";
import { users } from "./users.js";
import { workspaces } from "./workspaces.js";

export const messageReminders = pgTable(
  "message_reminders",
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
    dueAt: timestamp("due_at", { withTimezone: true, mode: "date" }).notNull(),
    status: text("status").default("pending").notNull(),
    bullmqJobId: text("bullmq_job_id"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
  },
  (table) => [
    index("idx_message_reminders_due").on(table.status, table.dueAt),
    index("idx_message_reminders_workspace_user").on(
      table.workspaceId,
      table.userId,
      table.status,
      table.dueAt,
    ),
  ],
);

export type MessageReminder = typeof messageReminders.$inferSelect;
export type NewMessageReminder = typeof messageReminders.$inferInsert;
