import crypto from "node:crypto";
import type { FastifyPluginAsync } from "fastify";
import type { Pool } from "pg";
import { createWebhookSchema, updateWebhookSchema, z } from "@empulz/shared";
import type { AppDependencies } from "../app.js";
import { createRequireAuth } from "../auth/middleware.js";
import { createRequireWorkspaceMember, hasRole } from "../authz/index.js";
import {
  createdWebhookResponseSchema,
  openApiDoc,
  webhookDtoSchema,
  webhookParamSchema,
  workspaceIdParamSchema,
} from "../openapi.js";
import { withTenantContext } from "../security/rls-context.js";
import { generateWebhookToken } from "./webhook-tokens.js";

interface WebhookRow {
  id: string;
  workspace_id: string;
  channel_id: string;
  name: string;
  avatar_url: string | null;
  token_prefix: string;
  is_active: boolean;
  last_used_at: Date | null;
  created_at: Date;
}

function serializeWebhook(row: WebhookRow) {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    channelId: row.channel_id,
    name: row.name,
    avatarUrl: row.avatar_url ?? null,
    tokenPrefix: row.token_prefix,
    isActive: Boolean(row.is_active),
    lastUsedAt: row.last_used_at ? new Date(row.last_used_at).toISOString() : null,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

export const webhookManagementRoutes: FastifyPluginAsync<{ deps: AppDependencies }> = async (
  fastify,
  opts,
) => {
  const { deps } = opts;
  const { db, config } = deps;
  const pool = db as unknown as Pool;

  const requireAuth = createRequireAuth(db, config.JWT_ACCESS_SECRET);
  const requireWorkspaceMember = createRequireWorkspaceMember(pool);

  // GET /workspaces/:workspaceId/webhooks
  fastify.get(
    "/workspaces/:workspaceId/webhooks",
    {
      ...openApiDoc({
        tags: ["Integrations"],
        summary: "List incoming webhooks for workspace (admin/owner only)",
        bearerAuth: true,
        params: workspaceIdParamSchema,
        response: { 200: z.object({ webhooks: z.array(webhookDtoSchema) }) },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId, role: workspaceRole } = request.membership!;
      const principal = request.principal!;
      if (!hasRole(workspaceRole, "admin")) {
        return reply.status(403).send({
          error: {
            code: "FORBIDDEN",
            message: "Only workspace admins or owners can manage webhooks",
            requestId: request.id,
          },
        });
      }

      const webhooks = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const res = await client.query<WebhookRow>(
            `SELECT id, workspace_id, channel_id, name, avatar_url, token_prefix, is_active, last_used_at, created_at
             FROM incoming_webhooks
             WHERE workspace_id = $1
             ORDER BY created_at DESC`,
            [workspaceId],
          );
          return res.rows.map(serializeWebhook);
        },
      );

      return reply.status(200).send({ webhooks });
    },
  );

  // POST /workspaces/:workspaceId/webhooks
  fastify.post(
    "/workspaces/:workspaceId/webhooks",
    {
      ...openApiDoc({
        tags: ["Integrations"],
        summary: "Create an incoming webhook for a channel (admin/owner only)",
        bearerAuth: true,
        params: workspaceIdParamSchema,
        body: createWebhookSchema,
        response: { 201: createdWebhookResponseSchema },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId, role: workspaceRole } = request.membership!;
      const principal = request.principal!;
      if (!hasRole(workspaceRole, "admin")) {
        return reply.status(403).send({
          error: {
            code: "FORBIDDEN",
            message: "Only workspace admins or owners can create webhooks",
            requestId: request.id,
          },
        });
      }

      const body = createWebhookSchema.parse(request.body);
      const { rawToken, tokenPrefix, tokenHash } = generateWebhookToken();
      const webhookId = crypto.randomUUID();

      const result = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const chRes = await client.query<{ id: string; type: string }>(
            `SELECT id, type FROM channels WHERE id = $1 AND workspace_id = $2`,
            [body.channelId, workspaceId],
          );
          const ch = chRes.rows[0];
          if (!ch || ch.type === "dm") {
            return { error: "CHANNEL_NOT_FOUND" as const };
          }

          const insRes = await client.query<WebhookRow>(
            `INSERT INTO incoming_webhooks (
               id, workspace_id, channel_id, created_by, name, avatar_url, token_hash, token_prefix
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             RETURNING id, workspace_id, channel_id, name, avatar_url, token_prefix, is_active, last_used_at, created_at`,
            [
              webhookId,
              workspaceId,
              body.channelId,
              principal.userId,
              body.name,
              body.avatarUrl ?? null,
              tokenHash,
              tokenPrefix,
            ],
          );

          return { webhook: serializeWebhook(insRes.rows[0]!) };
        },
      );

      if ("error" in result) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Target channel not found", requestId: request.id },
        });
      }

      const apiBase = `http://localhost:${config.PORT}`;
      return reply.status(201).send({
        webhook: {
          ...result.webhook,
          token: rawToken,
          webhookUrl: `${apiBase}/api/v1/webhooks/incoming/${rawToken}`,
        },
      });
    },
  );

  // PATCH /workspaces/:workspaceId/webhooks/:webhookId
  fastify.patch(
    "/workspaces/:workspaceId/webhooks/:webhookId",
    {
      ...openApiDoc({
        tags: ["Integrations"],
        summary: "Update incoming webhook settings (admin/owner only)",
        bearerAuth: true,
        params: webhookParamSchema,
        body: updateWebhookSchema,
        response: { 200: z.object({ webhook: webhookDtoSchema }) },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId, role: workspaceRole } = request.membership!;
      const { webhookId } = request.params as { webhookId: string };
      const principal = request.principal!;

      if (!hasRole(workspaceRole, "admin")) {
        return reply.status(403).send({
          error: {
            code: "FORBIDDEN",
            message: "Only workspace admins or owners can update webhooks",
            requestId: request.id,
          },
        });
      }

      if (!z.string().uuid().safeParse(webhookId).success) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Webhook not found", requestId: request.id },
        });
      }

      const body = updateWebhookSchema.parse(request.body);

      const result = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const existingRes = await client.query<WebhookRow>(
            `SELECT id, workspace_id, channel_id, name, avatar_url, token_prefix, is_active, last_used_at, created_at
             FROM incoming_webhooks
             WHERE id = $1 AND workspace_id = $2`,
            [webhookId, workspaceId],
          );
          const existing = existingRes.rows[0];
          if (!existing) {
            return { error: "NOT_FOUND" as const };
          }

          if (body.channelId) {
            const chRes = await client.query<{ id: string; type: string }>(
              `SELECT id, type FROM channels WHERE id = $1 AND workspace_id = $2`,
              [body.channelId, workspaceId],
            );
            if (!chRes.rows[0] || chRes.rows[0].type === "dm") {
              return { error: "CHANNEL_NOT_FOUND" as const };
            }
          }

          const updRes = await client.query<WebhookRow>(
            `UPDATE incoming_webhooks
             SET name = $1,
                 channel_id = $2,
                 avatar_url = $3,
                 is_active = $4
             WHERE id = $5 AND workspace_id = $6
             RETURNING id, workspace_id, channel_id, name, avatar_url, token_prefix, is_active, last_used_at, created_at`,
            [
              body.name ?? existing.name,
              body.channelId ?? existing.channel_id,
              body.avatarUrl !== undefined ? body.avatarUrl : existing.avatar_url,
              body.isActive !== undefined ? body.isActive : existing.is_active,
              webhookId,
              workspaceId,
            ],
          );

          return { webhook: serializeWebhook(updRes.rows[0]!) };
        },
      );

      if ("error" in result) {
        return reply.status(404).send({
          error: {
            code: "NOT_FOUND",
            message:
              result.error === "CHANNEL_NOT_FOUND"
                ? "Target channel not found"
                : "Webhook not found",
            requestId: request.id,
          },
        });
      }

      return reply.status(200).send({ webhook: result.webhook });
    },
  );

  // DELETE /workspaces/:workspaceId/webhooks/:webhookId
  fastify.delete(
    "/workspaces/:workspaceId/webhooks/:webhookId",
    {
      ...openApiDoc({
        tags: ["Integrations"],
        summary: "Delete an incoming webhook (admin/owner only)",
        bearerAuth: true,
        params: webhookParamSchema,
        response: { 204: z.undefined() },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId, role: workspaceRole } = request.membership!;
      const { webhookId } = request.params as { webhookId: string };
      const principal = request.principal!;

      if (!hasRole(workspaceRole, "admin")) {
        return reply.status(403).send({
          error: {
            code: "FORBIDDEN",
            message: "Only workspace admins or owners can delete webhooks",
            requestId: request.id,
          },
        });
      }

      if (!z.string().uuid().safeParse(webhookId).success) {
        return reply.status(204).send();
      }

      await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) =>
          client.query(`DELETE FROM incoming_webhooks WHERE id = $1 AND workspace_id = $2`, [
            webhookId,
            workspaceId,
          ]),
      );

      return reply.status(204).send();
    },
  );
};
