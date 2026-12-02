import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { channelCategories } from "./channel-categories.js";
import { workspaces } from "./workspaces.js";
import { users } from "./users.js";

export const channels = pgTable(
  "channels",
  {
    id: uuid("id")
      .default(sql`uuidv7()`)
      .primaryKey(),
    workspaceId: uuid("workspace_id")
      .references(() => workspaces.id, { onDelete: "cascade" })
      .notNull(),
    categoryId: uuid("category_id").references(() => channelCategories.id, {
      onDelete: "set null",
    }),
    type: text("type").notNull(), // 'public' | 'private' | 'dm'
    name: varchar("name", { length: 80 }),
    topic: varchar("topic", { length: 250 }),
    description: varchar("description", { length: 1000 }),
    isAnnouncement: boolean("is_announcement").default(false).notNull(),
    isDefault: boolean("is_default").default(false).notNull(),
    isGroupDm: boolean("is_group_dm").default(false).notNull(),
    slowModeSeconds: integer("slow_mode_seconds").default(0).notNull(),
    position: integer("position").default(0).notNull(),
    createdBy: uuid("created_by")
      .references(() => users.id, { onDelete: "cascade" })
      .notNull(),
    dmHash: text("dm_hash"),
    lastMessageId: uuid("last_message_id"),
    lastMessageAt: timestamp("last_message_at", { withTimezone: true, mode: "date" }),
    lastSeq: bigint("last_seq", { mode: "number" }).default(0).notNull(),
    archivedAt: timestamp("archived_at", { withTimezone: true, mode: "date" }),
    archivedBy: uuid("archived_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
  },
  (table) => [
    unique("channels_id_workspace_id_unique").on(table.id, table.workspaceId),
    index("idx_channels_workspace_archived").on(table.workspaceId, table.archivedAt),
    index("idx_channels_group_dm")
      .on(table.workspaceId)
      .where(sql`is_group_dm = true`),
    check(
      "channels_dm_and_name_check",
      sql`(type = 'dm' AND is_group_dm = false AND name IS NULL AND dm_hash IS NOT NULL) OR (type = 'dm' AND is_group_dm = true AND dm_hash IS NULL) OR (type <> 'dm' AND is_group_dm = false AND name ~ '^[a-z0-9][a-z0-9_-]{0,79}$' AND dm_hash IS NULL)`,
    ),
  ],
);

export type Channel = typeof channels.$inferSelect;
export type NewChannel = typeof channels.$inferInsert;
