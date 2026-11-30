import crypto from "node:crypto";
import fastify, { type FastifyInstance, type FastifyServerOptions } from "fastify";
import fastifyHelmet from "@fastify/helmet";
import fastifyCors from "@fastify/cors";
import fastifyCookie from "@fastify/cookie";
import fastifySwagger from "@fastify/swagger";
import fastifySwaggerUi from "@fastify/swagger-ui";
import fastifyWebsocket from "@fastify/websocket";
import type { Redis } from "ioredis";
import { ZodError, WS_MAX_PAYLOAD_BYTES, type ServerEnv } from "@empulz/shared";
import {
  OPENAPI_TAGS,
  healthResponseSchema,
  openApiDoc,
  openapiSwaggerTransform,
  readyResponseSchema,
} from "./openapi.js";
import { authRoutes } from "./auth/routes.js";
import { loginDemoRoutes } from "./login-demo/routes.js"; // LOGIN-DEMO (removable)
import { workspaceRoutes } from "./workspaces/routes.js";
import { roleRoutes } from "./roles/routes.js";
import { channelRoutes } from "./channels/routes.js";
import { groupDmRoutes } from "./channels/group-dm-routes.js";
import { canvasRoutes } from "./channels/canvas-routes.js";
import { messageRoutes } from "./messages/routes.js";
import { savedRemindersRoutes } from "./messages/saved-reminders-routes.js";
import {
  createBullMqReminderDispatcher,
  type ReminderDispatcher,
} from "./messages/reminder-queue.js";
import { searchRoutes } from "./search/routes.js";
import { githubIntegrationRoutes } from "./integrations/github-routes.js";
import { googleIntegrationRoutes } from "./integrations/google-routes.js";
import { webhookManagementRoutes } from "./integrations/webhooks-routes.js";
import { publicWebhooksRoutes } from "./integrations/public-webhooks-routes.js";
import { storageRoutes } from "./storage/routes.js";
import type { StorageService } from "./storage/storage-service.js";
import { pushRoutes } from "./push/routes.js";
import { notificationPreferencesRoutes } from "./push/notification-preferences-routes.js";
import { createBullMqPushDispatcher, type PushDispatcher } from "./push/push-queue.js";
import {
  createBullMqCalendarSyncScheduler,
  type CalendarSyncScheduler,
} from "./integrations/google-sync.js";
import {
  createBullMqUnfurlDispatcher,
  type UnfurlDispatcher,
} from "./integrations/unfurl-queue.js";
import { createBullMqEmailDispatcher, type EmailDispatcher } from "./auth/email-queue.js";
import {
  createBullMqDataExportDispatcher,
  type DataExportDispatcher,
} from "./auth/export-queue.js";
import {
  createWsGatewayController,
  wsRoutes,
  type WsGatewayOptions,
} from "./realtime/ws-gateway.js";

export interface DatabaseDependency {
  query(
    queryText: string,
    values?: unknown[],
  ): Promise<{ rows?: unknown[]; rowCount?: number | null }>;
}

export interface ValkeyDependency {
  ping(): Promise<string>;
  publish?(channel: string, message: string): Promise<number>;
}

export interface GitHubOAuthExchangeResult {
  accessToken: string;
  refreshToken?: string;
  expiresInSeconds?: number;
  scopes?: string;
}

export interface GitHubOAuthClient {
  exchangeCode(params: {
    clientId: string;
    clientSecret: string;
    code: string;
    redirectUri: string;
  }): Promise<GitHubOAuthExchangeResult>;
  revokeToken?(params: {
    clientId: string;
    clientSecret: string;
    accessToken: string;
  }): Promise<void>;
}

export interface GoogleOAuthExchangeResult {
  accessToken: string;
  refreshToken?: string;
  expiresInSeconds?: number;
  scopes?: string;
  accountEmail?: string;
  externalUserId?: string;
}

export interface GoogleOAuthClient {
  exchangeCode(params: {
    clientId: string;
    clientSecret: string;
    code: string;
    redirectUri: string;
  }): Promise<GoogleOAuthExchangeResult>;
  revokeToken?(params: { accessToken: string }): Promise<void>;
}

export interface AppDependencies {
  db: DatabaseDependency;
  valkey: ValkeyDependency;
  config: Omit<ServerEnv, "LOGIN_DEMO_ENABLED" | "LOGIN_DEMO_ALLOW_PRODUCTION"> & {
    // LOGIN-DEMO (removable)
    LOGIN_DEMO_ENABLED?: boolean; // LOGIN-DEMO (removable)
    LOGIN_DEMO_ALLOW_PRODUCTION?: boolean; // LOGIN-DEMO (removable)
  }; // LOGIN-DEMO (removable)
  dummyVerifyPassword?: (password?: string) => Promise<void>;
  unfurlDispatcher?: UnfurlDispatcher;
  emailDispatcher?: EmailDispatcher;
  dataExportDispatcher?: DataExportDispatcher;
  reminderDispatcher?: ReminderDispatcher;
  pushDispatcher?: PushDispatcher;
  calendarSyncScheduler?: CalendarSyncScheduler;
  githubOAuth?: GitHubOAuthClient;
  googleOAuth?: GoogleOAuthClient;
  fetchImpl?: typeof fetch;
  storageDir?: string;
  storageService?: StorageService;
}

export interface BuildAppOptions {
  logger?: FastifyServerOptions["logger"];
  wsOptions?: WsGatewayOptions;
}

interface CustomAppError extends Error {
  code?: string;
  statusCode?: number;
  validation?: unknown;
}

export const DEFAULT_LOG_REDACT_PATHS = [
  "req.headers.authorization",
  "req.headers.cookie",
  "body.password",
  "req.body.password",
  "*.password",
  "password",
  "body.newPassword",
  "req.body.newPassword",
  "*.newPassword",
  "newPassword",
  "body.currentPassword",
  "req.body.currentPassword",
  "*.currentPassword",
  "currentPassword",
  "ticket",
  "*.ticket",
  "frame.ticket",
  "req.body.ticket",
  "req.query.ticket",
  "req.query.token",
  "req.body.token",
  "token",
  "*.token",
  "req.query.code",
  "access_token",
  "refresh_token",
  "accessToken",
  "refreshToken",
  "access_token_ciphertext",
  "refresh_token_ciphertext",
  "*.access_token",
  "*.refresh_token",
  "*.accessToken",
  "*.refreshToken",
];

async function checkPostgres(db: DatabaseDependency): Promise<boolean> {
  let timeoutId: NodeJS.Timeout;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => reject(new Error("Database check timed out")), 2000);
  });
  try {
    await Promise.race([db.query("SELECT 1"), timeoutPromise]);
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timeoutId!);
  }
}

async function checkValkey(valkey: ValkeyDependency): Promise<boolean> {
  let timeoutId: NodeJS.Timeout;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => reject(new Error("Valkey check timed out")), 2000);
  });
  try {
    const res = await Promise.race([valkey.ping(), timeoutPromise]);
    return res === "PONG" || typeof res === "string";
  } catch {
    return false;
  } finally {
    clearTimeout(timeoutId!);
  }
}

export async function buildApp(
  deps: AppDependencies,
  options?: BuildAppOptions,
): Promise<FastifyInstance> {
  if (deps.config.NODE_ENV === "production" && deps.config.AUTO_VERIFY_EMAIL) {
    throw new Error("AUTO_VERIFY_EMAIL cannot be enabled when NODE_ENV is production");
  }
  // LOGIN-DEMO (removable)
  if (
    deps.config.NODE_ENV === "production" &&
    deps.config.LOGIN_DEMO_ENABLED &&
    !deps.config.LOGIN_DEMO_ALLOW_PRODUCTION
  ) {
    throw new Error(
      "LOGIN_DEMO_ENABLED cannot be enabled when NODE_ENV is production unless LOGIN_DEMO_ALLOW_PRODUCTION=true",
    );
  }

  const STATE_CHANGING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

  const defaultLoggerOptions = {
    level: deps.config.LOG_LEVEL,
    redact: {
      paths: DEFAULT_LOG_REDACT_PATHS,
      censor: "[REDACTED]",
    },
  };

  const app = fastify({
    requestIdHeader: "x-request-id",
    genReqId: (req) => {
      const incoming = req.headers["x-request-id"];
      return typeof incoming === "string" && incoming.length > 0 ? incoming : crypto.randomUUID();
    },
    logger: options?.logger ?? defaultLoggerOptions,
  });

  // Echo X-Request-Id header on all responses
  app.addHook("onSend", async (request, reply) => {
    reply.header("x-request-id", request.id);
  });

  // Security Headers via Helmet
  await app.register(fastifyHelmet);

  // Parse cookies (used for rotating HttpOnly refresh tokens)
  await app.register(fastifyCookie);

  // CORS: allow ONLY WEB_ORIGIN, credentials true, no wildcard
  await app.register(fastifyCors, {
    origin: (origin, cb) => {
      // Disallow mismatched origins (sends no Access-Control-Allow-Origin)
      if (!origin || origin === deps.config.WEB_ORIGIN) {
        cb(null, true);
      } else {
        cb(null, false);
      }
    },
    credentials: true,
  });

  // Origin check hook: for POST/PUT/PATCH/DELETE, require Origin header === WEB_ORIGIN, else 403
  // Exempt public incoming webhook ingestion endpoints (authenticated via webhook bearer token)
  app.addHook("preHandler", async (request, reply) => {
    if (request.url.startsWith("/api/v1/webhooks/incoming/")) {
      return;
    }
    if (STATE_CHANGING_METHODS.has(request.method)) {
      const origin = request.headers.origin;
      if (!origin || origin !== deps.config.WEB_ORIGIN) {
        return reply.status(403).send({
          error: {
            code: "FORBIDDEN",
            message: "Origin validation failed",
            requestId: request.id,
          },
        });
      }
    }
  });

  // OpenAPI 3.1 + Interactive Swagger UI (/docs, /docs/json, /docs/yaml)
  await app.register(fastifySwagger, {
    openapi: {
      openapi: "3.1.0",
      info: {
        title: "Empulz Chat API",
        version: "1.0.0",
        description: "Multi-tenant real-time team chat REST & WebSocket API",
      },
      tags: [...OPENAPI_TAGS],
      components: {
        securitySchemes: {
          bearerAuth: {
            type: "http",
            scheme: "bearer",
            bearerFormat: "JWT",
          },
        },
      },
    },
    transform: openapiSwaggerTransform,
  });

  await app.register(fastifySwaggerUi, {
    routePrefix: "/docs",
    staticCSP: true,
    uiConfig: {
      docExpansion: "list",
      deepLinking: true,
      persistAuthorization: true,
    },
  });

  // GET /health - liveness, touches no dependency
  app.get(
    "/health",
    openApiDoc({
      tags: ["System"],
      summary: "Liveness probe",
      response: { 200: healthResponseSchema },
    }),
    async (_request, reply) => {
      return reply.status(200).send({ status: "ok" });
    },
  );

  // GET /ready - readiness, checks Postgres and Valkey with 2s timeout
  app.get(
    "/ready",
    openApiDoc({
      tags: ["System"],
      summary: "Readiness probe",
      response: { 200: readyResponseSchema },
    }),
    async (request, reply) => {
      const [dbOk, valkeyOk] = await Promise.all([
        checkPostgres(deps.db),
        checkValkey(deps.valkey),
      ]);

      if (dbOk && valkeyOk) {
        return reply.status(200).send({
          status: "ready",
          database: "ok",
          valkey: "ok",
        });
      }

      const failedServices: string[] = [];
      if (!dbOk) failedServices.push("database");
      if (!valkeyOk) failedServices.push("valkey");

      return reply.status(503).send({
        error: {
          code: "SERVICE_UNAVAILABLE",
          message: `Readiness check failed: ${failedServices.join(", ")} unavailable`,
          requestId: request.id,
        },
      });
    },
  );

  // 404 Handler - standard unified error shape
  app.setNotFoundHandler((request, reply) => {
    reply.status(404).send({
      error: {
        code: "NOT_FOUND",
        message: `Route ${request.method} ${request.url} not found`,
        requestId: request.id,
      },
    });
  });

  // Central Error Handler - unified error shape { error: { code, message, requestId } }
  app.setErrorHandler((error: CustomAppError | Error, request, reply) => {
    request.log.error({ err: error }, "Request processing error");

    const errObj = error as CustomAppError;

    // Zod validation error -> 400
    if (error instanceof ZodError || error.name === "ZodError" || errObj.validation) {
      return reply.status(400).send({
        error: {
          code: "VALIDATION_ERROR",
          message: "Validation failed",
          requestId: request.id,
        },
      });
    }

    // PostgreSQL 42501 (insufficient privilege / RLS violation) -> 403
    const pgCode = errObj.code;
    const errorMessage = typeof error.message === "string" ? error.message : "";
    if (pgCode === "42501" || /row-level security/i.test(errorMessage)) {
      return reply.status(403).send({
        error: {
          code: "FORBIDDEN",
          message: "Insufficient permissions or policy violation",
          requestId: request.id,
        },
      });
    }

    // Explicit HTTP 4xx errors
    const statusCode =
      typeof errObj.statusCode === "number" && errObj.statusCode >= 400 && errObj.statusCode < 500
        ? errObj.statusCode
        : 500;

    if (statusCode !== 500) {
      return reply.status(statusCode).send({
        error: {
          code: errObj.code || "REQUEST_ERROR",
          message: errorMessage || "Request failed",
          requestId: request.id,
        },
      });
    }

    // Any other error -> 500 generic message with NO stack or SQL in response body
    return reply.status(500).send({
      error: {
        code: "INTERNAL_SERVER_ERROR",
        message: "An unexpected internal server error occurred",
        requestId: request.id,
      },
    });
  });

  const hasRealValkeyClient = typeof (deps.valkey as Partial<Redis>).duplicate === "function";
  const ownedUnfurlDispatcher =
    !deps.unfurlDispatcher && hasRealValkeyClient
      ? createBullMqUnfurlDispatcher(deps.config.VALKEY_URL)
      : null;
  const ownedEmailDispatcher =
    !deps.emailDispatcher && hasRealValkeyClient
      ? createBullMqEmailDispatcher(deps.config.VALKEY_URL)
      : null;
  const ownedDataExportDispatcher =
    !deps.dataExportDispatcher && hasRealValkeyClient
      ? createBullMqDataExportDispatcher(deps.config.VALKEY_URL)
      : null;
  const ownedReminderDispatcher =
    !deps.reminderDispatcher && hasRealValkeyClient
      ? createBullMqReminderDispatcher(deps.config.VALKEY_URL)
      : null;
  const ownedPushDispatcher =
    !deps.pushDispatcher && hasRealValkeyClient
      ? createBullMqPushDispatcher(deps.config.VALKEY_URL)
      : null;
  const ownedCalendarSyncScheduler =
    !deps.calendarSyncScheduler && hasRealValkeyClient
      ? createBullMqCalendarSyncScheduler(deps.config.VALKEY_URL)
      : null;
  const effectiveDeps: AppDependencies = {
    ...deps,
    unfurlDispatcher: deps.unfurlDispatcher ?? ownedUnfurlDispatcher ?? undefined,
    emailDispatcher: deps.emailDispatcher ?? ownedEmailDispatcher ?? undefined,
    dataExportDispatcher: deps.dataExportDispatcher ?? ownedDataExportDispatcher ?? undefined,
    reminderDispatcher: deps.reminderDispatcher ?? ownedReminderDispatcher ?? undefined,
    pushDispatcher: deps.pushDispatcher ?? ownedPushDispatcher ?? undefined,
    calendarSyncScheduler: deps.calendarSyncScheduler ?? ownedCalendarSyncScheduler ?? undefined,
  };

  // Auth, Workspace, Channel, Message & Integration routes mounted under /api/v1
  await app.register(authRoutes, { prefix: "/api/v1", deps: effectiveDeps });
  if (effectiveDeps.config.LOGIN_DEMO_ENABLED)
    await app.register(loginDemoRoutes, { prefix: "/api/v1", deps: effectiveDeps }); // LOGIN-DEMO (removable)
  await app.register(workspaceRoutes, {
    prefix: "/api/v1",
    deps: effectiveDeps,
    now: options?.wsOptions?.now,
  });
  await app.register(roleRoutes, { prefix: "/api/v1", deps: effectiveDeps });
  await app.register(channelRoutes, { prefix: "/api/v1", deps: effectiveDeps });
  await app.register(groupDmRoutes, { prefix: "/api/v1", deps: effectiveDeps });
  await app.register(canvasRoutes, { prefix: "/api/v1", deps: effectiveDeps });
  await app.register(messageRoutes, { prefix: "/api/v1", deps: effectiveDeps });
  await app.register(savedRemindersRoutes, { prefix: "/api/v1", deps: effectiveDeps });
  await app.register(searchRoutes, { prefix: "/api/v1", deps: effectiveDeps });
  await app.register(githubIntegrationRoutes, { prefix: "/api/v1", deps: effectiveDeps });
  await app.register(googleIntegrationRoutes, { prefix: "/api/v1", deps: effectiveDeps });
  await app.register(webhookManagementRoutes, { prefix: "/api/v1", deps: effectiveDeps });
  await app.register(publicWebhooksRoutes, { prefix: "/api/v1", deps: effectiveDeps });
  await app.register(storageRoutes, { prefix: "/api/v1", deps: effectiveDeps });
  await app.register(pushRoutes, { prefix: "/api/v1", deps: effectiveDeps });
  await app.register(notificationPreferencesRoutes, { prefix: "/api/v1", deps: effectiveDeps });

  // WebSocket gateway + dedicated per-process Valkey subscriber
  const wsController = createWsGatewayController(
    app,
    effectiveDeps,
    options?.wsOptions,
  ) as ReturnType<typeof createWsGatewayController> & { startSubscriber?: () => Promise<void> };

  await app.register(fastifyWebsocket, {
    options: { maxPayload: WS_MAX_PAYLOAD_BYTES },
    preClose: (done) => {
      wsController.closeAllForShutdown();
      done();
    },
  });

  await app.register(wsRoutes, {
    deps: effectiveDeps,
    registry: wsController.registry,
    presence: wsController.presence,
    now: options?.wsOptions?.now,
  });
  await wsController.startSubscriber?.();

  app.addHook("onClose", async () => {
    wsController.closeAllForShutdown();
    await wsController.closeSubscriber();
    await ownedUnfurlDispatcher?.close?.();
    await ownedEmailDispatcher?.close?.();
    await ownedDataExportDispatcher?.close?.();
    await ownedReminderDispatcher?.close?.();
    await ownedPushDispatcher?.close?.();
    await ownedCalendarSyncScheduler?.close?.();
  });

  return app;
}
