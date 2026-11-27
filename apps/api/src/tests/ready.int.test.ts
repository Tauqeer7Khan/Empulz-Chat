import { describe, it, expect, beforeAll, afterAll } from "vitest";
import pg from "pg";
import { Redis } from "ioredis";
import { getConfig } from "../config.js";
import { buildApp } from "../app.js";
import { getTestValkeyUrl } from "../db/test-setup.js";

describe("Fastify API Shell - GET /ready Integration Test", () => {
  let db: pg.Pool;
  let valkey: Redis;
  const testValkeyUrl = getTestValkeyUrl();

  beforeAll(async () => {
    const config = getConfig();
    db = new pg.Pool({
      connectionString: config.DATABASE_URL,
      max: 5,
    });
    valkey = new Redis(testValkeyUrl, {
      maxRetriesPerRequest: 3,
    });
  });

  afterAll(async () => {
    await db.end();
    await valkey.quit();
  });

  it("returns 200 { status: 'ready', database: 'ok', valkey: 'ok' } with live Postgres and Valkey", async () => {
    const config = { ...getConfig(), VALKEY_URL: testValkeyUrl };
    const app = await buildApp({ db, valkey, config }, { logger: false });

    const res = await app.inject({
      method: "GET",
      url: "/ready",
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      status: "ready",
      database: "ok",
      valkey: "ok",
    });
  });
});
