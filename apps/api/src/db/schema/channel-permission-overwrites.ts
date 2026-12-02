import { sql } from "drizzle-orm";
import { check, index, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { workspaces } from "./workspaces.js";
import { channels } from "./channels.js";
import { channelCategories } from "./channel-categories.js";

export const channelPermissionOverwrites = pgTable(
  "channel_permission_overwrites",
  {
    id: uuid("id")
      .default(sql`uuidv7()`)
      .primaryKey(),
    workspaceId: uuid("workspace_id")
      .references(() => workspaces.id, { onDelete: "cascade" })
      .notNull(),
    channelId: uuid("channel_id").references(() => channels.id, { onDelete: "cascade" }),
    categoryId: uuid("category_id").references(() => channelCategories.id, { onDelete: "cascade" }),
    targetType: text("target_type").notNull(),
    targetId: uuid("target_id").notNull(),
    allowPermissions: text("allow_permissions").default("0").notNull(),
    denyPermissions: text("deny_permissions").default("0").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
  },
  (table) => [
    unique("channel_overwrites_target_unique").on(
      table.workspaceId,
      table.channelId,
      table.categoryId,
      table.targetType,
      table.targetId,
    ),
    index("idx_channel_perm_overwrites_channel").on(table.workspaceId, table.channelId),
    index("idx_channel_perm_overwrites_category").on(table.workspaceId, table.categoryId),
    check("channel_overwrites_target_type_check", sql`target_type IN ('role', 'user')`),
  ],
);

export type ChannelPermissionOverwrite = typeof channelPermissionOverwrites.$inferSelect;
export type NewChannelPermissionOverwrite = typeof channelPermissionOverwrites.$inferInsert;
