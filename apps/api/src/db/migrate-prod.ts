import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { loadEnvIfPresent } from "./seed.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const EXPECTED_MIGRATION_COUNT = 38;

async function ensurePostgresPrerequisites(client: pg.Client): Promise<void> {
  // 1. Polyfill uuidv7() on PostgreSQL < 18 (e.g. Supabase PG 15-17)
  await client.query(`
    DO $$
    BEGIN
      IF to_regprocedure('uuidv7()') IS NULL THEN
        CREATE FUNCTION public.uuidv7() RETURNS uuid
        AS $fn$
          WITH raw AS (
            SELECT overlay(
              decode(replace(gen_random_uuid()::text, '-', ''), 'hex')
              placing substring(int8send(floor(extract(epoch from clock_timestamp()) * 1000)::bigint) from 3 for 6)
              from 1 for 6
            ) AS b
          ),
          stamped AS (
            SELECT set_byte(
              set_byte(b, 6, (get_byte(b, 6) & 15) | 112),
              8,
              (get_byte(b, 8) & 63) | 128
            ) AS b
            FROM raw
          )
          SELECT encode(b, 'hex')::uuid FROM stamped;
        $fn$ LANGUAGE SQL VOLATILE;
      END IF;
    END
    $$;
  `);

  // 2. Ensure empulz_app role exists for RLS GRANT/REVOKE statements in migrations 0001+
  await client.query(`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'empulz_app') THEN
        CREATE ROLE empulz_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
      END IF;
    END
    $$;
  `);
}

export async function runProductionMigrations(migrationUrl?: string): Promise<number> {
  loadEnvIfPresent();
  const connectionString = migrationUrl ?? process.env.DATABASE_MIGRATION_URL;
  if (!connectionString) {
    throw new Error(
      "DATABASE_MIGRATION_URL environment variable is required to run production migrations.",
    );
  }

  const client = new pg.Client({ connectionString });
  await client.connect();

  try {
    await ensurePostgresPrerequisites(client);
    const db = drizzle(client);
    const migrationsFolder = path.resolve(__dirname, "../../drizzle");
    await migrate(db, { migrationsFolder });

    const res = await client.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM drizzle.__drizzle_migrations`,
    );
    const appliedCount = Number(res.rows[0]?.count ?? "0");
    if (appliedCount !== EXPECTED_MIGRATION_COUNT) {
      throw new Error(
        `Expected ${EXPECTED_MIGRATION_COUNT} applied migrations, found ${appliedCount}`,
      );
    }

    // eslint-disable-next-line no-console
    console.log(
      `Production migrations verified: ${appliedCount}/${EXPECTED_MIGRATION_COUNT} applied from ${migrationsFolder}`,
    );
    return appliedCount;
  } finally {
    await client.end();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runProductionMigrations()
    .then(() => {
      process.exit(0);
    })
    .catch((err) => {
      // eslint-disable-next-line no-console
      console.error("Production migration failed:", err);
      process.exit(1);
    });
}
