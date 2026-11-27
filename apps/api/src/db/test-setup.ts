import { fileURLToPath } from "node:url";
import pg from "pg";
import { assertLocalhost } from "./seed.js";
import { runMigrations } from "./migrate.js";

export function getTestMigrationUrl(): string {
  const baseMigrationUrl =
    process.env.DATABASE_MIGRATION_URL ||
    "postgresql://empulz:empulz_dev_password@localhost:5433/empulz_chat";

  const url = new URL(baseMigrationUrl);
  url.pathname = "/empulz_chat_test";
  return url.toString();
}

export function getTestRuntimeUrl(): string {
  const baseRuntimeUrl =
    process.env.DATABASE_URL ||
    "postgresql://empulz_app:empulz_app_dev_password@localhost:5433/empulz_chat";

  const url = new URL(baseRuntimeUrl);
  url.pathname = "/empulz_chat_test";
  return url.toString();
}

export async function setupTestDatabase() {
  const baseMigrationUrl =
    process.env.DATABASE_MIGRATION_URL ||
    "postgresql://empulz:empulz_dev_password@localhost:5433/empulz_chat";

  assertLocalhost(baseMigrationUrl);

  // Connect to base database to create empulz_chat_test if not exists
  const adminClient = new pg.Client({ connectionString: baseMigrationUrl });
  await adminClient.connect();

  try {
    const checkDb = await adminClient.query(
      "SELECT 1 FROM pg_database WHERE datname = 'empulz_chat_test'",
    );

    if (checkDb.rowCount === 0) {
      await adminClient.query("CREATE DATABASE empulz_chat_test");
      // eslint-disable-next-line no-console
      console.log("Created test database empulz_chat_test.");
    } else {
      // eslint-disable-next-line no-console
      console.log("Test database empulz_chat_test already exists.");
    }

    // Grant connect to empulz_app on test database
    await adminClient.query("GRANT CONNECT ON DATABASE empulz_chat_test TO empulz_app");
  } finally {
    await adminClient.end();
  }

  // Run migrations on empulz_chat_test
  const testMigrationUrl = getTestMigrationUrl();
  await runMigrations(testMigrationUrl);
  // eslint-disable-next-line no-console
  console.log("Test database setup complete and migrations applied.");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  setupTestDatabase().catch((err) => {
    // eslint-disable-next-line no-console
    console.error("Test setup failed:", err.message);
    process.exit(1);
  });
}
