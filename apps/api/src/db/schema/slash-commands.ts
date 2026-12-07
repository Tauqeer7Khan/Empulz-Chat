import { sql } from "drizzle-orm";
import { boolean, index, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { users } from "./users.js";
import { workspaces } from "./workspaces.js";

export const slashCommands = pgTable(
  "slash_commands",
  {
    id: uuid("id")
      .default(sql`gen_random_uuid()`)
      .primaryKey(),
    workspaceId: uuid("workspace_id")
      .references(() => workspaces.id, { onDelete: "cascade" })
      .notNull(),
    command: text("command").notNull(),
    description: text("description").notNull(),
    usageHint: text("usage_hint"),
    webhookUrl: text("webhook_url").notNull(),
    signingSecret: text("signing_secret").notNull(),
    isActive: boolean("is_active").default(true).notNull(),
    createdBy: uuid("created_by")
      .references(() => users.id, { onDelete: "cascade" })
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
  },
  (table) => [
    unique("slash_commands_workspace_id_command_key").on(table.workspaceId, table.command),
    index("idx_slash_commands_workspace").on(table.workspaceId, table.isActive),
  ],
);

export type SlashCommand = typeof slashCommands.$inferSelect;
export type NewSlashCommand = typeof slashCommands.$inferInsert;
