import { sql } from "drizzle-orm";
import type { CanvasContent } from "@empulz/shared";
import {
  check,
  foreignKey,
  integer,
  jsonb,
  pgTable,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { channels } from "./channels.js";
import { users } from "./users.js";
import { workspaces } from "./workspaces.js";

export const channelCanvases = pgTable(
  "channel_canvases",
  {
    id: uuid("id")
      .default(sql`uuidv7()`)
      .primaryKey(),
    workspaceId: uuid("workspace_id")
      .references(() => workspaces.id, { onDelete: "cascade" })
      .notNull(),
    channelId: uuid("channel_id").notNull(),
    content: jsonb("content").$type<CanvasContent>().notNull(),
    version: integer("version").notNull(),
    updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
  },
  (table) => [
    unique("channel_canvases_channel_unique").on(table.channelId),
    unique("channel_canvases_id_workspace_unique").on(table.id, table.workspaceId),
    foreignKey({
      columns: [table.channelId, table.workspaceId],
      foreignColumns: [channels.id, channels.workspaceId],
    }).onDelete("cascade"),
    check("channel_canvases_version_check", sql`version >= 1`),
    check(
      "channel_canvases_content_check",
      sql`jsonb_typeof(content) = 'object' AND content->>'format' = 'markdown-lite' AND jsonb_typeof(content->'text') = 'string' AND length(content->>'text') <= 100000`,
    ),
  ],
);

export type ChannelCanvas = typeof channelCanvases.$inferSelect;
export type NewChannelCanvas = typeof channelCanvases.$inferInsert;
