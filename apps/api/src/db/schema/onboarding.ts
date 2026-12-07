import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { users } from "./users.js";
import { workspaces } from "./workspaces.js";

export const workspaceOnboardingSteps = pgTable(
  "workspace_onboarding_steps",
  {
    id: uuid("id")
      .default(sql`gen_random_uuid()`)
      .primaryKey(),
    workspaceId: uuid("workspace_id")
      .references(() => workspaces.id, { onDelete: "cascade" })
      .notNull(),
    stepKey: text("step_key").notNull(),
    title: text("title").notNull(),
    description: text("description").notNull(),
    targetUrl: text("target_url"),
    sortOrder: integer("sort_order").default(0).notNull(),
    isRequired: boolean("is_required").default(false).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
  },
  (table) => [
    unique("workspace_onboarding_steps_workspace_id_step_key_key").on(
      table.workspaceId,
      table.stepKey,
    ),
    index("idx_workspace_onboarding_steps_workspace_order").on(table.workspaceId, table.sortOrder),
  ],
);

export const userOnboardingProgress = pgTable(
  "user_onboarding_progress",
  {
    id: uuid("id")
      .default(sql`gen_random_uuid()`)
      .primaryKey(),
    workspaceId: uuid("workspace_id")
      .references(() => workspaces.id, { onDelete: "cascade" })
      .notNull(),
    userId: uuid("user_id")
      .references(() => users.id, { onDelete: "cascade" })
      .notNull(),
    stepKey: text("step_key").notNull(),
    completedAt: timestamp("completed_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    unique("user_onboarding_progress_workspace_id_user_id_step_key_key").on(
      table.workspaceId,
      table.userId,
      table.stepKey,
    ),
    index("idx_user_onboarding_progress_workspace_user").on(table.workspaceId, table.userId),
  ],
);

export type WorkspaceOnboardingStep = typeof workspaceOnboardingSteps.$inferSelect;
export type NewWorkspaceOnboardingStep = typeof workspaceOnboardingSteps.$inferInsert;
export type UserOnboardingProgress = typeof userOnboardingProgress.$inferSelect;
export type NewUserOnboardingProgress = typeof userOnboardingProgress.$inferInsert;
