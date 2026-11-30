import { sql } from "drizzle-orm";
import type { CanvasContent } from "@empulz/shared";
import {
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { channelCanvases } from "./channel-canvases.js";
import { users } from "./users.js";
import { workspaces } from "./workspaces.js";

export const canvasVersions = pgTable(
  "canvas_versions",
  {
    id: uuid("id")
      .default(sql`uuidv7()`)
      .primaryKey(),
    workspaceId: uuid("workspace_id")
      .references(() => workspaces.id, { onDelete: "cascade" })
      .notNull(),
    canvasId: uuid("canvas_id").notNull(),
    content: jsonb("content").$type<CanvasContent>().notNull(),
    version: integer("version").notNull(),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
  },
  (table) => [
    unique("canvas_versions_canvas_version_unique").on(table.canvasId, table.version),
    foreignKey({
      columns: [table.canvasId, table.workspaceId],
      foreignColumns: [channelCanvases.id, channelCanvases.workspaceId],
    }).onDelete("cascade"),
    index("idx_canvas_versions_canvas_id_desc").on(table.canvasId, table.id.desc()),
    check("canvas_versions_version_check", sql`version >= 1`),
    check(
      "canvas_versions_content_check",
      sql`jsonb_typeof(content) = 'object' AND content->>'format' = 'markdown-lite' AND jsonb_typeof(content->'text') = 'string' AND length(content->>'text') <= 100000`,
    ),
  ],
);

export type CanvasVersion = typeof canvasVersions.$inferSelect;
export type NewCanvasVersion = typeof canvasVersions.$inferInsert;
