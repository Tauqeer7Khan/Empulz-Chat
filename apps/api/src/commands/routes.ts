import crypto from "node:crypto";
import type { FastifyPluginAsync } from "fastify";
import type { Redis } from "ioredis";
import type { Pool } from "pg";
import { z } from "@empulz/shared";
import type { AppDependencies } from "../app.js";
import { createRequireAuth } from "../auth/middleware.js";
import {
  canAccessChannel,
  createRequireWorkspaceMember,
  replyIfTimedOut,
  requireRole,
} from "../authz/index.js";
import { encryptOAuthToken } from "../crypto/token-crypto.js";
import { openApiDoc, workspaceIdParamSchema } from "../openapi.js";
import { withTenantContext } from "../security/rls-context.js";
import { BUILTIN_COMMANDS, executeSlashCommand, normalizeCommandName } from "./command-router.js";

const executeCommandBodySchema = z.object({
  channelId: z.string().uuid(),
  command: z.string().trim().min(1).max(64),
  text: z.string().max(4000).optional().default(""),
});

const createCustomCommandBodySchema = z.object({
  command: z
    .string()
    .trim()
    .transform((v) => normalizeCommandName(v))
    .refine((v) => /^\/[a-z0-9_-]{1,31}$/.test(v), {
      message: "Command must start with '/' and contain 1-31 lowercase letters, digits, - or _",
    }),
  description: z.string().trim().min(1).max(200),
  usageHint: z.string().trim().max(200).nullable().optional().default(null),
  webhookUrl: z.string().url().max(2000),
  signingSecret: z.string().trim().min(8).max(256).optional(),
  isActive: z.boolean().optional().default(true),
});

const customCommandIdParamSchema = workspaceIdParamSchema.extend({
  id: z.string().uuid(),
});

const interactiveBodySchema = z.object({
  actionId: z.string().trim().min(1).max(255),
  value: z.string().max(2000).optional(),
  messageId: z.string().uuid(),
  channelId: z.string().uuid(),
});

export const commandRoutes: FastifyPluginAsync<{ deps: AppDependencies }> = async (
  fastify,
  opts,
) => {
  const { deps } = opts;
  const { db, config } = deps;
  const pool = db as unknown as Pool;
  const valkey = deps.valkey as unknown as Redis;

  const requireAuth = createRequireAuth(db, config.JWT_ACCESS_SECRET);
  const requireWorkspaceMember = createRequireWorkspaceMember(pool);

  // POST /workspaces/:workspaceId/commands/execute
  fastify.post(
    "/workspaces/:workspaceId/commands/execute",
    {
      ...openApiDoc({
        tags: ["Workspaces"],
        summary: "Execute a built-in or custom slash command in a channel",
        bearerAuth: true,
        params: workspaceIdParamSchema,
        body: executeCommandBodySchema,
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      if (replyIfTimedOut(request, reply)) return;
      const { workspaceId, role: workspaceRole } = request.membership!;
      const principal = request.principal!;
      const body = executeCommandBodySchema.parse(request.body);

      const userRes = await pool.query<{ display_name: string }>(
        `SELECT display_name FROM users WHERE id = $1`,
        [principal.userId],
      );
      const userDisplayName = userRes.rows[0]?.display_name ?? "Member";

      try {
        const outcome = await executeSlashCommand({
          pool,
          valkey,
          encryptionKey: config.APP_ENCRYPTION_KEY,
          workspaceId,
          channelId: body.channelId,
          userId: principal.userId,
          workspaceRole,
          userDisplayName,
          command: body.command,
          text: body.text,
          fetchImpl: deps.fetchImpl,
        });

        if (!outcome.ok) {
          return reply.status(outcome.status).send({
            error: {
              code: outcome.code,
              message: outcome.message,
              requestId: request.id,
            },
          });
        }

        return reply.status(200).send(outcome.result);
      } catch (err) {
        request.log.warn({ err, command: body.command }, "Slash command execution failed");
        return reply.status(502).send({
          error: {
            code: "COMMAND_WEBHOOK_FAILED",
            message: err instanceof Error ? err.message : "Failed to execute slash command",
            requestId: request.id,
          },
        });
      }
    },
  );

  // GET /workspaces/:workspaceId/commands
  fastify.get(
    "/workspaces/:workspaceId/commands",
    {
      ...openApiDoc({
        tags: ["Workspaces"],
        summary: "List built-in and custom slash commands for autocomplete",
        bearerAuth: true,
        params: workspaceIdParamSchema,
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId } = request.membership!;
      const principal = request.principal!;

      const customCommands = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const res = await client.query<{
            id: string;
            command: string;
            description: string;
            usage_hint: string | null;
            webhook_url: string;
            is_active: boolean;
            created_at: Date;
          }>(
            `SELECT id, command, description, usage_hint, webhook_url, is_active, created_at
             FROM slash_commands
             WHERE workspace_id = $1
             ORDER BY command ASC`,
            [workspaceId],
          );
          return res.rows.map((r) => ({
            id: r.id,
            command: r.command,
            description: r.description,
            usageHint: r.usage_hint,
            webhookUrl: r.webhook_url,
            isActive: r.is_active,
            isBuiltin: false as const,
            createdAt: r.created_at,
          }));
        },
      );

      return reply.status(200).send({
        builtins: BUILTIN_COMMANDS.map((b) => ({
          ...b,
          isBuiltin: true as const,
        })),
        custom: customCommands,
      });
    },
  );

  // POST /workspaces/:workspaceId/commands/custom (Admin+)
  fastify.post(
    "/workspaces/:workspaceId/commands/custom",
    {
      ...openApiDoc({
        tags: ["Workspaces"],
        summary: "Create or update a custom workspace slash command",
        bearerAuth: true,
        params: workspaceIdParamSchema,
        body: createCustomCommandBodySchema,
      }),
      preHandler: [requireAuth, requireWorkspaceMember, requireRole("admin")],
    },
    async (request, reply) => {
      const { workspaceId } = request.membership!;
      const principal = request.principal!;
      const body = createCustomCommandBodySchema.parse(request.body);

      if (BUILTIN_COMMANDS.some((b) => b.command === body.command)) {
        return reply.status(400).send({
          error: {
            code: "COMMAND_RESERVED",
            message: `${body.command} is a built-in command and cannot be overridden`,
            requestId: request.id,
          },
        });
      }

      const rawSecret = body.signingSecret ?? crypto.randomBytes(24).toString("hex");
      const storedSecret = config.APP_ENCRYPTION_KEY
        ? encryptOAuthToken(rawSecret, config.APP_ENCRYPTION_KEY, {
            workspaceId,
            userId: principal.userId,
            provider: "slash_command",
          })
        : rawSecret;

      const created = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const res = await client.query<{
            id: string;
            workspace_id: string;
            command: string;
            description: string;
            usage_hint: string | null;
            webhook_url: string;
            is_active: boolean;
            created_at: Date;
            updated_at: Date;
          }>(
            `INSERT INTO slash_commands (
               workspace_id, command, description, usage_hint, webhook_url, signing_secret, is_active, created_by
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             ON CONFLICT (workspace_id, command)
             DO UPDATE SET
               description = EXCLUDED.description,
               usage_hint = EXCLUDED.usage_hint,
               webhook_url = EXCLUDED.webhook_url,
               signing_secret = EXCLUDED.signing_secret,
               is_active = EXCLUDED.is_active,
               updated_at = now()
             RETURNING id, workspace_id, command, description, usage_hint, webhook_url, is_active, created_at, updated_at`,
            [
              workspaceId,
              body.command,
              body.description,
              body.usageHint,
              body.webhookUrl,
              storedSecret,
              body.isActive,
              principal.userId,
            ],
          );
          const r = res.rows[0]!;
          return {
            id: r.id,
            workspaceId: r.workspace_id,
            command: r.command,
            description: r.description,
            usageHint: r.usage_hint,
            webhookUrl: r.webhook_url,
            isActive: r.is_active,
            createdAt: r.created_at,
            updatedAt: r.updated_at,
          };
        },
      );

      return reply.status(201).send({ command: created, signingSecret: rawSecret });
    },
  );

  // DELETE /workspaces/:workspaceId/commands/custom/:id
  fastify.delete(
    "/workspaces/:workspaceId/commands/custom/:id",
    {
      ...openApiDoc({
        tags: ["Workspaces"],
        summary: "Delete a custom workspace slash command",
        bearerAuth: true,
        params: customCommandIdParamSchema,
      }),
      preHandler: [requireAuth, requireWorkspaceMember, requireRole("admin")],
    },
    async (request, reply) => {
      const { workspaceId } = request.membership!;
      const principal = request.principal!;
      const { id } = customCommandIdParamSchema.parse(request.params);

      const deleted = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const res = await client.query<{ id: string }>(
            `DELETE FROM slash_commands WHERE id = $1 AND workspace_id = $2 RETURNING id`,
            [id, workspaceId],
          );
          return res.rows.length > 0;
        },
      );

      if (!deleted) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Slash command not found", requestId: request.id },
        });
      }

      return reply.status(200).send({ ok: true });
    },
  );

  // POST /workspaces/:workspaceId/interactive
  fastify.post(
    "/workspaces/:workspaceId/interactive",
    {
      ...openApiDoc({
        tags: ["Workspaces"],
        summary: "Handle Block Kit interactive button/select actions",
        bearerAuth: true,
        params: workspaceIdParamSchema,
        body: interactiveBodySchema,
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      if (replyIfTimedOut(request, reply)) return;
      const { workspaceId, role: workspaceRole } = request.membership!;
      const principal = request.principal!;
      const body = interactiveBodySchema.parse(request.body);

      const allowed = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const access = await canAccessChannel(
            client,
            { userId: principal.userId, workspaceRole },
            body.channelId,
            "read",
          );
          if (!access.allowed) return false;
          const msgRes = await client.query<{ id: string }>(
            `SELECT id FROM messages WHERE id = $1 AND channel_id = $2 AND workspace_id = $3 AND deleted_at IS NULL`,
            [body.messageId, body.channelId, workspaceId],
          );
          return msgRes.rows.length > 0;
        },
      );

      if (!allowed) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Message not found", requestId: request.id },
        });
      }

      return reply.status(200).send({
        ok: true,
        actionId: body.actionId,
        value: body.value ?? null,
        messageId: body.messageId,
        channelId: body.channelId,
      });
    },
  );
};
