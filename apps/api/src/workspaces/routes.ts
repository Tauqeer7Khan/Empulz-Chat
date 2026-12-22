import crypto from "node:crypto";
import type { FastifyPluginAsync } from "fastify";
import type { Pool } from "pg";
import {
  auditLogQuerySchema,
  createWorkspaceInviteSchema,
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
import { createBlockLoginDemoUserPreHandler, isEmailInviteRequest } from "../login-demo/guard.js"; // LOGIN-DEMO (removable)
import { createRateLimiter, type ValkeyRateLimitClient } from "../auth/rate-limiter.js";
import {
  createRequireWorkspaceMember,
  requireRole,
  hasRole,
  type WorkspaceRole,
} from "../authz/index.js";
import { withTenantContext, withInviteLookup } from "../security/rls-context.js";
import {
  acceptInviteResponseSchema,
  genericOkSchema,
  inspectInviteResponseSchema,
  inviteTokenParamSchema,
  openApiDoc,
  workspaceAuditLogsResponseSchema,
  workspaceDtoSchema,
  workspaceIdParamSchema,
  workspaceInviteParamSchema,
  workspaceUserParamSchema,
} from "../openapi.js";
import { recordTenantAuditLog } from "./audit.js";
import { isEmailAllowedByWorkspaceAllowlist } from "./allowlist.js";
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
  const blockLoginDemoUser = createBlockLoginDemoUserPreHandler(db); // LOGIN-DEMO (removable)
  const blockLoginDemoEmailInvite = createBlockLoginDemoUserPreHandler(db, isEmailInviteRequest); // LOGIN-DEMO (removable)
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
      preHandler: [requireAuth, blockLoginDemoUser], // LOGIN-DEMO (removable)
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
               m.is_guest,
               m.guest_expires_at,
               COALESCE(m.timeout_until, m.timed_out_until) AS timeout_until,
               m.timeout_reason,
               m.joined_at,
               m.custom_status_text,
               m.custom_status_emoji,
               m.custom_status_expires_at,
               cr.custom_roles
             FROM workspace_members m
             JOIN users u ON u.id = m.user_id
             LEFT JOIN LATERAL (
               SELECT COALESCE(
                 json_agg(
                   json_build_object('id', r.id, 'name', r.name, 'color', r.color)
                   ORDER BY r.created_at ASC, r.name ASC
                 ),
                 '[]'::json
               ) AS custom_roles
               FROM member_roles mr
               JOIN roles r
                 ON r.id = mr.role_id AND r.workspace_id = mr.workspace_id
               WHERE mr.workspace_id = m.workspace_id
                 AND mr.user_id = m.user_id
             ) cr ON true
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
            is_guest: boolean;
            guest_expires_at: Date | null;
            timeout_until: Date | null;
            timeout_reason: string | null;
            joined_at: Date;
            custom_status_text: string | null;
            custom_status_emoji: string | null;
            custom_status_expires_at: Date | null;
            custom_roles?: Array<{ id: string; name: string; color: string }>;
          }) => ({
            id: r.user_id,
            displayName: r.display_name,
            avatarUrl: r.avatar_url,
            role: r.role,
            isGuest: r.is_guest,
            guestExpiresAt: r.guest_expires_at,
            timeoutUntil: r.timeout_until,
            timeoutReason: r.timeout_reason,
            joinedAt: r.joined_at,
            customRoles: Array.isArray(r.custom_roles) ? r.custom_roles : [],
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
  // POST /workspaces/:workspaceId/invites
  fastify.post(
    "/workspaces/:workspaceId/invites",
    {
      ...openApiDoc({
        tags: ["Workspaces"],
        summary: "Create workspace email invite or shareable invite link",
        bearerAuth: true,
        params: workspaceIdParamSchema,
        body: z.union([createWorkspaceInviteSchema, createInviteSchema]),
        response: { 201: genericOkSchema },
      }),
      preHandler: [
        requireAuth,
        blockLoginDemoEmailInvite,
        requireWorkspaceMember,
        requireRole("admin"),
      ], // LOGIN-DEMO (removable)
    },
    async (request, reply) => {
      const { workspaceId } = request.membership!;
      const principal = request.principal!;
      const rawBody = request.body;

      // Branch 1: Email invitation (Phase 2.1)
      if (rawBody && typeof rawBody === "object" && "email" in rawBody) {
        const emailBody = createWorkspaceInviteSchema.parse(rawBody);
        const rawToken = crypto.randomBytes(32).toString("hex");
        const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");
        const expiresAt = new Date(Date.now() + 7 * 24 * 3600 * 1000);

        const txResult = await withTenantContext(
          pool,
          { workspaceId, userId: principal.userId },
          async (_tx, client) => {
            const existingRes = await client.query<{ user_id: string }>(
              `SELECT wm.user_id
               FROM workspace_members wm
               INNER JOIN users u ON u.id = wm.user_id
               WHERE wm.workspace_id = $1
                 AND LOWER(u.email) = $2
                 AND u.deleted_at IS NULL
               LIMIT 1`,
              [workspaceId, emailBody.email],
            );
            if (existingRes.rows.length > 0) {
              return { error: "ALREADY_MEMBER" as const };
            }

            const allowlisted = await isEmailAllowedByWorkspaceAllowlist(
              client,
              workspaceId,
              emailBody.email,
            );
            if (!allowlisted) {
              return { error: "INVITE_EMAIL_NOT_ALLOWLISTED" as const };
            }

            const ctxRes = await client.query<{ workspace_name: string; inviter_name: string }>(
              `SELECT w.name AS workspace_name, u.display_name AS inviter_name
               FROM workspaces w
               JOIN users u ON u.id = $2
               WHERE w.id = $1`,
              [workspaceId, principal.userId],
            );
            const ctxRow = ctxRes.rows[0];
            if (!ctxRow) {
              return { error: "WORKSPACE_NOT_FOUND" as const };
            }

            const invRes = await client.query<{
              id: string;
              email: string;
              role: "admin" | "member";
              expires_at: Date;
            }>(
              `INSERT INTO workspace_invites (
                 workspace_id,
                 token_hash,
                 email,
                 role,
                 created_by,
                 expires_at,
                 max_uses,
                 use_count,
                 created_at
               ) VALUES ($1, $2, $3, $4, $5, $6, 1, 0, now())
               RETURNING id, email, role, expires_at`,
              [
                workspaceId,
                tokenHash,
                emailBody.email,
                emailBody.role,
                principal.userId,
                expiresAt,
              ],
            );

            const row = invRes.rows[0]!;
            await recordTenantAuditLog(client, {
              workspaceId,
              actorId: principal.userId,
              actorType: "user",
              action: "workspace.invite_created",
              metadata: {
                inviteId: row.id,
                role: row.role,
                expiresAt: row.expires_at,
              },
              ipAddress: request.ip,
              userAgent: request.headers["user-agent"],
            });

            return {
              ok: true as const,
              invite: row,
              workspaceName: ctxRow.workspace_name,
              inviterName: ctxRow.inviter_name,
            };
          },
        );

        if ("error" in txResult) {
          if (txResult.error === "INVITE_EMAIL_NOT_ALLOWLISTED") {
            return reply.status(403).send({
              error: {
                code: "INVITE_EMAIL_NOT_ALLOWLISTED",
                message: "Email is not on the workspace invite allowlist",
                requestId: request.id,
              },
            });
          }
          if (txResult.error === "ALREADY_MEMBER") {
            return reply.status(400).send({
              error: {
                code: "ALREADY_MEMBER",
                message: "User is already a member of this workspace",
                requestId: request.id,
              },
            });
          }
          return reply.status(404).send({
            error: { code: "NOT_FOUND", message: "Workspace not found", requestId: request.id },
          });
        }

        const inviteUrl = `${config.WEB_ORIGIN}/invite/${rawToken}`;
        try {
          await deps.emailDispatcher?.enqueue({
            type: "workspace_invite",
            email: txResult.invite.email,
            workspaceName: txResult.workspaceName,
            inviterName: txResult.inviterName,
            role: txResult.invite.role,
            token: rawToken,
            inviteUrl,
          });
        } catch (err) {
          request.log.error(
            { err, workspaceId, inviteId: txResult.invite.id },
            "Failed to enqueue workspace invite email job",
          );
        }

        return reply.status(201).send({
          ok: true,
          invite: {
            id: txResult.invite.id,
            email: txResult.invite.email,
            role: txResult.invite.role,
            expiresAt: txResult.invite.expires_at,
          },
        });
      }

      // Branch 2: Shareable link invitation (DC-2a)
      const body = createInviteSchema.parse(rawBody ?? {});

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
            `SELECT id, email, role, created_by, expires_at, max_uses, use_count, accepted_at, revoked_at, created_at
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
            email: string | null;
            role: string;
            created_by: string;
            expires_at: Date;
            max_uses: number | null;
            use_count: number;
            accepted_at: Date | null;
            revoked_at: Date | null;
            created_at: Date;
          }) => ({
            id: r.id,
            email: r.email,
            role: r.role,
            createdBy: r.created_by,
            expiresAt: r.expires_at,
            maxUses: r.max_uses,
            useCount: r.use_count,
            acceptedAt: r.accepted_at,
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

          const redeemUserRes = await client.query<{ email: string }>(
            `SELECT email FROM users WHERE id = $1 AND deleted_at IS NULL`,
            [principal.userId],
          );
          const redeemEmail = redeemUserRes.rows[0]?.email;
          if (
            !redeemEmail ||
            !(await isEmailAllowedByWorkspaceAllowlist(client, lookup.workspace_id, redeemEmail))
          ) {
            return { error: "INVITE_EMAIL_NOT_ALLOWLISTED" as const };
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

      if ("error" in result && result.error === "INVITE_EMAIL_NOT_ALLOWLISTED") {
        return reply.status(403).send({
          error: {
            code: "INVITE_EMAIL_NOT_ALLOWLISTED",
            message: "Email is not on the workspace invite allowlist",
            requestId: request.id,
          },
        });
      }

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

  // GET /invites/:token (public invite preview for /invite/:token flow)
  fastify.get(
    "/invites/:token",
    openApiDoc({
      tags: ["Workspaces"],
      summary: "Inspect a pending workspace invitation by token (public)",
      params: inviteTokenParamSchema,
      response: { 200: inspectInviteResponseSchema },
    }),
    async (request, reply) => {
      const { token } = inviteTokenParamSchema.parse(request.params);
      const tokenHash = crypto.createHash("sha256").update(token.trim()).digest("hex");

      const lookup = await withInviteLookup(pool, tokenHash, async (_tx, client) => {
        const res = await client.query<{
          id: string;
          workspace_id: string;
          email: string | null;
          role: string;
          created_by: string;
          expires_at: Date;
          max_uses: number | null;
          use_count: number;
          accepted_at: Date | null;
          revoked_at: Date | null;
        }>(
          `SELECT id, workspace_id, email, role, created_by, expires_at, max_uses, use_count, accepted_at, revoked_at
           FROM workspace_invites
           WHERE token_hash = $1`,
          [tokenHash],
        );
        return res.rows[0];
      });

      const nowDate = new Date();
      if (
        !lookup ||
        lookup.revoked_at !== null ||
        lookup.accepted_at !== null ||
        lookup.expires_at <= nowDate ||
        (lookup.max_uses !== null && lookup.use_count >= lookup.max_uses)
      ) {
        return reply.status(404).send({
          error: {
            code: "NOT_FOUND",
            message: "Invite not found, expired, or already accepted",
            requestId: request.id,
          },
        });
      }

      const meta = await withTenantContext(
        pool,
        { workspaceId: lookup.workspace_id, userId: lookup.created_by },
        async (_tx, client) => {
          const res = await client.query<{
            id: string;
            name: string;
            slug: string;
            inviter_name: string;
          }>(
            `SELECT w.id, w.name, w.slug, u.display_name AS inviter_name
             FROM workspaces w
             JOIN users u ON u.id = $2
             WHERE w.id = $1`,
            [lookup.workspace_id, lookup.created_by],
          );
          return res.rows[0];
        },
      );

      if (!meta) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Invite not found", requestId: request.id },
        });
      }

      return reply.status(200).send({
        workspace: {
          id: meta.id,
          name: meta.name,
          slug: meta.slug,
        },
        inviter: {
          displayName: meta.inviter_name,
        },
        role: lookup.role,
        email: lookup.email,
      });
    },
  );

  // POST /invites/:token/accept
  fastify.post(
    "/invites/:token/accept",
    {
      ...openApiDoc({
        tags: ["Workspaces"],
        summary: "Accept a workspace email invitation and join default channels",
        bearerAuth: true,
        params: inviteTokenParamSchema,
        response: { 200: acceptInviteResponseSchema },
      }),
      preHandler: [requireAuth, redeemRateLimiter],
    },
    async (request, reply) => {
      const principal = request.principal!;
      const { token } = inviteTokenParamSchema.parse(request.params);
      const tokenHash = crypto.createHash("sha256").update(token.trim()).digest("hex");

      const lookup = await withInviteLookup(pool, tokenHash, async (_tx, client) => {
        const res = await client.query<{ id: string; workspace_id: string }>(
          `SELECT id, workspace_id
           FROM workspace_invites
           WHERE token_hash = $1`,
          [tokenHash],
        );
        return res.rows[0];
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

      const txResult = await withTenantContext(
        pool,
        { workspaceId: lookup.workspace_id, userId: principal.userId },
        async (_tx, client) => {
          const invRes = await client.query<{
            id: string;
            workspace_id: string;
            email: string | null;
            role: "admin" | "member";
            expires_at: Date;
            max_uses: number | null;
            use_count: number;
            accepted_at: Date | null;
            revoked_at: Date | null;
          }>(
            `SELECT id, workspace_id, email, role, expires_at, max_uses, use_count, accepted_at, revoked_at
             FROM workspace_invites
             WHERE id = $1
             FOR UPDATE`,
            [lookup.id],
          );
          const invite = invRes.rows[0];
          if (!invite) {
            return { error: "NOT_FOUND" as const };
          }
          if (invite.accepted_at !== null) {
            return { error: "ALREADY_ACCEPTED" as const };
          }
          const nowDate = new Date();
          if (
            invite.revoked_at !== null ||
            invite.expires_at <= nowDate ||
            (invite.max_uses !== null && invite.use_count >= invite.max_uses)
          ) {
            return { error: "NOT_FOUND" as const };
          }

          const userRes = await client.query<{
            email: string;
            display_name: string;
            avatar_url: string | null;
          }>(
            `SELECT email, display_name, avatar_url
             FROM users
             WHERE id = $1 AND deleted_at IS NULL`,
            [principal.userId],
          );
          const userRow = userRes.rows[0];
          if (!userRow) {
            return { error: "UNAUTHORIZED" as const };
          }

          if (
            invite.email &&
            userRow.email.trim().toLowerCase() !== invite.email.trim().toLowerCase()
          ) {
            return { error: "EMAIL_MISMATCH" as const };
          }

          const existingMember = await client.query(
            `SELECT role FROM workspace_members WHERE workspace_id = $1 AND user_id = $2`,
            [invite.workspace_id, principal.userId],
          );
          if (existingMember.rows.length > 0) {
            return { error: "ALREADY_MEMBER" as const };
          }

          const allowlisted = await isEmailAllowedByWorkspaceAllowlist(
            client,
            invite.workspace_id,
            userRow.email,
          );
          if (!allowlisted) {
            return { error: "INVITE_EMAIL_NOT_ALLOWLISTED" as const };
          }

          const assignedRole = invite.role === "admin" ? "admin" : "member";
          await client.query(
            `INSERT INTO workspace_members (workspace_id, user_id, role, joined_at)
             VALUES ($1, $2, $3, now())
             ON CONFLICT (workspace_id, user_id) DO NOTHING`,
            [invite.workspace_id, principal.userId, assignedRole],
          );

          // Auto-join default public channels (#general, #random)
          const defaultChannelsRes = await client.query<{ id: string }>(
            `SELECT id
             FROM channels
             WHERE workspace_id = $1
               AND type = 'public'
               AND archived_at IS NULL
               AND name IN ('general', 'random')`,
            [invite.workspace_id],
          );

          const joinedEvents: Array<{ channelId: string; message: unknown }> = [];
          for (const ch of defaultChannelsRes.rows) {
            const memInsert = await client.query(
              `INSERT INTO channel_members (channel_id, workspace_id, user_id, last_read_message_id)
               SELECT c.id, $2, $3, c.last_message_id
               FROM channels c
               WHERE c.id = $1
               ON CONFLICT (channel_id, user_id) DO NOTHING
               RETURNING user_id`,
              [ch.id, invite.workspace_id, principal.userId],
            );
            if (memInsert.rows.length > 0) {
              const msg = await channelEvents.onMemberJoined(client, {
                workspaceId: invite.workspace_id,
                channelId: ch.id,
                userId: principal.userId,
              });
              joinedEvents.push({ channelId: ch.id, message: msg });
              await recordTenantAuditLog(client, {
                workspaceId: invite.workspace_id,
                actorId: principal.userId,
                actorType: "user",
                action: "channel.joined",
                metadata: { channelId: ch.id },
                ipAddress: request.ip,
                userAgent: request.headers["user-agent"],
              });
            }
          }

          await client.query(
            `UPDATE workspace_invites
             SET accepted_at = now(), use_count = use_count + 1
             WHERE id = $1`,
            [invite.id],
          );

          const wsRes = await client.query<{ slug: string }>(
            `SELECT slug FROM workspaces WHERE id = $1`,
            [invite.workspace_id],
          );
          const workspaceSlug = wsRes.rows[0]?.slug ?? invite.workspace_id;

          await recordTenantAuditLog(client, {
            workspaceId: invite.workspace_id,
            actorId: principal.userId,
            actorType: "user",
            action: "workspace.invite_accepted",
            metadata: { inviteId: invite.id, role: assignedRole },
            ipAddress: request.ip,
            userAgent: request.headers["user-agent"],
          });

          return {
            ok: true as const,
            workspaceId: invite.workspace_id,
            workspaceSlug,
            role: assignedRole,
            user: {
              id: principal.userId,
              displayName: userRow.display_name,
              avatarUrl: userRow.avatar_url,
            },
            joinedEvents,
          };
        },
      );

      if ("error" in txResult) {
        if (txResult.error === "ALREADY_ACCEPTED") {
          return reply.status(400).send({
            error: {
              code: "INVITE_ALREADY_ACCEPTED",
              message: "This invitation has already been accepted",
              requestId: request.id,
            },
          });
        }
        if (txResult.error === "ALREADY_MEMBER") {
          return reply.status(400).send({
            error: {
              code: "ALREADY_MEMBER",
              message: "You are already a member of this workspace",
              requestId: request.id,
            },
          });
        }
        if (txResult.error === "INVITE_EMAIL_NOT_ALLOWLISTED") {
          return reply.status(403).send({
            error: {
              code: "INVITE_EMAIL_NOT_ALLOWLISTED",
              message: "Email is not on the workspace invite allowlist",
              requestId: request.id,
            },
          });
        }
        if (txResult.error === "EMAIL_MISMATCH") {
          return reply.status(403).send({
            error: {
              code: "EMAIL_MISMATCH",
              message: "This invitation was sent to a different email address",
              requestId: request.id,
            },
          });
        }
        if (txResult.error === "UNAUTHORIZED") {
          return reply.status(401).send({
            error: { code: "UNAUTHORIZED", message: "Unauthorized", requestId: request.id },
          });
        }
        return reply.status(404).send({
          error: {
            code: "NOT_FOUND",
            message: "Invite not found, expired, or invalid",
            requestId: request.id,
          },
        });
      }

      for (const joined of txResult.joinedEvents) {
        await publishControlEvent(
          valkey,
          CTRL_MEMBERSHIP_CHANNEL,
          {
            type: "channel.member_added",
            workspaceId: txResult.workspaceId,
            channelId: joined.channelId,
            userId: principal.userId,
          },
          request.log,
        );
        if (joined.message) {
          await publishWorkspaceEvent(
            valkey,
            {
              type: "message.created",
              workspaceId: txResult.workspaceId,
              channelId: joined.channelId,
              data: joined.message,
            },
            request.log,
          );
        }
      }

      await publishWorkspaceEvent(
        valkey,
        {
          type: "workspace.member_added",
          workspaceId: txResult.workspaceId,
          data: {
            workspaceId: txResult.workspaceId,
            userId: txResult.user.id,
            displayName: txResult.user.displayName,
            avatarUrl: txResult.user.avatarUrl,
            role: txResult.role,
          },
        },
        request.log,
      );

      return reply.status(200).send({
        ok: true,
        workspaceId: txResult.workspaceId,
        workspaceSlug: txResult.workspaceSlug,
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
      await valkey.publish?.(
        "ctrl:membership",
        JSON.stringify({
          type: "member.evicted",
          workspaceId,
          userId: targetUserId,
          reason: "kicked",
        }),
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

  // POST /workspaces/:workspaceId/export
  fastify.post(
    "/workspaces/:workspaceId/export",
    {
      ...openApiDoc({
        tags: ["Workspaces"],
        summary: "Request a workspace data export archive (owner/admin)",
        params: workspaceIdParamSchema,
        response: { 200: genericOkSchema },
      }),
      preHandler: [requireAuth, blockLoginDemoUser, requireWorkspaceMember, requireRole("admin")],
    },
    async (request, reply) => {
      const workspaceId = request.membership!.workspaceId;
      const userId = request.principal!.userId;

      const created = await withTenantContext(
        pool,
        { workspaceId, userId },
        async (_tx, client) => {
          const recentRes = await client.query<{ id: string }>(
            `SELECT id
           FROM workspace_exports
           WHERE workspace_id = $1
             AND status != 'failed'
             AND created_at > now() - interval '24 hours'
           LIMIT 1`,
            [workspaceId],
          );
          if (recentRes.rows.length > 0) {
            return null;
          }

          const insertRes = await client.query<{
            id: string;
            workspace_id: string;
            requester_id: string;
            status: string;
            storage_key: string | null;
            file_size_bytes: string | number | null;
            error_message: string | null;
            expires_at: Date | string;
            created_at: Date | string;
          }>(
            `INSERT INTO workspace_exports (workspace_id, requester_id, status, expires_at)
           VALUES ($1, $2, 'pending', now() + interval '7 days')
           RETURNING id, workspace_id, requester_id, status, storage_key, file_size_bytes, error_message, expires_at, created_at`,
            [workspaceId, userId],
          );

          const row = insertRes.rows[0]!;
          await recordTenantAuditLog(client, {
            workspaceId,
            actorId: userId,
            action: "workspace.export_requested",
            metadata: { exportId: row.id },
            ipAddress: request.ip,
          });
          return row;
        },
      );

      if (!created) {
        return reply.status(429).send({
          error: {
            code: "RATE_LIMITED",
            message: "A workspace export was already requested within the last 24 hours",
            requestId: request.id,
          },
        });
      }

      if (deps.workspaceExportDispatcher) {
        try {
          await deps.workspaceExportDispatcher.enqueue({
            exportId: created.id,
            workspaceId,
            requesterId: userId,
          });
        } catch (err) {
          request.log.error(
            { err, workspaceId, exportId: created.id },
            "Failed to enqueue workspace export job",
          );
          await withTenantContext(pool, { workspaceId, userId }, async (_tx, client) => {
            await client.query(
              `UPDATE workspace_exports SET status = 'failed' WHERE id = $1`,
              [created.id],
            );
          }).catch(() => undefined);
          return reply.status(503).send({
            error: {
              code: "SERVICE_UNAVAILABLE",
              message: "Workspace export queue is temporarily unavailable. Please retry.",
              requestId: request.id,
            },
          });
        }
      }

      return reply.status(200).send({
        export: {
          id: created.id,
          workspaceId: created.workspace_id,
          requesterId: created.requester_id,
          status: created.status,
          storageKey: created.storage_key,
          fileSizeBytes:
            created.file_size_bytes !== null && created.file_size_bytes !== undefined
              ? Number(created.file_size_bytes)
              : null,
          errorMessage: created.error_message,
          downloadUrl: null,
          expiresAt:
            created.expires_at instanceof Date
              ? created.expires_at.toISOString()
              : new Date(created.expires_at).toISOString(),
          createdAt:
            created.created_at instanceof Date
              ? created.created_at.toISOString()
              : new Date(created.created_at).toISOString(),
        },
      });
    },
  );

  // GET /workspaces/:workspaceId/export/status
  fastify.get(
    "/workspaces/:workspaceId/export/status",
    {
      ...openApiDoc({
        tags: ["Workspaces"],
        summary: "Get latest workspace data export status (owner/admin)",
        params: workspaceIdParamSchema,
        response: { 200: genericOkSchema },
      }),
      preHandler: [requireAuth, requireWorkspaceMember, requireRole("admin")],
    },
    async (request, reply) => {
      const workspaceId = request.membership!.workspaceId;
      const userId = request.principal!.userId;

      const latest = await withTenantContext(pool, { workspaceId, userId }, async (_tx, client) => {
        const res = await client.query<{
          id: string;
          workspace_id: string;
          requester_id: string;
          status: string;
          storage_key: string | null;
          file_size_bytes: string | number | null;
          error_message: string | null;
          expires_at: Date | string;
          created_at: Date | string;
        }>(
          `SELECT id, workspace_id, requester_id, status, storage_key, file_size_bytes, error_message, expires_at, created_at
           FROM workspace_exports
           WHERE workspace_id = $1
           ORDER BY created_at DESC, id DESC
           LIMIT 1`,
          [workspaceId],
        );
        return res.rows[0] ?? null;
      });

      return reply.status(200).send({
        export: latest
          ? {
              id: latest.id,
              workspaceId: latest.workspace_id,
              requesterId: latest.requester_id,
              status: latest.status,
              storageKey: latest.storage_key,
              fileSizeBytes:
                latest.file_size_bytes !== null && latest.file_size_bytes !== undefined
                  ? Number(latest.file_size_bytes)
                  : null,
              errorMessage: latest.error_message,
              downloadUrl:
                latest.status === "completed" && latest.storage_key
                  ? `/api/v1/storage/files/${encodeURIComponent(latest.storage_key)}`
                  : null,
              expiresAt:
                latest.expires_at instanceof Date
                  ? latest.expires_at.toISOString()
                  : new Date(latest.expires_at).toISOString(),
              createdAt:
                latest.created_at instanceof Date
                  ? latest.created_at.toISOString()
                  : new Date(latest.created_at).toISOString(),
            }
          : null,
      });
    },
  );
};
