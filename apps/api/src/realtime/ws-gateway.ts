import crypto from "node:crypto";
import type { FastifyInstance, FastifyPluginAsync } from "fastify";
import type { Pool } from "pg";
import type { Redis } from "ioredis";
import {
  WS_AUTH_TIMEOUT_MS,
  WS_CLOSE_CODES,
  WS_HEARTBEAT_INTERVAL_MS,
  WS_MAX_INVALID_FRAMES,
  WS_MAX_WORKSPACES_PER_SOCKET,
  WS_PROTOCOL_VERSION,
  WS_RATE_LIMIT_FRAMES,
  WS_RATE_LIMIT_WINDOW_MS,
  WS_TYPING_THROTTLE_MS,
  wsClientFrameSchema,
  z,
  type WsEventFrame,
} from "@empulz/shared";
import { openApiDoc } from "../openapi.js";
import type { AppDependencies } from "../app.js";
import { consumeWsTicket, type ValkeyTicketClient } from "../auth/ws-ticket.js";
import { canAccessChannel, type WorkspaceRole } from "../authz/index.js";
import { withTenantContext } from "../security/rls-context.js";
import {
  CTRL_MEMBERSHIP_CHANNEL,
  CTRL_SESSION_CHANNEL,
  CTRL_USER_CHANNEL,
  publishWorkspaceEvent,
  type ControlMembershipEvent,
  type ControlSessionEvent,
  type ControlUserEvent,
} from "./events.js";
import { PresenceTracker, type ClearTimerFn, type SetTimerFn } from "./presence.js";
import { WsRegistry, type RegisteredSocket } from "./ws-registry.js";

export interface WsGatewayOptions {
  now?: () => number;
  setTimer?: SetTimerFn;
  clearTimer?: ClearTimerFn;
  presenceGraceMs?: number;
}

export interface WsGatewayController {
  registry: WsRegistry;
  presence: PresenceTracker;
  closeAllForShutdown: () => void;
  closeSubscriber: () => Promise<void>;
}

function parseRawFrame(data: unknown): string {
  if (typeof data === "string") return data;
  if (Buffer.isBuffer(data)) return data.toString("utf8");
  if (Array.isArray(data)) return Buffer.concat(data as Buffer[]).toString("utf8");
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString("utf8");
  return String(data);
}

/**
 * Sets up the single per-process dedicated Valkey subscriber for WS fan-out,
 * plus the `/ws` Fastify route handler.
 */
export function createWsGatewayController(
  app: FastifyInstance,
  deps: AppDependencies,
  wsOptions?: WsGatewayOptions,
): WsGatewayController {
  const { db, valkey } = deps;
  const pool = db as unknown as Pool;
  const registry = new WsRegistry(app.log, { now: wsOptions?.now });
  const presence = new PresenceTracker(valkey as unknown as Redis, pool, {
    now: wsOptions?.now,
    setTimer: wsOptions?.setTimer,
    clearTimer: wsOptions?.clearTimer,
    graceMs: wsOptions?.presenceGraceMs,
    logger: app.log,
  });

  let subscriber: Redis | null = null;
  let subscriberStarted = false;

  const lookupChannelMembership = async (
    workspaceId: string,
    userId: string,
    channelId: string,
  ): Promise<boolean> => {
    return withTenantContext(pool, { workspaceId, userId }, async (_tx, client) => {
      const [memberRes, chMemberRes] = await Promise.all([
        client.query<{ role: WorkspaceRole }>(
          `SELECT role FROM workspace_members WHERE workspace_id = $1 AND user_id = $2`,
          [workspaceId, userId],
        ),
        client.query(
          `SELECT 1 FROM channel_members WHERE workspace_id = $1 AND channel_id = $2 AND user_id = $3`,
          [workspaceId, channelId, userId],
        ),
      ]);
      const workspaceRole = memberRes.rows[0]?.role;
      if (!workspaceRole || chMemberRes.rows.length === 0) return false;

      const access = await canAccessChannel(client, { userId, workspaceRole }, channelId, "read");
      return access.allowed;
    });
  };

  const subscribeAll = async () => {
    if (!subscriber || !subscriberStarted) return;
    await subscriber.psubscribe("evt:workspace:*");
    await subscriber.subscribe(CTRL_MEMBERSHIP_CHANNEL, CTRL_SESSION_CHANNEL, CTRL_USER_CHANNEL);
  };

  // Start ONE dedicated Valkey subscriber per process if Redis duplicate() is available
  const possibleRedis = valkey as Partial<Redis>;
  if (typeof possibleRedis.duplicate === "function") {
    subscriber = possibleRedis.duplicate();

    subscriber.on("ready", () => {
      void subscribeAll().catch((err) => {
        app.log.error({ err }, "Failed subscribing WS Valkey subscriber on ready");
      });
    });

    subscriber.on("pmessage", (_pattern, _channel, rawMessage) => {
      try {
        const parsed = JSON.parse(rawMessage) as WsEventFrame;
        if (
          parsed &&
          parsed.v === 1 &&
          parsed.workspaceId &&
          (parsed.channelId ||
            parsed.type === "presence.changed" ||
            parsed.type === "member.status_updated" ||
            parsed.type === "workspace.member_added")
        ) {
          void registry.dispatchWorkspaceEvent(parsed, lookupChannelMembership).catch((err) => {
            app.log.error({ err }, "Failed dispatching workspace WS event");
          });
        }
      } catch (err) {
        app.log.error({ err }, "Invalid JSON on evt:workspace:* subscriber");
      }
    });

    subscriber.on("message", (channel, rawMessage) => {
      try {
        if (channel === CTRL_MEMBERSHIP_CHANNEL) {
          const parsed = JSON.parse(rawMessage) as ControlMembershipEvent;
          if (parsed.type === "member.removed") {
            presence.invalidateUserWorkspaces(parsed.userId);
          }
          registry.handleControlMembership(parsed);
        } else if (channel === CTRL_SESSION_CHANNEL) {
          const parsed = JSON.parse(rawMessage) as ControlSessionEvent;
          registry.handleControlSession(parsed);
        } else if (channel === CTRL_USER_CHANNEL) {
          const parsed = JSON.parse(rawMessage) as ControlUserEvent;
          registry.handleControlUser(parsed);
        }
      } catch (err) {
        app.log.error({ err, channel }, "Invalid JSON on control Pub/Sub channel");
      }
    });

    subscriber.on("error", (err) => {
      app.log.error({ err }, "Dedicated WS Valkey subscriber error");
    });

    subscriberStarted = true;
  }

  const heartbeatTimer = setInterval(() => {
    registry.runHeartbeat();
  }, WS_HEARTBEAT_INTERVAL_MS);
  heartbeatTimer.unref();

  return {
    registry,
    presence,
    closeAllForShutdown: () => {
      presence.shutdown();
      clearInterval(heartbeatTimer);
      registry.closeAll(WS_CLOSE_CODES.GOING_AWAY, "Server shutting down");
    },
    closeSubscriber: async () => {
      presence.shutdown();
      clearInterval(heartbeatTimer);
      subscriberStarted = false;
      if (subscriber) {
        try {
          if (subscriber.status === "ready") {
            await subscriber.punsubscribe("evt:workspace:*");
            await subscriber.unsubscribe(
              CTRL_MEMBERSHIP_CHANNEL,
              CTRL_SESSION_CHANNEL,
              CTRL_USER_CHANNEL,
            );
          }
        } catch {
          // Ignore unsubscribe errors during shutdown
        }
        try {
          if (subscriber.status === "ready" || subscriber.status === "connect") {
            await subscriber.quit();
          } else {
            subscriber.disconnect();
          }
        } catch {
          subscriber.disconnect();
        }
      }
    },
    async startSubscriber(): Promise<void> {
      if (!subscriber || !subscriberStarted) return;
      if (subscriber.status === "end") return;
      try {
        if (subscriber.status === "ready") {
          await subscribeAll();
        } else {
          // Wait briefly if connecting, or let 'ready' handler subscribe once Valkey comes up
          await subscribeAll();
        }
      } catch (err) {
        app.log.error(
          { err },
          "WS Valkey subscriber initial subscribe deferred until Valkey ready",
        );
      }
    },
  } as WsGatewayController & { startSubscriber: () => Promise<void> };
}

export const wsRoutes: FastifyPluginAsync<{
  deps: AppDependencies;
  registry: WsRegistry;
  presence: PresenceTracker;
  now?: () => number;
}> = async (fastify, opts) => {
  const { deps, registry, presence, now: injectedNow } = opts;
  const { db, valkey, config } = deps;
  const pool = db as unknown as Pool;
  const getNow = injectedNow ?? (() => Date.now());

  fastify.get(
    "/ws",
    {
      ...openApiDoc({
        tags: ["System"],
        summary: "WebSocket gateway",
        description:
          "Upgrades to a real-time WebSocket connection authenticated with a single-use ws-ticket frame.",
        response: { 200: z.object({ message: z.string() }) },
      }),
      websocket: true,
      preValidation: async (request, reply) => {
        if (request.headers.origin !== config.WEB_ORIGIN) {
          return reply.status(403).send({
            error: {
              code: "FORBIDDEN",
              message: "Origin validation failed",
              requestId: request.id,
            },
          });
        }
      },
    },
    (socket, _request) => {
      const socketId = crypto.randomUUID();
      let authedEntry: RegisteredSocket | null = null;
      let isAlive = true;
      let invalidFrameCount = 0;
      let authCompleted = false;
      const frameTimestamps: number[] = [];
      const typingLastSentAt = new Map<string, number>();
      let processingChain = Promise.resolve();

      const authTimer = setTimeout(() => {
        if (!authCompleted && socket.readyState === 1) {
          socket.send(
            JSON.stringify({
              v: WS_PROTOCOL_VERSION,
              type: "error",
              code: "AUTH_TIMEOUT",
              message: "Authentication timeout",
            }),
          );
          socket.close(WS_CLOSE_CODES.AUTH_FAILED, "Authentication timeout");
        }
      }, WS_AUTH_TIMEOUT_MS);
      authTimer.unref();

      const sendPreAuthError = (code: string, message: string) => {
        if (socket.readyState === 1) {
          socket.send(JSON.stringify({ v: WS_PROTOCOL_VERSION, type: "error", code, message }));
        }
      };

      const sendFrameSafe = (frame: Parameters<WsRegistry["sendFrame"]>[1]) => {
        if (authedEntry) {
          registry.sendFrame(authedEntry, frame);
        } else if (socket.readyState === 1) {
          socket.send(JSON.stringify(frame));
        }
      };

      const recordInvalidFrame = (code: string, message: string) => {
        invalidFrameCount += 1;
        sendFrameSafe({ v: WS_PROTOCOL_VERSION, type: "error", code, message });
        if (invalidFrameCount >= WS_MAX_INVALID_FRAMES) {
          if (authedEntry) {
            registry.removeSocket(authedEntry);
          }
          socket.close(WS_CLOSE_CODES.INVALID_FRAMES, "Too many invalid frames");
        }
      };

      socket.on("pong", () => {
        isAlive = true;
        if (authedEntry) {
          authedEntry.isAlive = true;
          void presence.refreshSocket(authedEntry.userId, authedEntry.id).catch((err) => {
            fastify.log.error(
              { err, socketId: authedEntry?.id, userId: authedEntry?.userId },
              "Failed refreshing presence on pong",
            );
          });
        }
      });

      socket.on("close", (code) => {
        clearTimeout(authTimer);
        if (authedEntry) {
          const closedUserId = authedEntry.userId;
          const closedSocketId = authedEntry.id;
          fastify.log.info(
            { socketId, userId: closedUserId, code },
            "WebSocket client disconnected",
          );
          registry.removeSocket(authedEntry);
          authedEntry = null;
          void presence.onSocketClosed(closedUserId, closedSocketId).catch((err) => {
            fastify.log.error(
              { err, socketId: closedSocketId, userId: closedUserId },
              "Failed presence disconnect handling",
            );
          });
        } else {
          fastify.log.info({ socketId, code }, "Unauthenticated WebSocket disconnected");
        }
      });

      socket.on("message", (raw) => {
        // 1. Per-socket sliding window rate limit (30 frames / 10s)
        const now = getNow();
        while (frameTimestamps.length > 0 && frameTimestamps[0]! <= now - WS_RATE_LIMIT_WINDOW_MS) {
          frameTimestamps.shift();
        }
        if (frameTimestamps.length >= WS_RATE_LIMIT_FRAMES) {
          sendFrameSafe({
            v: WS_PROTOCOL_VERSION,
            type: "error",
            code: "RATE_LIMITED",
            message: "WebSocket rate limit exceeded",
          });
          if (authedEntry) {
            registry.removeSocket(authedEntry);
          }
          socket.close(WS_CLOSE_CODES.RATE_LIMITED, "Rate limit exceeded");
          return;
        }
        frameTimestamps.push(now);

        // 2. Parse & validate JSON frame against strict client union
        let parsedJson: unknown;
        try {
          parsedJson = JSON.parse(parseRawFrame(raw));
        } catch {
          recordInvalidFrame("INVALID_JSON", "Frame must be valid JSON");
          return;
        }

        const parsed = wsClientFrameSchema.safeParse(parsedJson);
        if (!parsed.success) {
          recordInvalidFrame("BAD_FRAME", "Invalid client frame");
          return;
        }

        const frame = parsed.data;

        // 3. Serialize async DB/Valkey handling per socket to guarantee frame ordering
        processingChain = processingChain
          .then(async () => {
            if (socket.readyState !== 1) return;

            if (!authedEntry) {
              if (frame.type !== "auth") {
                recordInvalidFrame("AUTH_REQUIRED", "First frame must be auth");
                return;
              }

              authCompleted = true;
              clearTimeout(authTimer);

              let payload;
              try {
                payload = await consumeWsTicket(
                  valkey as unknown as ValkeyTicketClient,
                  frame.ticket,
                );
              } catch {
                payload = null;
              }

              if (!payload || !payload.userId || !payload.sessionId) {
                sendPreAuthError("UNAUTHORIZED", "Invalid or expired WebSocket ticket");
                socket.close(WS_CLOSE_CODES.AUTH_FAILED, "Authentication failed");
                return;
              }

              // Verify session is still active in DB
              const sessionRes = await db.query(
                `SELECT id FROM sessions
                 WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL AND expires_at > now()`,
                [payload.sessionId, payload.userId],
              );

              if (!sessionRes.rows || sessionRes.rows.length === 0) {
                sendPreAuthError("UNAUTHORIZED", "Session is revoked or expired");
                socket.close(WS_CLOSE_CODES.AUTH_FAILED, "Session inactive");
                return;
              }

              authedEntry = {
                id: socketId,
                socket,
                userId: payload.userId,
                sessionId: payload.sessionId,
                isAlive,
                channelsByWorkspace: new Map(),
              };

              registry.registerAuthenticated(authedEntry);
              await presence.onSocketAuthed(authedEntry.userId, authedEntry.id);
              fastify.log.info(
                { socketId, userId: authedEntry.userId, sessionId: authedEntry.sessionId },
                "WebSocket client authenticated",
              );

              registry.sendFrame(authedEntry, {
                v: WS_PROTOCOL_VERSION,
                type: "authed",
                userId: authedEntry.userId,
                sessionId: authedEntry.sessionId,
              });
              return;
            }

            // Authenticated frames
            if (frame.type === "auth") {
              recordInvalidFrame("ALREADY_AUTHED", "Connection already authenticated");
              return;
            }

            if (frame.type === "ping") {
              authedEntry.isAlive = true;
              await presence.refreshSocket(authedEntry.userId, authedEntry.id);
              registry.sendFrame(authedEntry, { v: WS_PROTOCOL_VERSION, type: "pong" });
              return;
            }

            if (frame.type === "unsubscribe") {
              registry.unsubscribeWorkspace(authedEntry, frame.workspaceId);
              registry.sendFrame(authedEntry, {
                v: WS_PROTOCOL_VERSION,
                type: "unsubscribed",
                workspaceId: frame.workspaceId,
              });
              return;
            }

            if (frame.type === "typing") {
              const { workspaceId, channelId } = frame;
              const userId = authedEntry.userId;

              if (!authedEntry.channelsByWorkspace.has(workspaceId)) {
                registry.sendFrame(authedEntry, {
                  v: WS_PROTOCOL_VERSION,
                  type: "error",
                  code: "NOT_SUBSCRIBED",
                  message: "Not subscribed to this workspace",
                });
                return;
              }

              if (!registry.hasFreshChannelAccess(authedEntry, workspaceId, channelId)) {
                const isChannelMember = await withTenantContext(
                  pool,
                  { workspaceId, userId },
                  async (_tx, client) => {
                    const chRes = await client.query(
                      `SELECT 1 FROM channel_members WHERE workspace_id = $1 AND channel_id = $2 AND user_id = $3`,
                      [workspaceId, channelId, userId],
                    );
                    return chRes.rows.length > 0;
                  },
                );

                if (!isChannelMember) {
                  registry.sendFrame(authedEntry, {
                    v: WS_PROTOCOL_VERSION,
                    type: "error",
                    code: "FORBIDDEN",
                    message: "Not a member of this channel",
                  });
                  return;
                }

                registry.markChannelAccess(workspaceId, userId, channelId);
              }

              const throttleKey = `${workspaceId}:${channelId}`;
              const currentNow = getNow();
              const lastSent = typingLastSentAt.get(throttleKey);
              if (lastSent !== undefined && currentNow - lastSent < WS_TYPING_THROTTLE_MS) {
                return;
              }
              typingLastSentAt.set(throttleKey, currentNow);

              await publishWorkspaceEvent(
                valkey as unknown as Redis,
                {
                  type: "typing.started",
                  workspaceId,
                  channelId,
                  data: { userId },
                },
                fastify.log,
              );
              return;
            }

            if (frame.type === "subscribe") {
              const userId = authedEntry.userId;
              const workspaceId = frame.workspaceId;
              presence.invalidateUserWorkspaces(userId);

              if (
                !authedEntry.channelsByWorkspace.has(workspaceId) &&
                authedEntry.channelsByWorkspace.size >= WS_MAX_WORKSPACES_PER_SOCKET
              ) {
                registry.sendFrame(authedEntry, {
                  v: WS_PROTOCOL_VERSION,
                  type: "error",
                  code: "MAX_WORKSPACES",
                  message: `Maximum ${WS_MAX_WORKSPACES_PER_SOCKET} workspaces per socket`,
                });
                return;
              }

              // Step 1: Verify active workspace membership under user's own RLS context (NEVER trust client blindly)
              const isWorkspaceMember = await withTenantContext(
                pool,
                { userId },
                async (_tx, client) => {
                  const memRes = await client.query(
                    `SELECT 1 FROM workspace_members WHERE workspace_id = $1 AND user_id = $2`,
                    [workspaceId, userId],
                  );
                  return memRes.rows.length > 0;
                },
              );

              if (!isWorkspaceMember) {
                registry.sendFrame(authedEntry, {
                  v: WS_PROTOCOL_VERSION,
                  type: "error",
                  code: "FORBIDDEN",
                  message: "Not a member of this workspace",
                });
                return;
              }

              // Step 2: Load all channel_members for (workspaceId, userId) under verified tenant context
              const channelIds = await withTenantContext(
                pool,
                { workspaceId, userId },
                async (_tx, client) => {
                  const chRes = await client.query<{ channel_id: string }>(
                    `SELECT channel_id FROM channel_members WHERE workspace_id = $1 AND user_id = $2`,
                    [workspaceId, userId],
                  );
                  return chRes.rows.map((r) => r.channel_id);
                },
              );

              registry.subscribeWorkspace(authedEntry, workspaceId, channelIds);
              registry.sendFrame(authedEntry, {
                v: WS_PROTOCOL_VERSION,
                type: "subscribed",
                workspaceId,
              });
            }
          })
          .catch((err) => {
            fastify.log.error({ err, socketId }, "Error processing WebSocket frame");
          });
      });
    },
  );
};
