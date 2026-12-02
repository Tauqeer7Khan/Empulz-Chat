import { z } from "@empulz/shared";
import type { Pool, PoolClient } from "pg";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import * as schema from "../db/schema/index.js";

const uuidSchema = z.string().uuid();

export interface TenantContext {
  workspaceId?: string;
  userId?: string;
}

/**
 * Executes a callback within a strict tenant-isolated database transaction.
 *
 * CRITICAL SECURITY ARCHITECTURE:
 * 1. Why `is_local = true`:
 *    `set_config(name, value, is_local=true)` (equivalent to `SET LOCAL`) binds the configuration
 *    parameter strictly to the lifetime of the active transaction. Upon COMMIT or ROLLBACK,
 *    PostgreSQL automatically resets the setting to its pre-transaction value.
 *
 * 2. Why pooled connections must NEVER leak context:
 *    Database connections in a connection pool (like pg.Pool or PgBouncer) are reused across
 *    different HTTP/WebSocket requests from entirely different workspaces and users.
 *    If session-level parameters (`is_local = false`) were used, any connection returned to the pool
 *    without manual clearing would retain the previous tenant's identity. Any subsequent query
 *    on that connection would run under the previous tenant's permissions, leading to critical
 *    cross-tenant data leakage.
 *
 * 3. Validation before DB:
 *    workspaceId and userId are strictly validated as UUIDs using Zod before any connection is
 *    borrowed or any query is sent, preventing injection or malformed input.
 */
export async function withTenantContext<T>(
  pool: Pool,
  context: TenantContext,
  fn: (tx: NodePgDatabase<typeof schema>, client: PoolClient) => Promise<T>,
): Promise<T> {
  // Validate workspaceId and userId before touching the DB
  if (context.workspaceId !== undefined) {
    uuidSchema.parse(context.workspaceId);
  }
  if (context.userId !== undefined) {
    uuidSchema.parse(context.userId);
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // Parameterized configuration setting:
    // When unset or passed undefined, setting to empty string '' ensures that
    // app_current_workspace_id() and app_current_user_id() (which use NULLIF(..., ''))
    // evaluate safely to NULL instead of throwing or matching empty values.
    await client.query("SELECT set_config('app.current_workspace_id', $1, true)", [
      context.workspaceId ?? "",
    ]);
    await client.query("SELECT set_config('app.current_user_id', $1, true)", [
      context.userId ?? "",
    ]);

    const tx = drizzle(client, { schema });
    const result = await fn(tx, client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Executes a callback with the invite token hash GUC set for securely looking up an invite.
 * Bound to the transaction lifetime via parameterized set_config(..., true).
 */
export async function withInviteLookup<T>(
  pool: Pool,
  tokenHash: string,
  fn: (tx: NodePgDatabase<typeof schema>, client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.invite_token_hash', $1, true)", [tokenHash]);
    const tx = drizzle(client, { schema });
    const result = await fn(tx, client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Executes a callback with the passkey credential ID GUC set for unauthenticated WebAuthn lookup.
 */
export async function withPasskeyLookup<T>(
  pool: Pool,
  credentialId: string,
  fn: (tx: NodePgDatabase<typeof schema>, client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.passkey_credential_id', $1, true)", [credentialId]);
    const tx = drizzle(client, { schema });
    const result = await fn(tx, client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
