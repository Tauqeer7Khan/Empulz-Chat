import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  index,
  pgTable,
  uuid,
  text,
  integer,
  jsonb,
  timestamp,
  unique,
  foreignKey,
  check,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import type { MessageBlock } from "@empulz/shared";
import { workspaces } from "./workspaces.js";
import { channels } from "./channels.js";
import { users } from "./users.js";

export const messages = pgTable(
  "messages",
  {
    id: uuid("id")
      .default(sql`uuidv7()`)
      .primaryKey(),
    workspaceId: uuid("workspace_id")
      .references(() => workspaces.id, { onDelete: "cascade" })
      .notNull(),
    channelId: uuid("channel_id").notNull(),
    seq: bigint("seq", { mode: "number" }).notNull(),
    authorId: uuid("author_id")
      .references(() => users.id, { onDelete: "cascade" })
      .notNull(),
    clientMsgId: uuid("client_msg_id").notNull(),
    kind: text("kind").default("user").notNull(), // 'user' | 'system' | 'poll'
    body: text("body").notNull(),
    metadata: jsonb("metadata"),
    parentId: uuid("parent_id").references((): AnyPgColumn => messages.id, {
      onDelete: "cascade",
    }),
    replyCount: integer("reply_count").default(0).notNull(),
    lastReplyAt: timestamp("last_reply_at", { withTimezone: true, mode: "date" }),
    pinnedAt: timestamp("pinned_at", { withTimezone: true, mode: "date" }),
    pinnedBy: uuid("pinned_by").references(() => users.id, { onDelete: "set null" }),
    editedAt: timestamp("edited_at", { withTimezone: true, mode: "date" }),
    deletedAt: timestamp("deleted_at", { withTimezone: true, mode: "date" }),
    ephemeralExpiresAt: timestamp("ephemeral_expires_at", { withTimezone: true, mode: "date" }),
    isOneTimeView: boolean("is_one_time_view").default(false).notNull(),
    oneTimeViewedAt: timestamp("one_time_viewed_at", { withTimezone: true, mode: "date" }),
    encryptedSecretPayload: text("encrypted_secret_payload"),
    forwardedFromMessageId: uuid("forwarded_from_message_id").references(
      (): AnyPgColumn => messages.id,
      { onDelete: "set null" },
    ),
    blocks: jsonb("blocks").$type<MessageBlock[] | null>(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
  },
  (table) => [
    unique("messages_id_workspace_id_unique").on(table.id, table.workspaceId),
    unique("messages_channel_author_client_unique").on(
      table.channelId,
      table.authorId,
      table.clientMsgId,
    ),
    index("idx_messages_workspace_created_at").on(table.workspaceId, table.createdAt),
    foreignKey({
      columns: [table.channelId, table.workspaceId],
      foreignColumns: [channels.id, channels.workspaceId],
    }).onDelete("cascade"),
    check("messages_kind_check", sql`kind IN ('user', 'system', 'poll')`),
    check("messages_body_length_check", sql`char_length(body) <= 4000`),
  ],
);

export type Message = typeof messages.$inferSelect;
export type NewMessage = typeof messages.$inferInsert;
