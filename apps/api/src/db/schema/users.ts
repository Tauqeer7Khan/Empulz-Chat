import { sql } from "drizzle-orm";
import { pgTable, uuid, varchar, text, boolean, timestamp, index } from "drizzle-orm/pg-core";

// CRITICAL SECURITY RULE (Step 0.3):
// API must never query users unscoped; access goes through workspace_members.
// users is a global table without workspace_id, so RLS is not applied to it in this step.
// Least-privileged role empulz_app is granted only SELECT, INSERT, UPDATE on users (NO DELETE).
export const users = pgTable(
  "users",
  {
    id: uuid("id")
      .default(sql`uuidv7()`)
      .primaryKey(),
    email: varchar("email", { length: 255 }).notNull().unique(),
    emailVerifiedAt: timestamp("email_verified_at", { withTimezone: true, mode: "date" }),
    passwordHash: text("password_hash"),
    displayName: varchar("display_name", { length: 128 }).notNull(),
    avatarUrl: text("avatar_url"),
    totpEnabled: boolean("totp_enabled").default(false).notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true, mode: "date" }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
  },
  (table) => [
    index("idx_users_deleted_at_not_null")
      .on(table.deletedAt)
      .where(sql`deleted_at IS NOT NULL`),
  ],
);

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
