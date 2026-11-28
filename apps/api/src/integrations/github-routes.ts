import crypto from "node:crypto";
import type { FastifyPluginAsync } from "fastify";
import type { Pool } from "pg";
import type { Redis } from "ioredis";
import { z, type GitHubIntegrationStatusDto } from "@empulz/shared";
import type { AppDependencies, GitHubOAuthClient, GitHubOAuthExchangeResult } from "../app.js";
import { createRequireAuth } from "../auth/middleware.js";
import { createRequireWorkspaceMember } from "../authz/index.js";
import { decryptOAuthToken, encryptOAuthToken } from "../crypto/token-crypto.js";
import { withTenantContext } from "../security/rls-context.js";
import { recordTenantAuditLog } from "../workspaces/audit.js";
import { fetchGitHubJson } from "./github-fetcher.js";

const OAUTH_STATE_KEY_PREFIX = "oauth:gh:state:";
const OAUTH_STATE_TTL_SECONDS = 600; // 10 minutes
const DEFAULT_GITHUB_REDIRECT_URI = "http://localhost:4000/api/v1/integrations/github/callback";
const GITHUB_OAUTH_AUTHORIZE_URL = "https://github.com/login/oauth/authorize";
const GITHUB_OAUTH_TOKEN_URL = "https://github.com/login/oauth/access_token";
const GITHUB_OAUTH_TIMEOUT_MS = 5_000;

interface OAuthStatePayload {
  workspaceId: string;
  userId: string;
}

interface GitHubUserResponse {
  id: number | string;
  login: string;
}

function parseUuidParam(value: string | undefined): string | null {
  if (!value || !z.string().uuid().safeParse(value).success) {
    return null;
  }
  return value;
}

function createDefaultGitHubOAuthClient(fetchImpl: typeof fetch = fetch): GitHubOAuthClient {
  return {
    async exchangeCode(params): Promise<GitHubOAuthExchangeResult> {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), GITHUB_OAUTH_TIMEOUT_MS);
      try {
        const res = await fetchImpl(GITHUB_OAUTH_TOKEN_URL, {
          method: "POST",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/x-www-form-urlencoded",
            "User-Agent": "EmpulzChat/1.0",
          },
          body: new URLSearchParams({
            client_id: params.clientId,
            client_secret: params.clientSecret,
            code: params.code,
            redirect_uri: params.redirectUri,
          }),
          redirect: "error",
          signal: controller.signal,
        });
        if (!res.ok) {
          throw new Error(`GitHub OAuth token exchange returned HTTP ${res.status}`);
        }
        const data = (await res.json()) as {
          access_token?: string;
          refresh_token?: string;
          expires_in?: number;
          scope?: string;
          error?: string;
        };
        if (data.error || !data.access_token) {
          throw new Error(data.error || "GitHub OAuth token exchange returned no access_token");
        }
        return {
          accessToken: data.access_token,
          refreshToken: data.refresh_token,
          expiresInSeconds: typeof data.expires_in === "number" ? data.expires_in : undefined,
          scopes: data.scope,
        };
      } finally {
        clearTimeout(timeoutId);
      }
    },

    async revokeToken(params): Promise<void> {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), GITHUB_OAUTH_TIMEOUT_MS);
      try {
        const basicAuth = Buffer.from(`${params.clientId}:${params.clientSecret}`, "utf8").toString(
          "base64",
        );
        await fetchImpl(
          `https://api.github.com/applications/${encodeURIComponent(params.clientId)}/token`,
          {
            method: "DELETE",
            headers: {
              Accept: "application/vnd.github+json",
              Authorization: `Basic ${basicAuth}`,
              "Content-Type": "application/json",
              "User-Agent": "EmpulzChat/1.0",
              "X-GitHub-Api-Version": "2022-11-28",
            },
            body: JSON.stringify({ access_token: params.accessToken }),
            redirect: "error",
            signal: controller.signal,
          },
        );
      } finally {
        clearTimeout(timeoutId);
      }
    },
  };
}

async function consumeOAuthState(valkey: Redis, state: string): Promise<OAuthStatePayload | null> {
  const key = `${OAUTH_STATE_KEY_PREFIX}${state}`;
  let raw: string | null;
  if (typeof valkey.getdel === "function") {
    raw = await valkey.getdel(key);
  } else {
    const res = await valkey.eval(
      `local v = redis.call("GET", KEYS[1]); if v then redis.call("DEL", KEYS[1]); end; return v;`,
      1,
      key,
    );
    raw = typeof res === "string" ? res : null;
  }

  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<OAuthStatePayload>;
    if (
      parsed &&
      typeof parsed.workspaceId === "string" &&
      typeof parsed.userId === "string" &&
      z.string().uuid().safeParse(parsed.workspaceId).success &&
      z.string().uuid().safeParse(parsed.userId).success
    ) {
      return { workspaceId: parsed.workspaceId, userId: parsed.userId };
    }
    return null;
  } catch {
    return null;
  }
}

export const githubIntegrationRoutes: FastifyPluginAsync<{ deps: AppDependencies }> = async (
  fastify,
  opts,
) => {
  const { deps } = opts;
  const { db, config } = deps;
  const pool = db as unknown as Pool;
  const valkey = deps.valkey as unknown as Redis;

  const requireAuth = createRequireAuth(db, config.JWT_ACCESS_SECRET);
  const requireWorkspaceMember = createRequireWorkspaceMember(pool);
  const githubOAuth = deps.githubOAuth ?? createDefaultGitHubOAuthClient(deps.fetchImpl);

  function isGitHubConfigured(): boolean {
    return Boolean(
      config.GITHUB_CLIENT_ID && config.GITHUB_CLIENT_SECRET && config.APP_ENCRYPTION_KEY,
    );
  }

  // GET /workspaces/:workspaceId/integrations/github/status
  fastify.get(
    "/workspaces/:workspaceId/integrations/github/status",
    { preHandler: [requireAuth, requireWorkspaceMember] },
    async (request, reply) => {
      const { workspaceId } = request.membership!;
      const principal = request.principal!;

      const row = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const res = await client.query<{
            external_username: string;
            scopes: string | null;
            updated_at: Date;
            created_at: Date;
          }>(
            `SELECT external_username, scopes, updated_at, created_at
             FROM oauth_connections
             WHERE workspace_id = $1 AND user_id = $2 AND provider = 'github'
             LIMIT 1`,
            [workspaceId, principal.userId],
          );
          return res.rows[0] ?? null;
        },
      );

      const statusDto: GitHubIntegrationStatusDto = {
        configured: isGitHubConfigured(),
        connected: Boolean(row),
        externalUsername: row?.external_username ?? null,
        scopes: row?.scopes ?? null,
        connectedAt: row ? (row.updated_at ?? row.created_at).toISOString() : null,
      };

      return reply.status(200).send(statusDto);
    },
  );

  // POST /workspaces/:workspaceId/integrations/github/connect
  fastify.post(
    "/workspaces/:workspaceId/integrations/github/connect",
    { preHandler: [requireAuth, requireWorkspaceMember] },
    async (request, reply) => {
      if (!isGitHubConfigured()) {
        return reply.status(503).send({
          error: {
            code: "INTEGRATION_NOT_CONFIGURED",
            message: "GitHub integration is not configured on this server",
            requestId: request.id,
          },
        });
      }

      const { workspaceId } = request.membership!;
      const principal = request.principal!;
      const state = crypto.randomBytes(32).toString("base64url");

      await valkey.set(
        `${OAUTH_STATE_KEY_PREFIX}${state}`,
        JSON.stringify({ workspaceId, userId: principal.userId }),
        "EX",
        OAUTH_STATE_TTL_SECONDS,
      );

      const authorizeUrl = new URL(GITHUB_OAUTH_AUTHORIZE_URL);
      authorizeUrl.searchParams.set("client_id", config.GITHUB_CLIENT_ID!);
      authorizeUrl.searchParams.set(
        "redirect_uri",
        config.GITHUB_REDIRECT_URI ?? DEFAULT_GITHUB_REDIRECT_URI,
      );
      authorizeUrl.searchParams.set("scope", "read:user repo");
      authorizeUrl.searchParams.set("state", state);

      return reply.status(200).send({ authorizeUrl: authorizeUrl.toString() });
    },
  );

  // GET /integrations/github/callback?code=...&state=...
  fastify.get("/integrations/github/callback", async (request, reply) => {
    const query = (request.query ?? {}) as { code?: string; state?: string; error?: string };

    if (
      !query.state ||
      typeof query.state !== "string" ||
      !query.code ||
      typeof query.code !== "string"
    ) {
      if (query.state && typeof query.state === "string") {
        await consumeOAuthState(valkey, query.state);
      }
      return reply.status(400).send({
        error: {
          code: "INVALID_OAUTH_STATE",
          message: "Missing or invalid GitHub OAuth callback parameters",
          requestId: request.id,
        },
      });
    }

    const stateData = await consumeOAuthState(valkey, query.state);
    if (!stateData) {
      return reply.status(400).send({
        error: {
          code: "INVALID_OAUTH_STATE",
          message: "Invalid or expired GitHub OAuth state",
          requestId: request.id,
        },
      });
    }

    if (!isGitHubConfigured()) {
      return reply.status(503).send({
        error: {
          code: "INTEGRATION_NOT_CONFIGURED",
          message: "GitHub integration is not configured on this server",
          requestId: request.id,
        },
      });
    }

    const redirectUri = config.GITHUB_REDIRECT_URI ?? DEFAULT_GITHUB_REDIRECT_URI;
    const tokenResult = await githubOAuth.exchangeCode({
      clientId: config.GITHUB_CLIENT_ID!,
      clientSecret: config.GITHUB_CLIENT_SECRET!,
      code: query.code,
      redirectUri,
    });

    const ghUser = await fetchGitHubJson<GitHubUserResponse>("https://api.github.com/user", {
      token: tokenResult.accessToken,
      fetchImpl: deps.fetchImpl,
    });

    const aad = {
      workspaceId: stateData.workspaceId,
      userId: stateData.userId,
      provider: "github",
    };

    const accessTokenCiphertext = encryptOAuthToken(
      tokenResult.accessToken,
      config.APP_ENCRYPTION_KEY!,
      aad,
    );
    const refreshTokenCiphertext = tokenResult.refreshToken
      ? encryptOAuthToken(tokenResult.refreshToken, config.APP_ENCRYPTION_KEY!, aad)
      : null;
    const tokenExpiresAt = tokenResult.expiresInSeconds
      ? new Date(Date.now() + tokenResult.expiresInSeconds * 1000)
      : null;

    const persistResult = await withTenantContext(
      pool,
      { workspaceId: stateData.workspaceId, userId: stateData.userId },
      async (_tx, client) => {
        const memRes = await client.query<{ role: string }>(
          `SELECT role FROM workspace_members WHERE workspace_id = $1 AND user_id = $2`,
          [stateData.workspaceId, stateData.userId],
        );
        if (memRes.rows.length === 0) {
          return { forbidden: true as const };
        }

        await client.query(
          `INSERT INTO oauth_connections (
             workspace_id,
             user_id,
             provider,
             external_user_id,
             external_username,
             access_token_ciphertext,
             refresh_token_ciphertext,
             token_expires_at,
             scopes
           ) VALUES ($1, $2, 'github', $3, $4, $5, $6, $7, $8)
           ON CONFLICT (workspace_id, user_id, provider)
           DO UPDATE SET
             external_user_id = EXCLUDED.external_user_id,
             external_username = EXCLUDED.external_username,
             access_token_ciphertext = EXCLUDED.access_token_ciphertext,
             refresh_token_ciphertext = EXCLUDED.refresh_token_ciphertext,
             token_expires_at = EXCLUDED.token_expires_at,
             scopes = EXCLUDED.scopes,
             updated_at = now()`,
          [
            stateData.workspaceId,
            stateData.userId,
            String(ghUser.id),
            ghUser.login,
            accessTokenCiphertext,
            refreshTokenCiphertext,
            tokenExpiresAt,
            tokenResult.scopes ?? null,
          ],
        );

        await recordTenantAuditLog(client, {
          workspaceId: stateData.workspaceId,
          action: "integration.github.connected",
          actorId: stateData.userId,
          actorType: "user",
          metadata: {
            provider: "github",
            externalUserId: String(ghUser.id),
            externalUsername: ghUser.login,
            scopes: tokenResult.scopes ?? null,
          },
          ipAddress: request.ip,
          userAgent: request.headers["user-agent"],
        });

        return { forbidden: false as const };
      },
    );

    if (persistResult.forbidden) {
      return reply.status(403).send({
        error: {
          code: "FORBIDDEN",
          message: "You are no longer a member of this workspace",
          requestId: request.id,
        },
      });
    }

    if (request.headers.accept?.includes("application/json")) {
      return reply.status(200).send({
        connected: true,
        workspaceId: stateData.workspaceId,
        externalUsername: ghUser.login,
        scopes: tokenResult.scopes ?? null,
      });
    }

    const redirectTarget = `${config.WEB_ORIGIN}/w/${stateData.workspaceId}/settings?github=connected`;
    return reply.redirect(redirectTarget, 302);
  });

  // DELETE /workspaces/:workspaceId/integrations/github
  fastify.delete(
    "/workspaces/:workspaceId/integrations/github",
    { preHandler: [requireAuth, requireWorkspaceMember] },
    async (request, reply) => {
      const workspaceId = parseUuidParam((request.params as { workspaceId?: string }).workspaceId);
      if (!workspaceId) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Workspace not found", requestId: request.id },
        });
      }
      const principal = request.principal!;

      const deletedRow = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const existing = await client.query<{
            access_token_ciphertext: string;
            external_username: string;
          }>(
            `DELETE FROM oauth_connections
             WHERE workspace_id = $1 AND user_id = $2 AND provider = 'github'
             RETURNING access_token_ciphertext, external_username`,
            [workspaceId, principal.userId],
          );

          const row = existing.rows[0];
          if (!row) {
            return null;
          }

          await recordTenantAuditLog(client, {
            workspaceId,
            action: "integration.github.disconnected",
            actorId: principal.userId,
            actorType: "user",
            metadata: {
              provider: "github",
              externalUsername: row.external_username,
            },
            ipAddress: request.ip,
            userAgent: request.headers["user-agent"],
          });

          return row.access_token_ciphertext;
        },
      );

      // Best-effort token revocation outside DB transaction
      if (
        deletedRow &&
        config.GITHUB_CLIENT_ID &&
        config.GITHUB_CLIENT_SECRET &&
        config.APP_ENCRYPTION_KEY &&
        githubOAuth.revokeToken
      ) {
        try {
          const accessToken = decryptOAuthToken(deletedRow, config.APP_ENCRYPTION_KEY, {
            workspaceId,
            userId: principal.userId,
            provider: "github",
          });
          await githubOAuth.revokeToken({
            clientId: config.GITHUB_CLIENT_ID,
            clientSecret: config.GITHUB_CLIENT_SECRET,
            accessToken,
          });
        } catch (err) {
          request.log.warn(
            { errName: err instanceof Error ? err.name : "Error", workspaceId },
            "Best-effort GitHub token revocation failed during disconnect",
          );
        }
      }

      return reply.status(200).send({ disconnected: true });
    },
  );
};
