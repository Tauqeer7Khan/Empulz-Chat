import { sql } from "drizzle-orm";
import {
  pgTable,
  uuid,
  text,
  jsonb,
  timestamp,
  unique,
  foreignKey,
  index,
} from "drizzle-orm/pg-core";
import { workspaces } from "./workspaces.js";
import { channels } from "./channels.js";
import { messages } from "./messages.js";

export const linkUnfurls = pgTable(
  "link_unfurls",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    messageId: uuid("message_id").notNull(),
    channelId: uuid("channel_id").notNull(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    url: text("url").notNull(),
    provider: text("provider").default("github").notNull(),
    kind: text("kind").notNull(),
    title: text("title").notNull(),
    subtitle: text("subtitle"),
    state: text("state"),
    metadata: jsonb("metadata")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    unique("link_unfurls_message_url_unique").on(t.messageId, t.url),
    foreignKey({
      columns: [t.messageId, t.workspaceId],
      foreignColumns: [messages.id, messages.workspaceId],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.channelId, t.workspaceId],
      foreignColumns: [channels.id, channels.workspaceId],
    }).onDelete("cascade"),
    index("idx_link_unfurls_message_id").on(t.messageId),
  ],
);
