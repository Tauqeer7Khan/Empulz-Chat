import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  pgTable,
  timestamp,
  unique,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { workspaces } from "./workspaces.js";

export const channelCategories = pgTable(
  "channel_categories",
  {
    id: uuid("id")
      .default(sql`uuidv7()`)
      .primaryKey(),
    workspaceId: uuid("workspace_id")
      .references(() => workspaces.id, { onDelete: "cascade" })
      .notNull(),
    name: varchar("name", { length: 64 }).notNull(),
    position: integer("position").default(0).notNull(),
    isCollapsedDefault: boolean("is_collapsed_default").default(false).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
  },
  (table) => [
    unique("channel_categories_workspace_name_unique").on(table.workspaceId, table.name),
    index("idx_channel_categories_workspace_pos").on(table.workspaceId, table.position),
  ],
);

export type ChannelCategory = typeof channelCategories.$inferSelect;
export type NewChannelCategory = typeof channelCategories.$inferInsert;
