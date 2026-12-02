import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { messages } from "./messages.js";
import { users } from "./users.js";
import { workspaces } from "./workspaces.js";

export const polls = pgTable(
  "polls",
  {
    id: uuid("id")
      .default(sql`uuidv7()`)
      .primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    channelId: uuid("channel_id").notNull(),
    messageId: uuid("message_id")
      .notNull()
      .unique()
      .references(() => messages.id, { onDelete: "cascade" }),
    creatorId: uuid("creator_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    question: text("question").notNull(),
    isMultipleChoice: boolean("is_multiple_choice").default(false).notNull(),
    isAnonymous: boolean("is_anonymous").default(false).notNull(),
    closedAt: timestamp("closed_at", { withTimezone: true, mode: "date" }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
  },
  (table) => [
    index("idx_polls_workspace_channel").on(table.workspaceId, table.channelId, table.createdAt),
  ],
);

export const pollOptions = pgTable(
  "poll_options",
  {
    id: uuid("id")
      .default(sql`uuidv7()`)
      .primaryKey(),
    pollId: uuid("poll_id")
      .notNull()
      .references(() => polls.id, { onDelete: "cascade" }),
    text: text("text").notNull(),
    position: integer("position").default(0).notNull(),
  },
  (table) => [index("idx_poll_options_poll_pos").on(table.pollId, table.position)],
);

export const pollVotes = pgTable(
  "poll_votes",
  {
    id: uuid("id")
      .default(sql`uuidv7()`)
      .primaryKey(),
    pollId: uuid("poll_id")
      .notNull()
      .references(() => polls.id, { onDelete: "cascade" }),
    optionId: uuid("option_id")
      .notNull()
      .references(() => pollOptions.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
  },
  (table) => [
    unique("poll_votes_unique_user_option").on(table.pollId, table.optionId, table.userId),
    index("idx_poll_votes_poll_option").on(table.pollId, table.optionId),
  ],
);
