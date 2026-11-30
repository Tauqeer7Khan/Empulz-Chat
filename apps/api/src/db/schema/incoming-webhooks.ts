import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { channels } from "./channels.js";
import { users } from "./users.js";
import { workspaces } from "./workspaces.js";

export const incomingWebhooks = pgTable(
  "incoming_webhooks",
  {
    id: uuid("id")
      .default(sql`uuidv7()`)
      .primaryKey(),
    workspaceId: uuid("workspace_id")
      .references(() => workspaces.id, { onDelete: "cascade" })
      .notNull(),
    channelId: uuid("channel_id")
      .references(() => channels.id, { onDelete: "cascade" })
      .notNull(),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    name: varchar("name", { length: 64 }).notNull(),
    avatarUrl: text("avatar_url"),
    tokenHash: text("token_hash").notNull(),
    tokenPrefix: varchar("token_prefix", { length: 16 }).notNull(),
    isActive: boolean("is_active").default(true).notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true, mode: "date" }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
  },
  (table) => [
    index("idx_webhooks_workspace").on(table.workspaceId),
    uniqueIndex("idx_webhooks_token_hash").on(table.tokenHash),
  ],
);

export type IncomingWebhook = typeof incomingWebhooks.$inferSelect;
export type NewIncomingWebhook = typeof incomingWebhooks.$inferInsert;
