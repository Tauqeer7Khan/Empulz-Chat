#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

if [[ -f ".env" ]]; then
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%$'\r'}"
    [[ -z "$line" || "$line" =~ ^[[:space:]]*# ]] && continue
    if [[ "$line" =~ ^([A-Za-z_][A-Za-z0-9_]*)=(.*)$ ]]; then
      key="${BASH_REMATCH[1]}"
      val="${BASH_REMATCH[2]}"
      val="${val#\"}"
      val="${val%\"}"
      val="${val#\'}"
      val="${val%\'}"
      if [[ -z "${!key+x}" ]]; then
        export "$key=$val"
      fi
    fi
  done < ".env"
fi

failures=0

ok() {
  echo "[OK]   $1"
}

fail() {
  echo "[FAIL] $1" >&2
  failures=$((failures + 1))
}

echo "=== Empulz Chat Production Turn-Up Check ==="

# 1. Node >= 22
if command -v node >/dev/null 2>&1; then
  node_ver="$(node -v | sed 's/^v//')"
  node_major="${node_ver%%.*}"
  if [[ "$node_major" -ge 22 ]]; then
    ok "Node.js v${node_ver} (>= 22)"
  else
    fail "Node.js v${node_ver} found; >= 22 required"
  fi
else
  fail "Node.js is not installed"
fi

# 2. pnpm
if command -v pnpm >/dev/null 2>&1; then
  pnpm_ver="$(pnpm -v)"
  ok "pnpm v${pnpm_ver}"
else
  fail "pnpm is not installed"
fi

# 3. PostgreSQL connection & migrations up to date
pg_url="${DATABASE_MIGRATION_URL:-${DATABASE_URL:-}}"
if [[ -z "$pg_url" ]]; then
  fail "DATABASE_MIGRATION_URL or DATABASE_URL is not set"
else
  if pg_out="$(pnpm --filter @empulz/api exec node -e '
    const fs = require("node:fs");
    const path = require("node:path");
    const { Client } = require("pg");
    (async () => {
      const url = process.env.DATABASE_MIGRATION_URL || process.env.DATABASE_URL;
      const journalPath = path.resolve(process.cwd(), "drizzle/meta/_journal.json");
      const journal = JSON.parse(fs.readFileSync(journalPath, "utf8"));
      const expected = Array.isArray(journal.entries) ? journal.entries.length : 0;
      const client = new Client({ connectionString: url, connectionTimeoutMillis: 5000 });
      await client.connect();
      await client.query("SELECT 1");
      const res = await client.query("SELECT COUNT(*)::int AS count FROM drizzle.__drizzle_migrations");
      const applied = res.rows[0]?.count ?? 0;
      await client.end();
      if (applied < expected) {
        console.error(`Migrations behind: applied=${applied}, expected=${expected}`);
        process.exit(2);
      }
      console.log(`connected (migrations ${applied}/${expected})`);
    })().catch((err) => {
      console.error(err.message || String(err));
      process.exit(1);
    });
  ' 2>&1)"; then
    ok "PostgreSQL ${pg_out}"
  else
    fail "PostgreSQL check failed: ${pg_out}"
  fi
fi

# 4. Valkey connectivity
valkey_url="${VALKEY_URL:-redis://localhost:6380}"
if valkey_out="$(pnpm --filter @empulz/api exec node -e '
  const Redis = require("ioredis");
  (async () => {
    const client = new Redis(process.env.VALKEY_URL || "redis://localhost:6380", {
      connectTimeout: 5000,
      maxRetriesPerRequest: 1,
      lazyConnect: true,
    });
    await client.connect();
    const pong = await client.ping();
    await client.quit();
    if (pong !== "PONG") throw new Error("Unexpected PING response: " + pong);
    console.log("PING -> PONG");
  })().catch((err) => {
    console.error(err.message || String(err));
    process.exit(1);
  });
' 2>&1)"; then
  ok "Valkey (${valkey_url}) ${valkey_out}"
else
  fail "Valkey check failed (${valkey_url}): ${valkey_out}"
fi

# 5. Mailpit / SMTP connectivity
smtp_host="${SMTP_HOST:-localhost}"
smtp_port="${SMTP_PORT:-${MAILPIT_SMTP_PORT:-1025}}"
if smtp_out="$(node -e '
  const net = require("node:net");
  const host = process.argv[1];
  const port = Number(process.argv[2]);
  const socket = net.createConnection({ host, port, timeout: 4000 });
  socket.on("connect", () => {
    console.log(`reachable at ${host}:${port}`);
    socket.destroy();
    process.exit(0);
  });
  socket.on("timeout", () => {
    console.error(`timeout connecting to ${host}:${port}`);
    socket.destroy();
    process.exit(1);
  });
  socket.on("error", (err) => {
    console.error(`${host}:${port} - ${err.message}`);
    process.exit(1);
  });
' "$smtp_host" "$smtp_port" 2>&1)"; then
  ok "SMTP/Mailpit ${smtp_out}"
else
  fail "SMTP/Mailpit check failed: ${smtp_out}"
fi

echo "============================================"
if [[ "$failures" -gt 0 ]]; then
  echo "Production turn-up check FAILED (${failures} issue(s))." >&2
  exit 1
fi

echo "All production turn-up checks PASSED."
