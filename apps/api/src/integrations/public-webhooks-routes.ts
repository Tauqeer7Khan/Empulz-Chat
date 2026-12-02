import crypto from "node:crypto";
import type { FastifyPluginAsync } from "fastify";
import type { Pool } from "pg";
import { ingestWebhookPayloadSchema, z } from "@empulz/shared";
import type { AppDependencies } from "../app.js";
import { createRateLimiter, type ValkeyRateLimitClient } from "../auth/rate-limiter.js";
import { openApiDoc, webhookIngestParamSchema } from "../openapi.js";
import { allocateChannelSeq, appendChannelEvent } from "../realtime/channel-events.js";
import { publishWorkspaceEvent } from "../realtime/events.js";
import { withTenantContext } from "../security/rls-context.js";
import { hashWebhookToken } from "./webhook-tokens.js";

interface ResolvedWebhookRow {
  id: string;
  workspace_id: string;
  channel_id: string;
  created_by: string | null;
  name: string;
  avatar_url: string | null;
}

export const publicWebhooksRoutes: FastifyPluginAsync<{ deps: AppDependencies }> = async (
  fastify,
  opts,
) => {
  const { deps } = opts;
  const { db, valkey } = deps;
  const pool = db as unknown as Pool;

  const webhookIngestRateLimiter = createRateLimiter(valkey as unknown as ValkeyRateLimitClient, {
    prefix: "webhook_ingest",
    limit: 30,
    windowSeconds: 60, // 30 requests per minute per webhook token
    keyExtractor: (req) => {
      const token = (req.params as { token?: string }).token ?? "";
      return [`tok:${hashWebhookToken(token)}`];
    },
  });

  // POST /webhooks/incoming/:token
  fastify.post(
    "/webhooks/incoming/:token",
    {
      ...openApiDoc({
        tags: ["Integrations"],
        summary: "Ingest an external JSON payload into a channel via incoming webhook token",
        params: webhookIngestParamSchema,
        body: ingestWebhookPayloadSchema,
        response: {
          201: z.object({
            id: z.string().uuid(),
            channelId: z.string().uuid(),
            createdAt: z.string(),
          }),
        },
      }),
      preHandler: [webhookIngestRateLimiter],
    },
    async (request, reply) => {
      const rawToken = (request.params as { token?: string }).token ?? "";
      if (!rawToken || rawToken.length < 16) {
        return reply.status(404).send({
          error: {
            code: "NOT_FOUND",
            message: "Webhook not found or inactive",
            requestId: request.id,
          },
        });
      }

      const body = ingestWebhookPayloadSchema.parse(request.body);
      const tokenHash = hashWebhookToken(rawToken);

      const lookupRes = await pool.query<ResolvedWebhookRow>(
        `SELECT id, workspace_id, channel_id, created_by, name, avatar_url
         FROM resolve_incoming_webhook_by_token_hash($1)`,
        [tokenHash],
      );
      const webhook = lookupRes.rows[0];
      if (!webhook || !webhook.created_by) {
        return reply.status(404).send({
          error: {
            code: "NOT_FOUND",
            message: "Webhook not found or inactive",
            requestId: request.id,
          },
        });
      }

      const messageId = crypto.randomUUID();
      const clientMsgId = crypto.randomUUID();
      const botMetadata = {
        is_webhook: true,
        webhook_id: webhook.id,
        webhook_name: body.username || webhook.name,
        webhook_avatar: body.avatarUrl || webhook.avatar_url || null,
      };

      const result = await withTenantContext(
        pool,
        { workspaceId: webhook.workspace_id, userId: webhook.created_by },
        async (_tx, client) => {
          const chRes = await client.query<{ id: string; archived_at: Date | null }>(
            `SELECT id, archived_at FROM channels WHERE id = $1 AND workspace_id = $2`,
            [webhook.channel_id, webhook.workspace_id],
          );
          const channel = chRes.rows[0];
          if (!channel) {
            return { error: "NOT_FOUND" as const };
          }
          if (channel.archived_at) {
            return { error: "CHANNEL_ARCHIVED" as const };
          }

          const seq = await allocateChannelSeq(client, webhook.channel_id);
          const insRes = await client.query<{ id: string; seq: string | number; created_at: Date }>(
            `INSERT INTO messages (
               id, workspace_id, channel_id, seq, author_id, client_msg_id, kind, body, metadata
             ) VALUES ($1, $2, $3, $4, $5, $6, 'user', $7, $8::jsonb)
             RETURNING id, seq, created_at`,
            [
              messageId,
              webhook.workspace_id,
              webhook.channel_id,
              seq,
              webhook.created_by,
              clientMsgId,
              body.text,
              JSON.stringify(botMetadata),
            ],
          );
          await appendChannelEvent(client, {
            workspaceId: webhook.workspace_id,
            channelId: webhook.channel_id,
            seq,
            type: "message.created",
            messageId,
            actorUserId: webhook.created_by,
            payload: { messageId, kind: "user", webhookId: webhook.id },
          });

          await client.query(
            `UPDATE channels
             SET last_message_id = $1, last_message_at = $2
             WHERE id = $3 AND (last_message_id IS NULL OR last_message_id < $1)`,
            [insRes.rows[0]!.id, insRes.rows[0]!.created_at, webhook.channel_id],
          );

          await client.query(`UPDATE incoming_webhooks SET last_used_at = now() WHERE id = $1`, [
            webhook.id,
          ]);

          return {
            seq,
            createdAt: new Date(insRes.rows[0]!.created_at).toISOString(),
          };
        },
      );

      if ("error" in result) {
        if (result.error === "CHANNEL_ARCHIVED") {
          return reply.status(400).send({
            error: {
              code: "CHANNEL_ARCHIVED",
              message: "Cannot post to an archived channel",
              requestId: request.id,
            },
          });
        }
        return reply.status(404).send({
          error: {
            code: "NOT_FOUND",
            message: "Webhook not found or inactive",
            requestId: request.id,
          },
        });
      }

      await publishWorkspaceEvent(
        valkey,
        {
          type: "message.created",
          workspaceId: webhook.workspace_id,
          channelId: webhook.channel_id,
          data: {
            id: messageId,
            channelId: webhook.channel_id,
            seq: result.seq,
            authorId: webhook.created_by,
            author: { displayName: botMetadata.webhook_name },
            kind: "user",
            body: body.text,
            metadata: botMetadata,
            parentId: null,
            replyCount: 0,
            lastReplyAt: null,
            pinnedAt: null,
            pinnedBy: null,
            pinnedByName: null,
            createdAt: result.createdAt,
            editedAt: null,
            deletedAt: null,
            reactions: [],
            mentions: [],
            specialMentions: [],
            parsedMentions: [],
            unfurls: [],
            attachments: [],
          },
        },
        request.log,
      );

      return reply.status(201).send({
        id: messageId,
        channelId: webhook.channel_id,
        createdAt: result.createdAt,
      });
    },
  );
};
