import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "./schema/index.js";

export function loadEnvIfPresent() {
  if (process.env.DATABASE_MIGRATION_URL && process.env.DATABASE_URL) return;
  let curr = process.cwd();
  while (curr !== "/") {
    const candidate = path.join(curr, ".env");
    if (fs.existsSync(candidate)) {
      try {
        process.loadEnvFile(candidate);
      } catch {
        // Ignore if unreadable
      }
      break;
    }
    curr = path.dirname(curr);
  }
}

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
  loadEnvIfPresent();
  const connectionString = targetUrl ?? process.env.DATABASE_MIGRATION_URL;
  if (!connectionString) {
    throw new Error(
      "DATABASE_MIGRATION_URL environment variable is required for database seed, but was not set.",
    );
  }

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

    // Seed 3 users
    const aliceId = "01936b80-0000-7000-8000-00000000000a";
    const bobId = "01936b80-0000-7000-8000-00000000000b";
    const eveId = "01936b80-0000-7000-8000-00000000000e";

    const verifiedNow = new Date();
    await db
      .insert(schema.users)
      .values([
        {
          id: aliceId,
          email: "alice@acme.test",
          displayName: "Alice",
          emailVerifiedAt: verifiedNow,
        },
        {
          id: bobId,
          email: "bob@acme.test",
          displayName: "Bob",
          emailVerifiedAt: verifiedNow,
        },
        {
          id: eveId,
          email: "eve@stark.test",
          displayName: "Eve",
          emailVerifiedAt: verifiedNow,
        },
      ])
      .onConflictDoNothing();

    // Seed memberships: Alice and Bob in Workspace A; Eve in Workspace B
    await db
      .insert(schema.workspaceMembers)
      .values([
        {
          workspaceId: workspaceAId,
          userId: aliceId,
        },
        {
          workspaceId: workspaceAId,
          userId: bobId,
        },
        {
          workspaceId: workspaceBId,
          userId: eveId,
        },
      ])
      .onConflictDoNothing();

    // eslint-disable-next-line no-console
    console.log("Database seeded successfully with test fixtures.");
  } finally {
    await client.end();
  }
}

// Direct execution
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  seed().catch((err) => {
    // eslint-disable-next-line no-console
    console.error("Seed failed:", err);
    process.exit(1);
  });
}
