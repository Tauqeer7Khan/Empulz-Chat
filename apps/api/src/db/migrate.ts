import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { assertLocalhost } from "./seed.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export async function runMigrations(migrationUrl?: string) {
  const connectionString =
    migrationUrl ||
    process.env.DATABASE_MIGRATION_URL ||
    "postgresql://empulz:empulz_dev_password@localhost:5433/empulz_chat";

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
