import { sql } from "drizzle-orm";
import { index, integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { channels } from "./channels.js";
import { messages } from "./messages.js";
import { users } from "./users.js";
import { workspaces } from "./workspaces.js";

export interface AiSummaryActionItem {
  task: string;
  assignee?: string;
  messageId?: string;
}

export const aiSummaries = pgTable(
  "ai_summaries",
  {
    id: uuid("id")
      .default(sql`gen_random_uuid()`)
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
    messageCount: integer("message_count").default(0).notNull(),
    fromMessageId: uuid("from_message_id").references(() => messages.id, {
      onDelete: "set null",
    }),
    toMessageId: uuid("to_message_id").references(() => messages.id, {
      onDelete: "set null",
    }),
    summaryMarkdown: text("summary_markdown").notNull(),
    keyDecisions: jsonb("key_decisions")
      .$type<string[]>()
      .default(sql`'[]'::jsonb`)
      .notNull(),
    actionItems: jsonb("action_items")
      .$type<AiSummaryActionItem[]>()
      .default(sql`'[]'::jsonb`)
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
  },
  (table) => [
    index("idx_ai_summaries_channel_time").on(
      table.workspaceId,
      table.channelId,
      table.createdAt.desc(),
    ),
  ],
);

export type AiSummary = typeof aiSummaries.$inferSelect;
export type NewAiSummary = typeof aiSummaries.$inferInsert;
