import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { assertLocalhost, loadEnvIfPresent } from "./seed.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export async function runMigrations(migrationUrl?: string) {
  loadEnvIfPresent();
  const connectionString = migrationUrl ?? process.env.DATABASE_MIGRATION_URL;
  if (!connectionString) {
    throw new Error(
      "DATABASE_MIGRATION_URL environment variable is required to run migrations, but was not set.",
    );
  }

  assertLocalhost(connectionString);

  const client = new pg.Client({ connectionString });
  await client.connect();

  try {
    const db = drizzle(client);
    const migrationsFolder = path.resolve(__dirname, "../../drizzle");
    await migrate(db, { migrationsFolder });
    // eslint-disable-next-line no-console
    console.log("Migrations successfully applied from", migrationsFolder);
  } finally {
    await client.end();
  }
}

// Direct execution
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runMigrations().catch((err) => {
    // eslint-disable-next-line no-console
    console.error("Migration failed:", err);
    process.exit(1);
  });
}
