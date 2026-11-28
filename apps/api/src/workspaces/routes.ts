import crypto from "node:crypto";
import type { FastifyPluginAsync } from "fastify";
import type { Pool } from "pg";
import {
  auditLogQuerySchema,
  createWorkspaceSchema,
  createInviteSchema,
  redeemInviteSchema,
  updateMemberRoleSchema,
  updateMemberStatusSchema,
  WS_PRESENCE_SNAPSHOT_LIMIT,
  z,
} from "@empulz/shared";
import type { Redis } from "ioredis";
import { getWorkspaceOnlineUsers } from "../realtime/presence.js";
import type { AppDependencies } from "../app.js";
import { createRequireAuth } from "../auth/middleware.js";
import { createRateLimiter, type ValkeyRateLimitClient } from "../auth/rate-limiter.js";
import {
  createRequireWorkspaceMember,
  requireRole,
  hasRole,
  type WorkspaceRole,
} from "../authz/index.js";
import { withTenantContext, withInviteLookup } from "../security/rls-context.js";
import {
  genericOkSchema,
  openApiDoc,
  workspaceAuditLogsResponseSchema,
  workspaceDtoSchema,
  workspaceIdParamSchema,
  workspaceInviteParamSchema,
  workspaceUserParamSchema,
} from "../openapi.js";
import { recordTenantAuditLog } from "./audit.js";
import { channelEvents } from "../realtime/channel-events.js";
import {
  CTRL_MEMBERSHIP_CHANNEL,
  publishControlEvent,
  publishWorkspaceEvent,
} from "../realtime/events.js";

function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  const suffix = crypto.randomBytes(3).toString("hex");
  return `${base || "workspace"}-${suffix}`;
}

export const workspaceRoutes: FastifyPluginAsync<{
  deps: AppDependencies;
  now?: () => number;
}> = async (fastify, opts) => {
  const { deps, now } = opts;
  const { db, valkey, config } = deps;
  const pool = db as unknown as Pool;

  const requireAuth = createRequireAuth(db, config.JWT_ACCESS_SECRET);
  const requireWorkspaceMember = createRequireWorkspaceMember(pool);

  // Rate limiter for invite redemption: 20/hour per user and per IP (fail closed)
  const redeemRateLimiter = createRateLimiter(valkey as unknown as ValkeyRateLimitClient, {
    prefix: "invite_redeem",
    limit: 20,
    windowSeconds: 3600,
    keyExtractor: (req) => {
      const keys = [`ip:${req.ip}`];
      if (req.principal?.userId) {
        keys.push(`user:${req.principal.userId}`);
      }
      return keys;
    },
  });

  // POST /workspaces
  fastify.post(
    "/workspaces",
    {
      ...openApiDoc({
        tags: ["Workspaces"],
        summary: "Create a new workspace",
        bearerAuth: true,
        body: createWorkspaceSchema,
        response: { 201: z.object({ workspace: workspaceDtoSchema }) },
      }),
      preHandler: [requireAuth],
    },
    async (request, reply) => {
      const principal = request.principal!;
      const body = createWorkspaceSchema.parse(request.body);

      const workspaceId = crypto.randomUUID();
      const slug = slugify(body.name);

      const newWorkspace = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const wsRes = await client.query(
            `INSERT INTO workspaces (id, slug, name, created_at)
           VALUES ($1, $2, $3, now())
           RETURNING id, slug, name, created_at`,
            [workspaceId, slug, body.name],
          );

          await client.query(
            `INSERT INTO workspace_members (workspace_id, user_id, role, joined_at)
           VALUES ($1, $2, 'owner', now())`,
            [workspaceId, principal.userId],
          );

          // Auto-create public #general channel and add creator
          const genRes = await client.query(
            `INSERT INTO channels (id, workspace_id, type, name, topic, created_by)
           VALUES (uuidv7(), $1, 'public', 'general', 'General discussion', $2)
           RETURNING id`,
            [workspaceId, principal.userId],
          );
          const generalChannelId = genRes.rows[0].id;

          const genMemInsert = await client.query(
            `INSERT INTO channel_members (channel_id, workspace_id, user_id)
           VALUES ($1, $2, $3)
           ON CONFLICT (channel_id, user_id) DO NOTHING
           RETURNING user_id`,
            [generalChannelId, workspaceId, principal.userId],
          );

          const systemMessage =
            genMemInsert.rows.length > 0
              ? await channelEvents.onMemberJoined(client, {
                  workspaceId,
                  channelId: generalChannelId,
                  userId: principal.userId,
                })
              : null;

          await recordTenantAuditLog(client, {
            workspaceId,
            actorId: principal.userId,
            actorType: "user",
            action: "channel.created",
            metadata: { channelId: generalChannelId, name: "general", type: "public" },
            ipAddress: request.ip,
            userAgent: request.headers["user-agent"],
          });

          await recordTenantAuditLog(client, {
            workspaceId,
            actorId: principal.userId,
            actorType: "user",
            action: "workspace.created",
            metadata: { name: body.name, slug },
            ipAddress: request.ip,
            userAgent: request.headers["user-agent"],
          });

          return {
            workspace: wsRes.rows[0] as {
              id: string;
              slug: string;
              name: string;
              created_at: Date;
            },
            generalChannelId,
            systemMessage,
          };
        },
      );

      if (newWorkspace.systemMessage) {
        await publishControlEvent(
          valkey,
          CTRL_MEMBERSHIP_CHANNEL,
          {
            type: "channel.member_added",
            workspaceId: newWorkspace.workspace.id,
            channelId: newWorkspace.generalChannelId,
            userId: principal.userId,
          },
          request.log,
        );
        await publishWorkspaceEvent(
          valkey,
          {
            type: "message.created",
            workspaceId: newWorkspace.workspace.id,
            channelId: newWorkspace.generalChannelId,
            data: newWorkspace.systemMessage,
          },
          request.log,
        );
      }

      return reply.status(201).send({
        workspace: {
          id: newWorkspace.workspace.id,
          slug: newWorkspace.workspace.slug,
          name: newWorkspace.workspace.name,
          role: "owner",
          createdAt: newWorkspace.workspace.created_at,
        },
      });
    },
  );

  // GET /workspaces (mine + my role)
  fastify.get(
    "/workspaces",
    {
      ...openApiDoc({
        tags: ["Workspaces"],
        summary: "List workspaces for current user",
        bearerAuth: true,
        response: { 200: z.object({ workspaces: z.array(workspaceDtoSchema) }) },
      }),
      preHandler: [requireAuth],
    },
    async (request, reply) => {
      const principal = request.principal!;
      const res = await withTenantContext(
        pool,
        { userId: principal.userId },
        async (_tx, client) => {
          return client.query(
            `SELECT w.id, w.slug, w.name, m.role, w.created_at
         FROM workspaces w
         JOIN workspace_members m ON m.workspace_id = w.id
         WHERE m.user_id = $1
         ORDER BY w.created_at DESC`,
            [principal.userId],
          );
        },
      );

      return reply.status(200).send({
        workspaces: res.rows.map(
          (r: { id: string; slug: string; name: string; role: string; created_at: Date }) => ({
            id: r.id,
            slug: r.slug,
            name: r.name,
            role: r.role,
            createdAt: r.created_at,
          }),
        ),
      });
    },
  );

  // GET /workspaces/:workspaceId
  fastify.get(
    "/workspaces/:workspaceId",
    {
      ...openApiDoc({
        tags: ["Workspaces"],
        summary: "Get workspace details",
        bearerAuth: true,
        params: workspaceIdParamSchema,
        response: { 200: z.object({ workspace: workspaceDtoSchema }) },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId, role } = request.membership!;
      const res = await withTenantContext(
        pool,
        { workspaceId, userId: request.principal!.userId },
        async (_tx, client) => {
          return client.query(
            `SELECT id, slug, name, created_at
             FROM workspaces
             WHERE id = $1`,
            [workspaceId],
          );
        },
      );

      const ws = res.rows[0] as
        { id: string; slug: string; name: string; created_at: Date } | undefined;
      if (!ws) {
        return reply.status(403).send({
          error: { code: "FORBIDDEN", message: "Forbidden", requestId: request.id },
        });
      }

      return reply.status(200).send({
        workspace: {
          id: ws.id,
          slug: ws.slug,
          name: ws.name,
          role,
          createdAt: ws.created_at,
        },
      });
    },
  );

  // GET /workspaces/:workspaceId/members (displayName, role, joinedAt; email only for admin+)
  fastify.get(
    "/workspaces/:workspaceId/members",
    {
      ...openApiDoc({
        tags: ["Workspaces"],
        summary: "List workspace members",
        bearerAuth: true,
        params: workspaceIdParamSchema,
        response: { 200: genericOkSchema },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId, role } = request.membership!;
      const canSeeEmail = hasRole(role, "admin");

      const res = await withTenantContext(
        pool,
        { workspaceId, userId: request.principal!.userId },
        async (_tx, client) => {
          return client.query(
            `SELECT
               m.user_id,
               u.email,
               u.display_name,
               u.avatar_url,
               m.role,
               m.joined_at,
               m.custom_status_text,
               m.custom_status_emoji,
               m.custom_status_expires_at
             FROM workspace_members m
             JOIN users u ON u.id = m.user_id
             WHERE m.workspace_id = $1
             ORDER BY m.joined_at ASC`,
            [workspaceId],
          );
        },
      );

      return reply.status(200).send({
        members: res.rows.map(
          (r: {
            user_id: string;
            email: string;
            display_name: string;
            avatar_url: string | null;
            role: string;
            joined_at: Date;
            custom_status_text: string | null;
            custom_status_emoji: string | null;
            custom_status_expires_at: Date | null;
          }) => ({
            id: r.user_id,
            displayName: r.display_name,
            avatarUrl: r.avatar_url,
            role: r.role,
            joinedAt: r.joined_at,
            customStatusText: r.custom_status_text,
            customStatusEmoji: r.custom_status_emoji,
            customStatusExpiresAt: r.custom_status_expires_at
              ? r.custom_status_expires_at.toISOString()
              : null,
            ...(canSeeEmail ? { email: r.email } : {}),
          }),
        ),
      });
    },
  );

  // PATCH /workspaces/:workspaceId/members/me/status
  fastify.patch(
    "/workspaces/:workspaceId/members/me/status",
    {
      ...openApiDoc({
        tags: ["Workspaces"],
        summary: "Update current member custom status",
        bearerAuth: true,
        params: workspaceIdParamSchema,
        body: updateMemberStatusSchema,
        response: { 200: genericOkSchema },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId } = request.membership!;
      const principal = request.principal!;
      const body = updateMemberStatusSchema.parse(request.body ?? {});

      const normalizedText =
        body.customStatusText && body.customStatusText.length > 0 ? body.customStatusText : null;
      const normalizedEmoji =
        body.customStatusEmoji && body.customStatusEmoji.length > 0 ? body.customStatusEmoji : null;
      const expiresAt = body.customStatusExpiresAt ? new Date(body.customStatusExpiresAt) : null;

      const row = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const res = await client.query<{
            custom_status_text: string | null;
            custom_status_emoji: string | null;
            custom_status_expires_at: Date | null;
          }>(
            `UPDATE workspace_members
             SET custom_status_text = $1,
                 custom_status_emoji = $2,
                 custom_status_source = 'manual',
                 custom_status_expires_at = $3
             WHERE workspace_id = $4 AND user_id = $5
             RETURNING custom_status_text, custom_status_emoji, custom_status_expires_at`,
            [normalizedText, normalizedEmoji, expiresAt, workspaceId, principal.userId],
          );
          return res.rows[0] ?? null;
        },
      );

      if (!row) {
        return reply.status(403).send({
          error: { code: "FORBIDDEN", message: "Forbidden", requestId: request.id },
        });
      }

      const payload = {
        userId: principal.userId,
        customStatusText: row.custom_status_text,
        customStatusEmoji: row.custom_status_emoji,
        customStatusExpiresAt: row.custom_status_expires_at
          ? row.custom_status_expires_at.toISOString()
          : null,
      };

      await publishWorkspaceEvent(
        valkey,
        {
          type: "member.status_updated",
          workspaceId,
          data: payload,
        },
        request.log,
      );

      return reply.status(200).send({ status: payload });
    },
  );

  // POST /workspaces/:workspaceId/invites (admin+; returns raw token ONCE)
  fastify.post(
    "/workspaces/:workspaceId/invites",
    {
      ...openApiDoc({
        tags: ["Workspaces"],
        summary: "Create workspace invite",
        bearerAuth: true,
        params: workspaceIdParamSchema,
        body: createInviteSchema,
        response: { 201: genericOkSchema },
      }),
      preHandler: [requireAuth, requireWorkspaceMember, requireRole("admin")],
    },
    async (request, reply) => {
      const { workspaceId } = request.membership!;
      const principal = request.principal!;
      const body = createInviteSchema.parse(request.body ?? {});

      const rawToken = crypto.randomBytes(32).toString("hex");
      const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");
      const expiresInHours = body.expiresInHours ?? 168;
      const expiresAt = new Date(Date.now() + expiresInHours * 3600 * 1000);

      const res = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const invRes = await client.query(
            `INSERT INTO workspace_invites (
               workspace_id,
               token_hash,
               created_by,
               expires_at,
               max_uses,
               use_count,
               created_at
             ) VALUES ($1, $2, $3, $4, $5, 0, now())
             RETURNING id, expires_at, max_uses, created_at`,
            [workspaceId, tokenHash, principal.userId, expiresAt, body.maxUses ?? null],
          );

          const row = invRes.rows[0] as {
            id: string;
            expires_at: Date;
            max_uses: number | null;
            created_at: Date;
          };

          await recordTenantAuditLog(client, {
            workspaceId,
            actorId: principal.userId,
            actorType: "user",
            action: "invite.created",
            metadata: {
              inviteId: row.id,
              maxUses: body.maxUses ?? null,
              expiresAt,
            },
            ipAddress: request.ip,
            userAgent: request.headers["user-agent"],
          });

          return row;
        },
      );

      return reply.status(201).send({
        invite: {
          id: res.id,
          token: rawToken,
          expiresAt: res.expires_at,
          maxUses: res.max_uses,
          createdAt: res.created_at,
        },
      });
    },
  );

  // GET /workspaces/:workspaceId/invites (admin+, no tokens)
  fastify.get(
    "/workspaces/:workspaceId/invites",
    {
      ...openApiDoc({
        tags: ["Workspaces"],
        summary: "List active workspace invites",
        bearerAuth: true,
        params: workspaceIdParamSchema,
        response: { 200: genericOkSchema },
      }),
      preHandler: [requireAuth, requireWorkspaceMember, requireRole("admin")],
    },
    async (request, reply) => {
      const { workspaceId } = request.membership!;
      const res = await withTenantContext(
        pool,
        { workspaceId, userId: request.principal!.userId },
        async (_tx, client) => {
          return client.query(
            `SELECT id, created_by, expires_at, max_uses, use_count, revoked_at, created_at
             FROM workspace_invites
             WHERE workspace_id = $1
             ORDER BY created_at DESC`,
            [workspaceId],
          );
        },
      );

      return reply.status(200).send({
        invites: res.rows.map(
          (r: {
            id: string;
            created_by: string;
            expires_at: Date;
            max_uses: number | null;
            use_count: number;
            revoked_at: Date | null;
            created_at: Date;
          }) => ({
            id: r.id,
            createdBy: r.created_by,
            expiresAt: r.expires_at,
            maxUses: r.max_uses,
            useCount: r.use_count,
            revokedAt: r.revoked_at,
            createdAt: r.created_at,
          }),
        ),
      });
    },
  );

  // DELETE /workspaces/:workspaceId/invites/:inviteId (revoke)
  fastify.delete(
    "/workspaces/:workspaceId/invites/:inviteId",
    {
      ...openApiDoc({
        tags: ["Workspaces"],
        summary: "Revoke workspace invite",
        bearerAuth: true,
        params: workspaceInviteParamSchema,
        response: { 200: genericOkSchema },
      }),
      preHandler: [requireAuth, requireWorkspaceMember, requireRole("admin")],
    },
    async (request, reply) => {
      const { workspaceId } = request.membership!;
      const { inviteId } = request.params as { inviteId?: string };

      if (!inviteId || !z.string().uuid().safeParse(inviteId).success) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Invite not found", requestId: request.id },
        });
      }

      const res = await withTenantContext(
        pool,
        { workspaceId, userId: request.principal!.userId },
        async (_tx, client) => {
          const updateRes = await client.query(
            `UPDATE workspace_invites
             SET revoked_at = now()
             WHERE id = $1 AND workspace_id = $2 AND revoked_at IS NULL
             RETURNING id`,
            [inviteId, workspaceId],
          );

          if (updateRes.rows.length === 0) {
            return null;
          }

          await recordTenantAuditLog(client, {
            workspaceId,
            actorId: request.principal!.userId,
            actorType: "user",
            action: "invite.revoked",
            metadata: { inviteId },
            ipAddress: request.ip,
            userAgent: request.headers["user-agent"],
          });

          return updateRes.rows[0];
        },
      );

      if (!res) {
        return reply.status(404).send({
          error: {
            code: "NOT_FOUND",
            message: "Invite not found or already revoked",
            requestId: request.id,
          },
        });
      }

      return reply.status(200).send({ status: "ok" });
    },
  );

  // POST /invites/redeem {token}
  fastify.post(
    "/invites/redeem",
    {
      ...openApiDoc({
        tags: ["Workspaces"],
        summary: "Redeem workspace invite token",
        bearerAuth: true,
        body: redeemInviteSchema,
        response: { 200: genericOkSchema },
      }),
      preHandler: [requireAuth, redeemRateLimiter],
    },
    async (request, reply) => {
      const principal = request.principal!;
      const body = redeemInviteSchema.parse(request.body);

      const tokenHash = crypto.createHash("sha256").update(body.token.trim()).digest("hex");

      // 1. Lookup tx with invite token GUC -> trusted workspace_id from DB
      const lookup = await withInviteLookup(pool, tokenHash, async (_tx, client) => {
        const res = await client.query(
          `SELECT id, workspace_id
           FROM workspace_invites
           WHERE token_hash = $1`,
          [tokenHash],
        );
        return res.rows[0] as { id: string; workspace_id: string } | undefined;
      });

      if (!lookup) {
        return reply.status(404).send({
          error: {
            code: "NOT_FOUND",
            message: "Invite not found or invalid",
            requestId: request.id,
          },
        });
      }

      // 2. New withTenantContext tx on that workspace: re-select FOR UPDATE, validate, insert member, increment use_count, audit
      const result = await withTenantContext(
        pool,
        { workspaceId: lookup.workspace_id, userId: principal.userId },
        async (_tx, client) => {
          const inviteRes = await client.query(
            `SELECT id, workspace_id, expires_at, max_uses, use_count, revoked_at
             FROM workspace_invites
             WHERE id = $1
             FOR UPDATE`,
            [lookup.id],
          );

          const invite = inviteRes.rows[0] as
            | {
                id: string;
                workspace_id: string;
                expires_at: Date;
                max_uses: number | null;
                use_count: number;
                revoked_at: Date | null;
              }
            | undefined;

          if (!invite) {
            return { error: "NOT_FOUND" as const };
          }

          const now = new Date();
          if (
            invite.revoked_at !== null ||
            invite.expires_at <= now ||
            (invite.max_uses !== null && invite.use_count >= invite.max_uses)
          ) {
            return { error: "NOT_FOUND" as const };
          }

          // Check if already a member (idempotent)
          const memberRes = await client.query(
            `SELECT role FROM workspace_members WHERE workspace_id = $1 AND user_id = $2`,
            [lookup.workspace_id, principal.userId],
          );

          if (memberRes.rows.length > 0) {
            return { status: "ok" as const, workspaceId: lookup.workspace_id, alreadyMember: true };
          }

          // Insert new member
          await client.query(
            `INSERT INTO workspace_members (workspace_id, user_id, role, joined_at)
             VALUES ($1, $2, 'member', now())
             ON CONFLICT (workspace_id, user_id) DO NOTHING`,
            [lookup.workspace_id, principal.userId],
          );

          // Auto-join public #general if it exists
          let generalSystemMessage: { channelId: string; message: unknown } | null = null;
          const genRes = await client.query(
            `SELECT id FROM channels WHERE workspace_id = $1 AND name = 'general' AND type = 'public'`,
            [lookup.workspace_id],
          );
          if (genRes.rows.length > 0) {
            const generalId = genRes.rows[0].id;
            const genMemInsert = await client.query(
              `INSERT INTO channel_members (channel_id, workspace_id, user_id, last_read_message_id)
               SELECT c.id, $2, $3, c.last_message_id
               FROM channels c
               WHERE c.id = $1
               ON CONFLICT (channel_id, user_id) DO NOTHING
               RETURNING user_id`,
              [generalId, lookup.workspace_id, principal.userId],
            );
            if (genMemInsert.rows.length > 0) {
              const msg = await channelEvents.onMemberJoined(client, {
                workspaceId: lookup.workspace_id,
                channelId: generalId,
                userId: principal.userId,
              });
              if (msg) {
                generalSystemMessage = { channelId: generalId, message: msg };
              }
            }
            await recordTenantAuditLog(client, {
              workspaceId: lookup.workspace_id,
              actorId: principal.userId,
              actorType: "user",
              action: "channel.joined",
              metadata: { channelId: generalId },
              ipAddress: request.ip,
              userAgent: request.headers["user-agent"],
            });
          }

          // Increment use_count
          await client.query(
            `UPDATE workspace_invites
             SET use_count = use_count + 1
             WHERE id = $1`,
            [invite.id],
          );

          // Audit log
          await recordTenantAuditLog(client, {
            workspaceId: lookup.workspace_id,
            actorId: principal.userId,
            actorType: "user",
            action: "invite.redeemed",
            metadata: { inviteId: invite.id },
            ipAddress: request.ip,
            userAgent: request.headers["user-agent"],
          });

          return {
            status: "ok" as const,
            workspaceId: lookup.workspace_id,
            alreadyMember: false,
            generalSystemMessage,
          };
        },
      );

      if ("error" in result && result.error === "NOT_FOUND") {
        return reply.status(404).send({
          error: {
            code: "NOT_FOUND",
            message: "Invite not found or invalid",
            requestId: request.id,
          },
        });
      }

      if ("generalSystemMessage" in result && result.generalSystemMessage) {
        await publishControlEvent(
          valkey,
          CTRL_MEMBERSHIP_CHANNEL,
          {
            type: "channel.member_added",
            workspaceId: result.workspaceId,
            channelId: result.generalSystemMessage.channelId,
            userId: principal.userId,
          },
          request.log,
        );
        await publishWorkspaceEvent(
          valkey,
          {
            type: "message.created",
            workspaceId: result.workspaceId,
            channelId: result.generalSystemMessage.channelId,
            data: result.generalSystemMessage.message,
          },
          request.log,
        );
      }

      return reply.status(200).send({
        status: "ok",
        workspaceId: result.workspaceId,
      });
    },
  );

  // PATCH /workspaces/:workspaceId/members/:userId {role} (owner only; cannot change owner; never leave zero owners)
  fastify.patch(
    "/workspaces/:workspaceId/members/:userId",
    {
      ...openApiDoc({
        tags: ["Workspaces"],
        summary: "Update workspace member role",
        bearerAuth: true,
        params: workspaceUserParamSchema,
        body: updateMemberRoleSchema,
        response: { 200: genericOkSchema },
      }),
      preHandler: [requireAuth, requireWorkspaceMember, requireRole("owner")],
    },
    async (request, reply) => {
      const { workspaceId } = request.membership!;
      const { userId: targetUserId } = request.params as { userId?: string };
      const body = updateMemberRoleSchema.parse(request.body);

      if (!targetUserId || !z.string().uuid().safeParse(targetUserId).success) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Member not found", requestId: request.id },
        });
      }

      const res = await withTenantContext(
        pool,
        { workspaceId, userId: request.principal!.userId },
        async (_tx, client) => {
          const targetRes = await client.query(
            `SELECT user_id, role FROM workspace_members WHERE workspace_id = $1 AND user_id = $2 FOR UPDATE`,
            [workspaceId, targetUserId],
          );

          const target = targetRes.rows[0] as { user_id: string; role: WorkspaceRole } | undefined;
          if (!target) {
            return { error: "NOT_FOUND" as const };
          }

          // Never leave zero owners
          if (hasRole(target.role, "owner") && !hasRole(body.role, "owner")) {
            const countRes = await client.query(
              `SELECT count(*)::int as count FROM workspace_members WHERE workspace_id = $1 AND role = 'owner'`,
              [workspaceId],
            );
            const ownerCount = countRes.rows[0]?.count ?? 0;
            if (ownerCount <= 1) {
              return { error: "CANNOT_DEMOTE_LAST_OWNER" as const };
            }
          }

          await client.query(
            `UPDATE workspace_members SET role = $1 WHERE workspace_id = $2 AND user_id = $3`,
            [body.role, workspaceId, targetUserId],
          );

          await recordTenantAuditLog(client, {
            workspaceId,
            actorId: request.principal!.userId,
            actorType: "user",
            action: "member.role_changed",
            metadata: {
              targetUserId,
              oldRole: target.role,
              newRole: body.role,
            },
            ipAddress: request.ip,
            userAgent: request.headers["user-agent"],
          });

          return { member: { id: targetUserId, role: body.role } };
        },
      );

      if ("error" in res) {
        if (res.error === "NOT_FOUND") {
          return reply.status(404).send({
            error: { code: "NOT_FOUND", message: "Member not found", requestId: request.id },
          });
        }
        if (res.error === "CANNOT_DEMOTE_LAST_OWNER") {
          return reply.status(400).send({
            error: {
              code: "CANNOT_DEMOTE_LAST_OWNER",
              message: "Cannot demote the only workspace owner",
              requestId: request.id,
            },
          });
        }
      }

      return reply.status(200).send(res);
    },
  );

  // DELETE /workspaces/:workspaceId/members/:userId (owner: anyone except self; admin: only 'member'; /members/me = leave)
  fastify.delete(
    "/workspaces/:workspaceId/members/:userId",
    {
      ...openApiDoc({
        tags: ["Workspaces"],
        summary: "Remove or leave workspace membership",
        bearerAuth: true,
        params: workspaceUserParamSchema,
        response: { 200: genericOkSchema },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId, role: callerRole } = request.membership!;
      const { userId: targetParam } = request.params as { userId?: string };
      const principal = request.principal!;

      const isLeaving = targetParam === "me" || targetParam === principal.userId;
      const targetUserId = isLeaving ? principal.userId : targetParam;

      if (!targetUserId || !z.string().uuid().safeParse(targetUserId).success) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Member not found", requestId: request.id },
        });
      }

      if (isLeaving) {
        // Leave flow: last owner cannot leave
        const res = await withTenantContext(
          pool,
          { workspaceId, userId: principal.userId },
          async (_tx, client) => {
            if (hasRole(callerRole, "owner")) {
              const countRes = await client.query(
                `SELECT count(*)::int as count FROM workspace_members WHERE workspace_id = $1 AND role = 'owner'`,
                [workspaceId],
              );
              const ownerCount = countRes.rows[0]?.count ?? 0;
              if (ownerCount <= 1) {
                return { error: "CANNOT_LEAVE_AS_LAST_OWNER" as const };
              }
            }

            // Find private channels user belongs to
            const privRes = await client.query(
              `SELECT cm.channel_id
               FROM channel_members cm
               JOIN channels c ON c.id = cm.channel_id
               WHERE cm.workspace_id = $1 AND cm.user_id = $2 AND c.type = 'private'`,
              [workspaceId, principal.userId],
            );
            const privateChannelIds = privRes.rows.map((r: { channel_id: string }) => r.channel_id);

            // Delete non-DM channel_members rows
            await client.query(
              `DELETE FROM channel_members cm
               USING channels c
               WHERE cm.channel_id = c.id
                 AND cm.workspace_id = $1
                 AND cm.user_id = $2
                 AND c.type <> 'dm'`,
              [workspaceId, principal.userId],
            );

            await client.query(
              `DELETE FROM workspace_members WHERE workspace_id = $1 AND user_id = $2`,
              [workspaceId, principal.userId],
            );

            await recordTenantAuditLog(client, {
              workspaceId,
              actorId: principal.userId,
              actorType: "user",
              action: "member.left",
              metadata: { userId: principal.userId },
              ipAddress: request.ip,
              userAgent: request.headers["user-agent"],
            });

            return { status: "ok" as const, privateChannelIds };
          },
        );

        if ("error" in res && res.error === "CANNOT_LEAVE_AS_LAST_OWNER") {
          return reply.status(400).send({
            error: {
              code: "CANNOT_LEAVE_AS_LAST_OWNER",
              message: "Last owner cannot leave the workspace",
              requestId: request.id,
            },
          });
        }

        // Publish to Valkey Pub/Sub channel "ctrl:membership" for each private channel
        if ("privateChannelIds" in res && Array.isArray(res.privateChannelIds)) {
          for (const cid of res.privateChannelIds) {
            await valkey.publish?.(
              "ctrl:membership",
              JSON.stringify({
                type: "channel.member_removed",
                workspaceId,
                channelId: cid,
                userId: principal.userId,
              }),
            );
          }
        }

        // Publish to Valkey Pub/Sub channel "ctrl:membership"
        await valkey.publish?.(
          "ctrl:membership",
          JSON.stringify({ type: "member.removed", workspaceId, userId: principal.userId }),
        );

        return reply.status(200).send({ status: "ok" });
      }

      // Removal flow: removing another user
      if (!hasRole(callerRole, "admin")) {
        return reply.status(403).send({
          error: { code: "FORBIDDEN", message: "Forbidden", requestId: request.id },
        });
      }

      const res = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const targetRes = await client.query(
            `SELECT role FROM workspace_members WHERE workspace_id = $1 AND user_id = $2 FOR UPDATE`,
            [workspaceId, targetUserId],
          );

          const target = targetRes.rows[0] as { role: WorkspaceRole } | undefined;
          if (!target) {
            return { error: "NOT_FOUND" as const };
          }

          // Admin cannot remove owner or another admin
          if (!hasRole(callerRole, "owner")) {
            if (hasRole(target.role, "admin")) {
              return { error: "ADMIN_CANNOT_REMOVE_ADMIN_OR_OWNER" as const };
            }
          }

          // Find private channels user belongs to
          const privRes = await client.query(
            `SELECT cm.channel_id
             FROM channel_members cm
             JOIN channels c ON c.id = cm.channel_id
             WHERE cm.workspace_id = $1 AND cm.user_id = $2 AND c.type = 'private'`,
            [workspaceId, targetUserId],
          );
          const privateChannelIds = privRes.rows.map((r: { channel_id: string }) => r.channel_id);

          // Delete non-DM channel_members rows
          await client.query(
            `DELETE FROM channel_members cm
             USING channels c
             WHERE cm.channel_id = c.id
               AND cm.workspace_id = $1
               AND cm.user_id = $2
               AND c.type <> 'dm'`,
            [workspaceId, targetUserId],
          );

          await client.query(
            `DELETE FROM workspace_members WHERE workspace_id = $1 AND user_id = $2`,
            [workspaceId, targetUserId],
          );

          await recordTenantAuditLog(client, {
            workspaceId,
            actorId: principal.userId,
            actorType: "user",
            action: "member.removed",
            metadata: { targetUserId, removedBy: principal.userId },
            ipAddress: request.ip,
            userAgent: request.headers["user-agent"],
          });

          return { status: "ok" as const, privateChannelIds };
        },
      );

      if ("error" in res) {
        if (res.error === "NOT_FOUND") {
          return reply.status(404).send({
            error: { code: "NOT_FOUND", message: "Member not found", requestId: request.id },
          });
        }
        if (res.error === "ADMIN_CANNOT_REMOVE_ADMIN_OR_OWNER") {
          return reply.status(403).send({
            error: {
              code: "FORBIDDEN",
              message: "Admins cannot remove other admins or owners",
              requestId: request.id,
            },
          });
        }
      }

      // Publish to Valkey Pub/Sub channel "ctrl:membership" for each private channel
      if ("privateChannelIds" in res && Array.isArray(res.privateChannelIds)) {
        for (const cid of res.privateChannelIds) {
          await valkey.publish?.(
            "ctrl:membership",
            JSON.stringify({
              type: "channel.member_removed",
              workspaceId,
              channelId: cid,
              userId: targetUserId,
            }),
          );
        }
      }

      // Publish to Valkey Pub/Sub channel "ctrl:membership"
      await valkey.publish?.(
        "ctrl:membership",
        JSON.stringify({ type: "member.removed", workspaceId, userId: targetUserId }),
      );

      return reply.status(200).send({ status: "ok" });
    },
  );

  // GET /workspaces/:workspaceId/presence — pipelined ZCOUNT snapshot of online workspace members
  fastify.get(
    "/workspaces/:workspaceId/presence",
    {
      ...openApiDoc({
        tags: ["Workspaces"],
        summary: "Get online user IDs in workspace",
        bearerAuth: true,
        params: workspaceIdParamSchema,
        response: { 200: z.object({ online: z.array(z.string().uuid()) }) },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId } = request.membership!;
      const principal = request.principal!;

      const memberUserIds = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const res = await client.query<{ user_id: string }>(
            `SELECT user_id
             FROM workspace_members
             WHERE workspace_id = $1
             ORDER BY user_id ASC
             LIMIT $2`,
            [workspaceId, WS_PRESENCE_SNAPSHOT_LIMIT],
          );
          return res.rows.map((r) => r.user_id);
        },
      );

      const online = await getWorkspaceOnlineUsers(
        valkey as unknown as Redis,
        memberUserIds,
        now ? now() : undefined,
      );
      return reply.status(200).send({ online });
    },
  );

  // GET /workspaces/:workspaceId/audit-logs — Admin/Owner paginated audit log feed
  fastify.get(
    "/workspaces/:workspaceId/audit-logs",
    {
      ...openApiDoc({
        tags: ["Workspaces"],
        summary: "List workspace audit logs with filters and keyset pagination (Admin/Owner)",
        bearerAuth: true,
        params: workspaceIdParamSchema,
        querystring: auditLogQuerySchema,
        response: { 200: workspaceAuditLogsResponseSchema },
      }),
      preHandler: [requireAuth, requireWorkspaceMember, requireRole("admin")],
    },
    async (request, reply) => {
      const { workspaceId } = request.membership!;
      const principal = request.principal!;
      const query = auditLogQuerySchema.parse(request.query);

      const conditions = ["al.workspace_id = $1"];
      const params: unknown[] = [workspaceId];

      if (query.action) {
        params.push(query.action);
        conditions.push(`al.action = $${params.length}`);
      }
      if (query.actorId) {
        params.push(query.actorId);
        conditions.push(`al.actor_id = $${params.length}`);
      }
      if (query.before) {
        const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
          query.before,
        );
        if (isUuid) {
          params.push(query.before);
          conditions.push(`al.id < $${params.length}::uuid`);
        } else {
          params.push(new Date(query.before));
          conditions.push(`al.created_at < $${params.length}::timestamptz`);
        }
      }

      params.push(query.limit + 1);
      const limitParam = `$${params.length}`;

      const rows = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const res = await client.query<{
            id: string;
            action: string;
            actor_id: string | null;
            actor_name: string | null;
            actor_email: string | null;
            actor_avatar_url: string | null;
            target_type: string | null;
            target_id: string | null;
            metadata: Record<string, unknown> | null;
            ip_address: string | null;
            created_at: Date | string;
          }>(
            `SELECT al.id,
                    al.action,
                    al.actor_id,
                    u.display_name AS actor_name,
                    u.email AS actor_email,
                    u.avatar_url AS actor_avatar_url,
                    al.target_type,
                    al.target_id,
                    al.metadata,
                    al.ip_address,
                    al.created_at
             FROM audit_logs al
             LEFT JOIN users u ON u.id = al.actor_id
             WHERE ${conditions.join(" AND ")}
             ORDER BY al.created_at DESC, al.id DESC
             LIMIT ${limitParam}`,
            params,
          );
          return res.rows;
        },
      );

      const hasMore = rows.length > query.limit;
      const pageRows = hasMore ? rows.slice(0, query.limit) : rows;
      const nextCursor = hasMore ? pageRows[pageRows.length - 1]!.id : null;

      return reply.status(200).send({
        auditLogs: pageRows.map((row) => ({
          id: row.id,
          action: row.action,
          actorId: row.actor_id,
          actorName: row.actor_name ?? null,
          actorEmail: row.actor_email ?? null,
          actorAvatarUrl: row.actor_avatar_url ?? null,
          resourceType: row.target_type ?? null,
          resourceId: row.target_id ?? null,
          metadata: row.metadata ?? {},
          ipAddress: row.ip_address ?? null,
          createdAt:
            row.created_at instanceof Date
              ? row.created_at.toISOString()
              : new Date(row.created_at).toISOString(),
        })),
        nextCursor,
      });
    },
  );
};
