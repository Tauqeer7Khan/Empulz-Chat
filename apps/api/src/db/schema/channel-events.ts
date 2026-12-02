import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { channels } from "./channels.js";
import { messages } from "./messages.js";
import { users } from "./users.js";
import { workspaces } from "./workspaces.js";

export const channelEvents = pgTable(
  "channel_events",
  {
    id: uuid("id")
      .default(sql`uuidv7()`)
      .primaryKey(),
    workspaceId: uuid("workspace_id")
      .references(() => workspaces.id, { onDelete: "cascade" })
      .notNull(),
    channelId: uuid("channel_id").notNull(),
    seq: bigint("seq", { mode: "number" }).notNull(),
    type: text("type").notNull(),
    messageId: uuid("message_id").references(() => messages.id, { onDelete: "set null" }),
    actorUserId: uuid("actor_user_id").references(() => users.id, { onDelete: "set null" }),
    payload: jsonb("payload")
      .default(sql`'{}'::jsonb`)
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
  },
  (table) => [
    unique("channel_events_channel_seq_unique").on(table.channelId, table.seq),
    index("idx_channel_events_channel_seq").on(table.channelId, table.seq),
    foreignKey({
      columns: [table.channelId, table.workspaceId],
      foreignColumns: [channels.id, channels.workspaceId],
    }).onDelete("cascade"),
    check(
      "channel_events_type_check",
      sql`type IN ('message.created', 'message.edited', 'message.deleted', 'reaction.added', 'reaction.removed', 'pin.changed')`,
    ),
    check("channel_events_payload_object_check", sql`jsonb_typeof(payload) = 'object'`),
  ],
);

export type ChannelEventRow = typeof channelEvents.$inferSelect;
export type NewChannelEventRow = typeof channelEvents.$inferInsert;
