import { fileURLToPath } from "node:url";
import pg from "pg";
import { getConfig } from "./config.js";
import { buildApp } from "./app.js";
import { createValkeyClient } from "./realtime/valkey.js";
import { createMemoryValkeyClient } from "./realtime/memory-valkey.js";

export function warnIfEphemeralLocalStorage(
  config: { NODE_ENV: string; STORAGE_DRIVER?: string },
  warn: (msg: string) => void = (msg) => {
    // eslint-disable-next-line no-console
    console.warn(msg);
  },
): void {
  if (config.NODE_ENV === "production" && (config.STORAGE_DRIVER ?? "local") === "local") {
    warn(
      "WARNING: STORAGE_DRIVER=local in production stores uploads on an ephemeral local filesystem (restarts on Railway/Render will lose files). Configure STORAGE_DRIVER=s3.",
    );
  }
}

export async function startServer() {
  const config = getConfig();
  warnIfEphemeralLocalStorage(config);

  const db = new pg.Pool({
    connectionString: config.DATABASE_URL,
    max: 20,
  });

  const valkey = config.USE_MEMORY_VALKEY
    ? (() => {
        // eslint-disable-next-line no-console
        console.warn(
          "WARNING: Using in-memory Valkey: queues, cross-process pub/sub and shared rate limits are disabled",
        );
        return createMemoryValkeyClient();
      })()
    : createValkeyClient(config.VALKEY_URL);
  valkey.on("error", (err: Error & { code?: string }) => {
    // eslint-disable-next-line no-console
    console.error("API Valkey connection error:", { message: err.message, code: err.code });
  });

  const app = await buildApp({ db, valkey, config });

  const host = config.HOST ?? "0.0.0.0";

  await app.listen({ port: config.PORT, host });
  app.log.info(`Server listening on http://${host}:${config.PORT}`);

  let isShuttingDown = false;

  async function shutdown(signal: string) {
    if (isShuttingDown) return;
    isShuttingDown = true;
    app.log.info({ signal }, "Received shutdown signal, initiating graceful shutdown");

    // Force exit timer: 10s max
    const forceExitTimer = setTimeout(() => {
      app.log.error("Graceful shutdown timed out after 10s. Forcing exit.");
      process.exit(1);
    }, 10_000);
    forceExitTimer.unref();

    try {
      await app.close();
      await db.end();
      await valkey.quit();
      app.log.info("Graceful shutdown complete.");
      process.exit(0);
    } catch (err) {
      app.log.error({ err }, "Error during graceful shutdown");
      process.exit(1);
    }
  }

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));

  return { app, db, valkey, shutdown };
}

// Direct execution
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  startServer().catch((err) => {
    // eslint-disable-next-line no-console
    console.error("Fatal startup error:", err);
    process.exit(1);
  });
}
