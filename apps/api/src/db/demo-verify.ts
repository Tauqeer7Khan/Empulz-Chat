import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { buildApp } from "../app.js";
import { getConfig } from "../config.js";
import { createValkeyClient } from "../realtime/valkey.js";
import { runDemoSeed } from "./demo-seed.js";
import { assertLocalhost, loadEnvIfPresent } from "./seed.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");

export async function runDemoVerify(): Promise<void> {
  loadEnvIfPresent();
  const migrationUrl = process.env.DATABASE_MIGRATION_URL;
  if (!migrationUrl) {
    throw new Error("DATABASE_MIGRATION_URL is required");
  }
  assertLocalhost(migrationUrl);

  const client = new pg.Client({ connectionString: migrationUrl });
  await client.connect();
  try {
    const migRes = await client.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM drizzle.__drizzle_migrations`,
    );
    const migCount = Number(migRes.rows[0]?.count ?? "0");
    if (migCount !== 46) {
      throw new Error(`Expected 46 applied migrations, found ${migCount}`);
    }

    let wsRes = await client.query<{ id: string }>(
      `SELECT id FROM workspaces WHERE slug = 'acme-labs'`,
    );
    if (!wsRes.rows[0]) {
      await runDemoSeed(migrationUrl);
      wsRes = await client.query<{ id: string }>(
        `SELECT id FROM workspaces WHERE slug = 'acme-labs'`,
      );
    }
    if (!wsRes.rows[0]) {
      throw new Error("Demo workspace 'acme-labs' not found. Run pnpm db:seed:demo first.");
    }

    const userRes = await client.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM users
       WHERE email IN ('alice@acme.test', 'bob@acme.test', 'charlie@acme.test')
         AND email_verified_at IS NOT NULL
         AND password_hash IS NOT NULL`,
    );
    if (Number(userRes.rows[0]?.count ?? "0") < 3) {
      throw new Error("Demo users not properly seeded");
    }

    const msgRes = await client.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM messages WHERE workspace_id = $1`,
      [wsRes.rows[0].id],
    );
    if (Number(msgRes.rows[0]?.count ?? "0") < 5) {
      throw new Error("Demo messages not properly seeded");
    }

    const unfurlRes = await client.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM link_unfurls WHERE workspace_id = $1`,
      [wsRes.rows[0].id],
    );
    if (Number(unfurlRes.rows[0]?.count ?? "0") < 1) {
      throw new Error("Demo link_unfurls entry missing");
    }
  } finally {
    await client.end();
  }

  // Verify API readiness + Web build + pnpm check
  const config = getConfig();
  const pool = new pg.Pool({ connectionString: config.DATABASE_URL, max: 2 });
  const valkey = createValkeyClient(config.VALKEY_URL);

  const app = await buildApp({
    db: pool as unknown as Parameters<typeof buildApp>[0]["db"],
    valkey,
    config,
  });
  try {
    const readyRes = await app.inject({ method: "GET", url: "/ready" });
    if (readyRes.statusCode !== 200) {
      throw new Error(`API /ready returned ${readyRes.statusCode}: ${readyRes.body}`);
    }
  } finally {
    await app.close();
    await valkey.quit();
    await pool.end();
  }

  execFileSync("pnpm", ["check"], { cwd: REPO_ROOT, stdio: "inherit" });
  execFileSync("pnpm", ["--filter", "@empulz/web", "build"], { cwd: REPO_ROOT, stdio: "inherit" });

  // eslint-disable-next-line no-console
  console.log(
    "Demo verification succeeded: DB=46 migrations, Acme Labs seeded, API ready, Web built, pnpm check EXIT=0.",
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runDemoVerify().catch((err) => {
    // eslint-disable-next-line no-console
    console.error("Demo verification failed:", err);
    process.exit(1);
  });
}
