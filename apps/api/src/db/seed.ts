import { fileURLToPath } from "node:url";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "./schema/index.js";

export function assertLocalhost(urlStr: string) {
  if (process.env.ALLOW_REMOTE_RESET === "1") return;
  const parsed = new URL(urlStr);
  const host = parsed.hostname;
  if (host !== "localhost" && host !== "127.0.0.1") {
    throw new Error(
      `Remote guard refusal: seed/reset scripts refuse non-localhost database host (${host}) unless ALLOW_REMOTE_RESET=1.`,
    );
  }
}

export async function seed(targetUrl?: string) {
  if (process.env.DATABASE_MIGRATION_URL) {
    assertLocalhost(process.env.DATABASE_MIGRATION_URL);
  }
  if (process.env.DATABASE_URL) {
    assertLocalhost(process.env.DATABASE_URL);
  }

  const connectionString =
    targetUrl ||
    process.env.DATABASE_MIGRATION_URL ||
    process.env.DATABASE_URL ||
    "postgresql://empulz:empulz_dev_password@localhost:5433/empulz_chat";

  assertLocalhost(connectionString);

  const client = new pg.Client({ connectionString });
  await client.connect();

  try {
    const db = drizzle(client, { schema });

    // Seed 2 workspaces with deterministic UUIDv7s
    const workspaceAId = "01936b80-0000-7000-8000-000000000001";
    const workspaceBId = "01936b80-0000-7000-8000-000000000002";

    await db
      .insert(schema.workspaces)
      .values([
        {
          id: workspaceAId,
          slug: "acme-corp",
          name: "Acme Corp",
          storageUsedBytes: 0,
          permissionsVersion: 1,
          require2fa: false,
        },
        {
          id: workspaceBId,
          slug: "stark-industries",
          name: "Stark Industries",
          storageUsedBytes: 0,
          permissionsVersion: 1,
          require2fa: false,
        },
      ])
      .onConflictDoNothing();

    // Seed 2 users with deterministic UUIDv7s
    const userAId = "01936b80-0001-7000-8000-000000000001";
    const userBId = "01936b80-0001-7000-8000-000000000002";

    await db
      .insert(schema.users)
      .values([
        {
          id: userAId,
          email: "alice@example.com",
          displayName: "Alice",
          totpEnabled: false,
        },
        {
          id: userBId,
          email: "bob@example.com",
          displayName: "Bob",
          totpEnabled: false,
        },
      ])
      .onConflictDoNothing();

    // Seed memberships: Alice in Acme Corp, Bob in Stark Industries
    await db
      .insert(schema.workspaceMembers)
      .values([
        {
          workspaceId: workspaceAId,
          userId: userAId,
          isGuest: false,
        },
        {
          workspaceId: workspaceBId,
          userId: userBId,
          isGuest: false,
        },
      ])
      .onConflictDoNothing();

    // eslint-disable-next-line no-console
    console.log("Database seeded successfully (idempotent ON CONFLICT DO NOTHING).");
  } finally {
    await client.end();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  seed().catch((err) => {
    // eslint-disable-next-line no-console
    console.error("Seed failed:", err.message);
    process.exit(1);
  });
}
