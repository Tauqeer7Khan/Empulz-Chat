import crypto from "node:crypto";
import type { FastifyPluginAsync } from "fastify";
import type { Pool } from "pg";
import type { Redis } from "ioredis";
import {
  GOOGLE_CALENDAR_FREEBUSY_SCOPE,
  googleDriveIntegrationStatusSchema,
  z,
  type GoogleCalendarIntegrationStatusDto,
  type GoogleDriveIntegrationStatusDto,
} from "@empulz/shared";
import type { AppDependencies, GoogleOAuthClient, GoogleOAuthExchangeResult } from "../app.js";
import { handleUserGoogleCalendarCallback, isUserGoogleCalendarState } from "./google/routes.js";
import { createRequireAuth } from "../auth/middleware.js";
import { createBlockLoginDemoUserPreHandler } from "../login-demo/guard.js"; // LOGIN-DEMO (removable)
import { createRequireWorkspaceMember } from "../authz/index.js";
import { decryptOAuthToken, encryptOAuthToken } from "../crypto/token-crypto.js";
import { publishWorkspaceEvent } from "../realtime/events.js";
import { withTenantContext } from "../security/rls-context.js";
import {
  genericOkSchema,
  oauthCallbackQuerySchema,
  openApiDoc,
  workspaceIdParamSchema,
} from "../openapi.js";
import { recordTenantAuditLog } from "../workspaces/audit.js";
import { fetchGoogleJson } from "./google-calendar.js";
import { GOOGLE_CALENDAR_PROVIDER } from "./google-sync.js";

const OAUTH_STATE_KEY_PREFIX = "oauth:google:state:";
const OAUTH_STATE_TTL_SECONDS = 600;
const DEFAULT_GOOGLE_REDIRECT_URI = "http://localhost:4000/api/v1/integrations/google/callback";
const GOOGLE_OAUTH_AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_OAUTH_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_OAUTH_REVOKE_URL = "https://oauth2.googleapis.com/revoke";

interface OAuthStatePayload {
  workspaceId: string;
  userId: string;
}

function parseUuidParam(value: string | undefined): string | null {
  if (!value || !z.string().uuid().safeParse(value).success) {
    return null;
  }
  return value;
}

function createDefaultGoogleOAuthClient(fetchImpl: typeof fetch = fetch): GoogleOAuthClient {
  return {
    async exchangeCode(params): Promise<GoogleOAuthExchangeResult> {
      const data = await fetchGoogleJson<{
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
        scope?: string;
        error?: string;
      }>(GOOGLE_OAUTH_TOKEN_URL, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: params.clientId,
          client_secret: params.clientSecret,
          code: params.code,
          redirect_uri: params.redirectUri,
          grant_type: "authorization_code",
        }).toString(),
        fetchImpl,
      });

      if (data.error || !data.access_token) {
        throw new Error(data.error || "Google OAuth token exchange returned no access_token");
      }

      return {
        accessToken: data.access_token,
        refreshToken: data.refresh_token,
        expiresInSeconds: typeof data.expires_in === "number" ? data.expires_in : undefined,
        scopes: data.scope,
      };
    },

    async revokeToken(params): Promise<void> {
      await fetchGoogleJson(GOOGLE_OAUTH_REVOKE_URL, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token: params.accessToken }).toString(),
        fetchImpl,
      });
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

export const googleIntegrationRoutes: FastifyPluginAsync<{ deps: AppDependencies }> = async (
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
  const googleOAuth = deps.googleOAuth ?? createDefaultGoogleOAuthClient(deps.fetchImpl);

  function isGoogleConfigured(): boolean {
    return Boolean(
      config.GOOGLE_CLIENT_ID && config.GOOGLE_CLIENT_SECRET && config.APP_ENCRYPTION_KEY,
    );
  }

  // GET /workspaces/:workspaceId/integrations/google/status
  fastify.get(
    "/workspaces/:workspaceId/integrations/google/status",
    {
      ...openApiDoc({
        tags: ["Integrations"],
        summary: "Get Google Calendar integration status",
        bearerAuth: true,
        params: workspaceIdParamSchema,
        response: { 200: genericOkSchema },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId } = request.membership!;
      const principal = request.principal!;

      const stateData = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const oauthRes = await client.query<{
            external_username: string;
            scopes: string | null;
            token_expires_at: Date | null;
            updated_at: Date;
            created_at: Date;
          }>(
            `SELECT external_username, scopes, token_expires_at, updated_at, created_at
             FROM oauth_connections
             WHERE workspace_id = $1 AND user_id = $2 AND provider = $3
             LIMIT 1`,
            [workspaceId, principal.userId, GOOGLE_CALENDAR_PROVIDER],
          );

          const memberRes = await client.query<{ calendar_sync_enabled: boolean }>(
            `SELECT calendar_sync_enabled
             FROM workspace_members
             WHERE workspace_id = $1 AND user_id = $2`,
            [workspaceId, principal.userId],
          );

          return {
            oauth: oauthRes.rows[0] ?? null,
            autoStatusEnabled: memberRes.rows[0]?.calendar_sync_enabled ?? true,
          };
        },
      );

      const oauth = stateData.oauth;
      const statusDto: GoogleCalendarIntegrationStatusDto = {
        configured: isGoogleConfigured(),
        connected: Boolean(oauth),
        accountEmail: oauth?.external_username ?? null,
        scopes: oauth?.scopes ? oauth.scopes.split(/\s+/).filter(Boolean) : [],
        connectedAt: oauth ? (oauth.updated_at ?? oauth.created_at).toISOString() : null,
        expiresAt: oauth?.token_expires_at ? oauth.token_expires_at.toISOString() : null,
        autoStatusEnabled: stateData.autoStatusEnabled,
      };

      return reply.status(200).send(statusDto);
    },
  );

  // POST /workspaces/:workspaceId/integrations/google/connect
  fastify.post(
    "/workspaces/:workspaceId/integrations/google/connect",
    {
      ...openApiDoc({
        tags: ["Integrations"],
        summary: "Start Google Calendar OAuth flow",
        bearerAuth: true,
        params: workspaceIdParamSchema,
        response: { 200: z.object({ authorizeUrl: z.string() }) },
      }),
      preHandler: [requireAuth, blockLoginDemoUser, requireWorkspaceMember], // LOGIN-DEMO (removable)
    },
    async (request, reply) => {
      if (!isGoogleConfigured()) {
        return reply.status(503).send({
          error: {
            code: "INTEGRATION_NOT_CONFIGURED",
            message: "Google Calendar integration is not configured on this server",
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

      const authorizeUrl = new URL(GOOGLE_OAUTH_AUTHORIZE_URL);
      authorizeUrl.searchParams.set("client_id", config.GOOGLE_CLIENT_ID!);
      authorizeUrl.searchParams.set(
        "redirect_uri",
        config.GOOGLE_REDIRECT_URI ?? DEFAULT_GOOGLE_REDIRECT_URI,
      );
      authorizeUrl.searchParams.set("response_type", "code");
      authorizeUrl.searchParams.set("scope", GOOGLE_CALENDAR_FREEBUSY_SCOPE);
      authorizeUrl.searchParams.set("access_type", "offline");
      authorizeUrl.searchParams.set("prompt", "consent");
      authorizeUrl.searchParams.set("state", state);

      return reply.status(200).send({ authorizeUrl: authorizeUrl.toString() });
    },
  );

  // GET /integrations/google/callback?code=...&state=...
  fastify.get(
    "/integrations/google/callback",
    openApiDoc({
      tags: ["Integrations"],
      summary: "Handle Google Calendar OAuth callback",
      querystring: oauthCallbackQuerySchema,
      response: { 200: genericOkSchema },
    }),
    async (request, reply) => {
      const query = (request.query ?? {}) as { code?: string; state?: string; error?: string };

      if (typeof query.state === "string" && isUserGoogleCalendarState(query.state)) {
        return handleUserGoogleCalendarCallback(request, reply, deps);
      }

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
            message: "Missing or invalid Google OAuth callback parameters",
            requestId: request.id,
          },
        });
      }

      const stateData = await consumeOAuthState(valkey, query.state);
      if (!stateData) {
        return reply.status(400).send({
          error: {
            code: "INVALID_OAUTH_STATE",
            message: "Invalid or expired Google OAuth state",
            requestId: request.id,
          },
        });
      }

      if (!isGoogleConfigured()) {
        return reply.status(503).send({
          error: {
            code: "INTEGRATION_NOT_CONFIGURED",
            message: "Google Calendar integration is not configured on this server",
            requestId: request.id,
          },
        });
      }

      const redirectUri = config.GOOGLE_REDIRECT_URI ?? DEFAULT_GOOGLE_REDIRECT_URI;
      const tokenResult = await googleOAuth.exchangeCode({
        clientId: config.GOOGLE_CLIENT_ID!,
        clientSecret: config.GOOGLE_CLIENT_SECRET!,
        code: query.code,
        redirectUri,
      });

      const resolvedScopes = tokenResult.scopes ?? GOOGLE_CALENDAR_FREEBUSY_SCOPE;
      const aad = {
        workspaceId: stateData.workspaceId,
        userId: stateData.userId,
        provider: GOOGLE_CALENDAR_PROVIDER,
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

      let resolvedEmail = tokenResult.accountEmail ?? null;
      let externalUserId = tokenResult.externalUserId ?? null;

      const persistResult = await withTenantContext(
        pool,
        { workspaceId: stateData.workspaceId, userId: stateData.userId },
        async (_tx, client) => {
          const memRes = await client.query<{ email: string }>(
            `SELECT u.email
           FROM workspace_members m
           JOIN users u ON u.id = m.user_id
           WHERE m.workspace_id = $1 AND m.user_id = $2`,
            [stateData.workspaceId, stateData.userId],
          );
          const memberRow = memRes.rows[0];
          if (!memberRow) {
            return { forbidden: true as const };
          }

          if (!resolvedEmail) {
            resolvedEmail = memberRow.email;
          }
          if (!externalUserId) {
            externalUserId = stateData.userId;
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
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           ON CONFLICT (workspace_id, user_id, provider)
           DO UPDATE SET
             external_user_id = EXCLUDED.external_user_id,
             external_username = EXCLUDED.external_username,
             access_token_ciphertext = EXCLUDED.access_token_ciphertext,
             refresh_token_ciphertext = COALESCE(EXCLUDED.refresh_token_ciphertext, oauth_connections.refresh_token_ciphertext),
             token_expires_at = EXCLUDED.token_expires_at,
             scopes = EXCLUDED.scopes,
             updated_at = now()`,
            [
              stateData.workspaceId,
              stateData.userId,
              GOOGLE_CALENDAR_PROVIDER,
              externalUserId,
              resolvedEmail,
              accessTokenCiphertext,
              refreshTokenCiphertext,
              tokenExpiresAt,
              resolvedScopes,
            ],
          );

          await recordTenantAuditLog(client, {
            workspaceId: stateData.workspaceId,
            action: "integration.google_calendar.connected",
            actorId: stateData.userId,
            actorType: "user",
            metadata: {
              provider: GOOGLE_CALENDAR_PROVIDER,
              scopes: resolvedScopes,
            },
            ipAddress: request.ip,
            userAgent: request.headers["user-agent"],
          });

          return { forbidden: false as const, accountEmail: resolvedEmail };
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

      if (deps.calendarSyncScheduler) {
        try {
          await deps.calendarSyncScheduler.scheduleMemberSync(
            stateData.workspaceId,
            stateData.userId,
          );
        } catch (err) {
          request.log.warn(
            { err, workspaceId: stateData.workspaceId, userId: stateData.userId },
            "Failed scheduling Google Calendar sync job after connect",
          );
        }
      }

      if (request.headers.accept?.includes("application/json")) {
        return reply.status(200).send({
          connected: true,
          workspaceId: stateData.workspaceId,
          accountEmail: persistResult.accountEmail,
          scopes: resolvedScopes.split(/\s+/).filter(Boolean),
        });
      }

      const redirectTarget = `${config.WEB_ORIGIN}/w/${stateData.workspaceId}/settings?google=connected`;
      return reply.redirect(redirectTarget, 302);
    },
  );

  // DELETE /workspaces/:workspaceId/integrations/google
  fastify.delete(
    "/workspaces/:workspaceId/integrations/google",
    {
      ...openApiDoc({
        tags: ["Integrations"],
        summary: "Disconnect Google Calendar integration",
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

      const txResult = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const deleted = await client.query<{
            access_token_ciphertext: string;
            refresh_token_ciphertext: string | null;
          }>(
            `DELETE FROM oauth_connections
             WHERE workspace_id = $1 AND user_id = $2 AND provider = $3
             RETURNING access_token_ciphertext, refresh_token_ciphertext`,
            [workspaceId, principal.userId, GOOGLE_CALENDAR_PROVIDER],
          );

          const clearedStatusRes = await client.query<{ user_id: string }>(
            `UPDATE workspace_members
             SET custom_status_text = NULL,
                 custom_status_emoji = NULL,
                 custom_status_source = 'manual',
                 custom_status_expires_at = NULL
             WHERE workspace_id = $1
               AND user_id = $2
               AND custom_status_source = 'calendar'
             RETURNING user_id`,
            [workspaceId, principal.userId],
          );

          const row = deleted.rows[0];
          if (row) {
            await recordTenantAuditLog(client, {
              workspaceId,
              action: "integration.google_calendar.disconnected",
              actorId: principal.userId,
              actorType: "user",
              metadata: {
                provider: GOOGLE_CALENDAR_PROVIDER,
                statusCleared: clearedStatusRes.rows.length > 0,
              },
              ipAddress: request.ip,
              userAgent: request.headers["user-agent"],
            });
          }

          return {
            deletedRow: row ?? null,
            statusCleared: clearedStatusRes.rows.length > 0,
          };
        },
      );

      if (deps.calendarSyncScheduler) {
        try {
          await deps.calendarSyncScheduler.unscheduleMemberSync(workspaceId, principal.userId);
        } catch (err) {
          request.log.warn(
            { err, workspaceId, userId: principal.userId },
            "Failed removing Google Calendar sync schedule during disconnect",
          );
        }
      }

      if (txResult.statusCleared) {
        await publishWorkspaceEvent(
          valkey,
          {
            type: "member.status_updated",
            workspaceId,
            data: {
              userId: principal.userId,
              customStatusText: null,
              customStatusEmoji: null,
              customStatusExpiresAt: null,
            },
          },
          request.log,
        );
      }

      if (txResult.deletedRow && config.APP_ENCRYPTION_KEY && googleOAuth.revokeToken) {
        try {
          const aad = {
            workspaceId,
            userId: principal.userId,
            provider: GOOGLE_CALENDAR_PROVIDER,
          };
          const tokenToRevoke = decryptOAuthToken(
            txResult.deletedRow.refresh_token_ciphertext ??
              txResult.deletedRow.access_token_ciphertext,
            config.APP_ENCRYPTION_KEY,
            aad,
          );
          await googleOAuth.revokeToken({ accessToken: tokenToRevoke });
        } catch (err) {
          request.log.warn(
            { errName: err instanceof Error ? err.name : "Error", workspaceId },
            "Best-effort Google token revocation failed during disconnect",
          );
        }
      }

      return reply.status(200).send({ disconnected: true });
    },
  );

  // GET /workspaces/:workspaceId/integrations/gdrive/status
  fastify.get(
    "/workspaces/:workspaceId/integrations/gdrive/status",
    {
      ...openApiDoc({
        tags: ["Integrations"],
        summary: "Get Google Drive link preview integration status",
        bearerAuth: true,
        params: workspaceIdParamSchema,
        response: { 200: googleDriveIntegrationStatusSchema },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (_request, reply) => {
      const configured = Boolean(config.GOOGLE_DRIVE_API_KEY);
      const status: GoogleDriveIntegrationStatusDto = {
        configured,
        mode: configured ? "api_key" : "opengraph_fallback",
      };
      return reply.status(200).send(status);
    },
  );
};
