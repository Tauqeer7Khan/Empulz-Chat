import { sql } from "drizzle-orm";
import { boolean, index, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { roles } from "./roles.js";
import { users } from "./users.js";
import { workspaces } from "./workspaces.js";

export const emailDomainRules = pgTable(
  "email_domain_rules",
  {
    id: uuid("id")
      .default(sql`gen_random_uuid()`)
      .primaryKey(),
    workspaceId: uuid("workspace_id")
      .references(() => workspaces.id, { onDelete: "cascade" })
      .notNull(),
    domain: text("domain").notNull(),
    autoJoinEnabled: boolean("auto_join_enabled").default(true).notNull(),
    defaultRoleId: uuid("default_role_id").references(() => roles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
  },
  (table) => [
    unique("email_domain_rules_workspace_id_domain_key").on(table.workspaceId, table.domain),
    index("idx_email_domain_rules_domain").on(table.domain),
  ],
);

export const inviteAllowlist = pgTable(
  "invite_allowlist",
  {
    id: uuid("id")
      .default(sql`gen_random_uuid()`)
      .primaryKey(),
    workspaceId: uuid("workspace_id")
      .references(() => workspaces.id, { onDelete: "cascade" })
      .notNull(),
    domainOrEmail: text("domain_or_email").notNull(),
    createdBy: uuid("created_by")
      .references(() => users.id, { onDelete: "cascade" })
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
  },
  (table) => [
    unique("invite_allowlist_workspace_id_domain_or_email_key").on(
      table.workspaceId,
      table.domainOrEmail,
    ),
    index("idx_invite_allowlist_workspace").on(table.workspaceId),
  ],
);

export type EmailDomainRule = typeof emailDomainRules.$inferSelect;
export type NewEmailDomainRule = typeof emailDomainRules.$inferInsert;
export type InviteAllowlistEntry = typeof inviteAllowlist.$inferSelect;
export type NewInviteAllowlistEntry = typeof inviteAllowlist.$inferInsert;
