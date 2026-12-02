import crypto from "node:crypto";
import type { FastifyPluginAsync } from "fastify";
import type { Pool } from "pg";
import type { Redis } from "ioredis";
import {
  MAX_UNFURLS_PER_MESSAGE,
  githubRepoFeedSyncSchema,
  z,
  type GitHubIntegrationStatusDto,
  type GitHubUnfurlTargetKind,
  type MessageUnfurlDto,
} from "@empulz/shared";
import type { AppDependencies, GitHubOAuthClient, GitHubOAuthExchangeResult } from "../app.js";
import { createRequireAuth } from "../auth/middleware.js";
import { createBlockLoginDemoUserPreHandler } from "../login-demo/guard.js"; // LOGIN-DEMO (removable)
import { createRequireWorkspaceMember } from "../authz/index.js";
import { decryptOAuthToken, encryptOAuthToken } from "../crypto/token-crypto.js";
import { advanceChannelLastMessage } from "../messages/routes.js";
import { publishWorkspaceEvent } from "../realtime/events.js";
import {
  allocateChannelSeq,
  appendChannelEvent,
  type PublicMessageDto,
} from "../realtime/channel-events.js";
import { withTenantContext } from "../security/rls-context.js";
import {
  genericOkSchema,
  oauthCallbackQuerySchema,
  openApiDoc,
  workspaceIdParamSchema,
} from "../openapi.js";
import { recordTenantAuditLog } from "../workspaces/audit.js";
import {
  GitHubFetchError,
  NonAllowlistedHostError,
  fetchGitHubJson,
  fetchGitHubRepoActivity,
  type GitHubRepoActivityItem,
} from "./github-fetcher.js";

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

function formatRepoFeedMessageBody(
  owner: string,
  repo: string,
  items: GitHubRepoActivityItem[],
): string {
  if (items.length === 0) {
    return `GitHub activity for **${owner}/${repo}**: no recent issues or pull requests found.`;
  }

  const lines = items.map((item) => {
    const label = item.kind === "pr" ? `PR #${item.number}` : `Issue #${item.number}`;
    const byLine = item.author ? ` — @${item.author}` : "";
    return `- [${label}] ${item.title} (${item.state})${byLine}\n${item.url}`;
  });
  const suffix = items.length === 1 ? "item" : "items";
  return `GitHub activity for **${owner}/${repo}** (${items.length} recent ${suffix}):\n${lines.join("\n")}`;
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
  const blockLoginDemoUser = createBlockLoginDemoUserPreHandler(db); // LOGIN-DEMO (removable)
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
    {
      ...openApiDoc({
        tags: ["Integrations"],
        summary: "Get GitHub integration status",
        bearerAuth: true,
        params: workspaceIdParamSchema,
        response: { 200: genericOkSchema },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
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
    {
      ...openApiDoc({
        tags: ["Integrations"],
        summary: "Start GitHub OAuth flow",
        bearerAuth: true,
        params: workspaceIdParamSchema,
        response: { 200: z.object({ authorizeUrl: z.string() }) },
      }),
      preHandler: [requireAuth, blockLoginDemoUser, requireWorkspaceMember], // LOGIN-DEMO (removable)
    },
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
  fastify.get(
    "/integrations/github/callback",
    openApiDoc({
      tags: ["Integrations"],
      summary: "Handle GitHub OAuth callback",
      querystring: oauthCallbackQuerySchema,
      response: { 200: genericOkSchema },
    }),
    async (request, reply) => {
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
    },
  );

  // DELETE /workspaces/:workspaceId/integrations/github
  fastify.delete(
    "/workspaces/:workspaceId/integrations/github",
    {
      ...openApiDoc({
        tags: ["Integrations"],
        summary: "Disconnect GitHub integration",
        bearerAuth: true,
        params: workspaceIdParamSchema,
        response: { 200: genericOkSchema },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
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

  // POST /workspaces/:workspaceId/integrations/github/feed
  // Fetches up to 3 latest GitHub issues/PRs via SSRF-allowlisted fetcher, persists summary message + link_unfurls,
  // advances channels.last_message_id, and broadcasts message.created + message.unfurl events.
  fastify.post(
    "/workspaces/:workspaceId/integrations/github/feed",
    {
      ...openApiDoc({
        tags: ["Integrations"],
        summary: "Sync GitHub repository activity feed into a channel",
        bearerAuth: true,
        params: workspaceIdParamSchema,
        body: githubRepoFeedSyncSchema,
        response: { 201: genericOkSchema },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId } = request.membership!;
      const principal = request.principal!;
      const body = githubRepoFeedSyncSchema.parse(request.body);
      const [owner, repoName] = body.repo.split("/") as [string, string];

      // 1. Short preflight tx: verify caller is a member of non-archived target channel and resolve optional OAuth token
      const preflight = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const chRes = await client.query<{
            id: string;
            archived_at: Date | null;
            is_member: boolean;
          }>(
            `SELECT c.id, c.archived_at, (cm.user_id IS NOT NULL) AS is_member
             FROM channels c
             LEFT JOIN channel_members cm
               ON cm.channel_id = c.id
              AND cm.user_id = $2
             WHERE c.id = $1 AND c.workspace_id = $3`,
            [body.channelId, principal.userId, workspaceId],
          );

          const ch = chRes.rows[0];
          if (!ch || !ch.is_member) {
            return { denial: "NOT_CHANNEL_MEMBER" as const };
          }
          if (ch.archived_at) {
            return { denial: "CHANNEL_ARCHIVED" as const };
          }

          let token: string | undefined;
          if (config.APP_ENCRYPTION_KEY) {
            const oauthRes = await client.query<{
              user_id: string;
              access_token_ciphertext: string;
            }>(
              `SELECT user_id, access_token_ciphertext
               FROM oauth_connections
               WHERE workspace_id = $1 AND provider = 'github'
               ORDER BY (user_id = $2) DESC, updated_at DESC
               LIMIT 1`,
              [workspaceId, principal.userId],
            );
            const oauthRow = oauthRes.rows[0];
            if (oauthRow) {
              try {
                token = decryptOAuthToken(
                  oauthRow.access_token_ciphertext,
                  config.APP_ENCRYPTION_KEY,
                  {
                    workspaceId,
                    userId: oauthRow.user_id,
                    provider: "github",
                  },
                );
              } catch (err) {
                request.log.warn(
                  { errName: err instanceof Error ? err.name : "Error", workspaceId },
                  "Failed to decrypt GitHub OAuth token for repo feed; falling back to unauthenticated fetch",
                );
              }
            }
          }

          return { ok: true as const, token };
        },
      );

      if ("denial" in preflight) {
        if (preflight.denial === "CHANNEL_ARCHIVED") {
          return reply.status(403).send({
            error: {
              code: "CHANNEL_ARCHIVED",
              message: "Channel is archived and read-only",
              requestId: request.id,
            },
          });
        }
        return reply.status(403).send({
          error: {
            code: "FORBIDDEN",
            message: "You must be a member of the target channel",
            requestId: request.id,
          },
        });
      }

      // 2. Outbound GitHub API call strictly outside DB transaction
      let items: GitHubRepoActivityItem[];
      try {
        items = await fetchGitHubRepoActivity(owner, repoName, {
          token: preflight.token,
          fetchImpl: deps.fetchImpl,
        });
      } catch (err) {
        if (err instanceof NonAllowlistedHostError) {
          return reply.status(400).send({
            error: { code: err.code, message: err.message, requestId: request.id },
          });
        }
        if (err instanceof GitHubFetchError && err.status === 404) {
          return reply.status(404).send({
            error: {
              code: "GITHUB_REPO_NOT_FOUND",
              message: `GitHub repository '${owner}/${repoName}' was not found`,
              requestId: request.id,
            },
          });
        }
        return reply.status(502).send({
          error: {
            code: "GITHUB_UPSTREAM_ERROR",
            message:
              err instanceof Error
                ? err.message
                : "Failed to fetch repository activity from GitHub",
            requestId: request.id,
          },
        });
      }

      const messageBody = formatRepoFeedMessageBody(owner, repoName, items);
      const clientMsgId = crypto.randomUUID();
      const unfurlTargets = items.slice(0, MAX_UNFURLS_PER_MESSAGE);

      interface UnfurlDbRow {
        id: string;
        message_id: string;
        url: string;
        kind: GitHubUnfurlTargetKind;
        title: string;
        subtitle: string | null;
        state: string | null;
        metadata: Record<string, unknown>;
        fetched_at: Date;
      }

      // 3. Persist message + link_unfurls atomically inside RLS transaction
      const persisted = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const chRes = await client.query<{ archived_at: Date | null; is_member: boolean }>(
            `SELECT c.archived_at, (cm.user_id IS NOT NULL) AS is_member
             FROM channels c
             LEFT JOIN channel_members cm
               ON cm.channel_id = c.id AND cm.user_id = $2
             WHERE c.id = $1 AND c.workspace_id = $3`,
            [body.channelId, principal.userId, workspaceId],
          );
          const ch = chRes.rows[0];
          if (!ch || !ch.is_member) {
            return { denial: "NOT_CHANNEL_MEMBER" as const };
          }
          if (ch.archived_at) {
            return { denial: "CHANNEL_ARCHIVED" as const };
          }

          const seq = await allocateChannelSeq(client, body.channelId);
          const insertRes = await client.query<{
            id: string;
            seq: string | number;
            created_at: Date;
          }>(
            `INSERT INTO messages (workspace_id, channel_id, seq, author_id, client_msg_id, kind, body)
             VALUES ($1, $2, $3, $4, $5, 'user', $6)
             RETURNING id, seq, created_at`,
            [workspaceId, body.channelId, seq, principal.userId, clientMsgId, messageBody],
          );
          const inserted = insertRes.rows[0]!;
          await appendChannelEvent(client, {
            workspaceId,
            channelId: body.channelId,
            seq,
            type: "message.created",
            messageId: inserted.id,
            actorUserId: principal.userId,
            payload: { messageId: inserted.id, kind: "user" },
          });

          await advanceChannelLastMessage(client, body.channelId, inserted.id, inserted.created_at);

          await client.query(
            `UPDATE channel_members
             SET last_read_message_id = $1
             WHERE channel_id = $2
               AND user_id = $3
               AND (last_read_message_id IS NULL OR last_read_message_id < $1)`,
            [inserted.id, body.channelId, principal.userId],
          );

          const authorRes = await client.query<{ display_name: string }>(
            `SELECT display_name FROM users WHERE id = $1`,
            [principal.userId],
          );

          for (const item of unfurlTargets) {
            const unfurlKind: GitHubUnfurlTargetKind =
              item.kind === "pr" ? "github_pr" : "github_issue";
            await client.query(
              `INSERT INTO link_unfurls (
                 message_id, channel_id, workspace_id, url, kind, title, subtitle, state, metadata
               ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)
               ON CONFLICT (message_id, url)
               DO UPDATE SET
                 kind = EXCLUDED.kind,
                 title = EXCLUDED.title,
                 subtitle = EXCLUDED.subtitle,
                 state = EXCLUDED.state,
                 metadata = EXCLUDED.metadata,
                 fetched_at = now()`,
              [
                inserted.id,
                body.channelId,
                workspaceId,
                item.url,
                unfurlKind,
                item.title,
                `${item.owner}/${item.repo} #${item.number}`,
                item.state,
                JSON.stringify({
                  owner: item.owner,
                  repo: item.repo,
                  number: item.number,
                  author: item.author,
                  updatedAt: item.updatedAt,
                }),
              ],
            );
          }

          const unfurlRowsRes = await client.query<UnfurlDbRow>(
            `SELECT id, message_id, url, kind, title, subtitle, state, metadata, fetched_at
             FROM link_unfurls
             WHERE message_id = $1
             ORDER BY fetched_at ASC, id ASC`,
            [inserted.id],
          );

          const unfurls: MessageUnfurlDto[] = unfurlRowsRes.rows.map((r) => ({
            id: r.id,
            messageId: r.message_id,
            url: r.url,
            kind: r.kind,
            title: r.title,
            subtitle: r.subtitle,
            state: r.state,
            metadata: r.metadata ?? {},
            fetchedAt: r.fetched_at instanceof Date ? r.fetched_at.toISOString() : r.fetched_at,
          }));

          const publicMessage: PublicMessageDto = {
            id: inserted.id,
            channelId: body.channelId,
            seq: Number(inserted.seq),
            authorId: principal.userId,
            author: { displayName: authorRes.rows[0]?.display_name ?? "Unknown User" },
            kind: "user",
            body: messageBody,
            createdAt: inserted.created_at,
            editedAt: null,
            deletedAt: null,
            reactions: [],
            mentions: [],
            unfurls,
          };

          return {
            messageId: inserted.id,
            publicMessage,
            unfurls,
          };
        },
      );

      if ("denial" in persisted) {
        return reply.status(403).send({
          error: {
            code: persisted.denial === "CHANNEL_ARCHIVED" ? "CHANNEL_ARCHIVED" : "FORBIDDEN",
            message:
              persisted.denial === "CHANNEL_ARCHIVED"
                ? "Channel is archived and read-only"
                : "You must be a member of the target channel",
            requestId: request.id,
          },
        });
      }

      // 4. After-commit broadcasts via Valkey Pub/Sub -> wsRegistry channel members
      await publishWorkspaceEvent(
        valkey,
        {
          type: "message.created",
          workspaceId,
          channelId: body.channelId,
          data: persisted.publicMessage,
        },
        request.log,
      );

      if (persisted.unfurls.length > 0) {
        await publishWorkspaceEvent(
          valkey,
          {
            type: "message.unfurl",
            workspaceId,
            channelId: body.channelId,
            data: {
              messageId: persisted.messageId,
              unfurls: persisted.unfurls,
            },
          },
          request.log,
        );
      }

      return reply.status(201).send({
        data: {
          messageId: persisted.messageId,
          itemCount: unfurlTargets.length,
          repo: `${owner}/${repoName}`,
        },
      });
    },
  );
};
