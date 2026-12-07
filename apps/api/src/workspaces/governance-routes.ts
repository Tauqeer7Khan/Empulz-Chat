import type { FastifyPluginAsync } from "fastify";
import type { Pool } from "pg";
import { z } from "@empulz/shared";
import type { AppDependencies } from "../app.js";
import { createRequireAuth } from "../auth/middleware.js";
import { createRequireWorkspaceMember, requireRole } from "../authz/index.js";
import { openApiDoc, workspaceIdParamSchema } from "../openapi.js";
import { withTenantContext } from "../security/rls-context.js";
import { recordTenantAuditLog } from "./audit.js";

const domainRuleBodySchema = z.object({
  domain: z
    .string()
    .trim()
    .min(3)
    .max(255)
    .transform((v) => v.toLowerCase().replace(/^@+/, "")),
  autoJoinEnabled: z.boolean().optional().default(true),
  defaultRoleId: z.string().uuid().nullable().optional().default(null),
});

const allowlistBodySchema = z.object({
  domainOrEmail: z
    .string()
    .trim()
    .min(3)
    .max(255)
    .transform((v) => v.toLowerCase()),
});

const idParamSchema = workspaceIdParamSchema.extend({
  id: z.string().uuid(),
});

const memberGuestExpiryParamSchema = workspaceIdParamSchema.extend({
  memberId: z.string().uuid(),
});

const guestExpiryBodySchema = z.object({
  guestExpiresAt: z.string().datetime({ offset: true }).nullable(),
});

const completeOnboardingStepBodySchema = z.object({
  stepKey: z.string().trim().min(1).max(100),
});

const DEFAULT_ONBOARDING_STEPS = [
  {
    stepKey: "set_profile",
    title: "Complete your profile",
    description: "Set your display name and timezone so teammates recognize you.",
    targetUrl: "/profile",
    sortOrder: 1,
    isRequired: true,
  },
  {
    stepKey: "join_channel",
    title: "Explore channels",
    description: "Browse and join team channels relevant to your projects.",
    targetUrl: null,
    sortOrder: 2,
    isRequired: false,
  },
  {
    stepKey: "send_first_message",
    title: "Say hello to your team",
    description: "Post your first message in a workspace channel.",
    targetUrl: null,
    sortOrder: 3,
    isRequired: true,
  },
  {
    stepKey: "connect_calendar",
    title: "Connect Google Calendar",
    description: "Sync upcoming meetings and OOO status automatically.",
    targetUrl: "/profile",
    sortOrder: 4,
    isRequired: false,
  },
] as const;

export const governanceRoutes: FastifyPluginAsync<{ deps: AppDependencies }> = async (
  fastify,
  opts,
) => {
  const { deps } = opts;
  const { db, config } = deps;
  const pool = db as unknown as Pool;

  const requireAuth = createRequireAuth(db, config.JWT_ACCESS_SECRET);
  const requireWorkspaceMember = createRequireWorkspaceMember(pool);

  // GET /workspaces/:workspaceId/governance/domain-rules
  fastify.get(
    "/workspaces/:workspaceId/governance/domain-rules",
    {
      ...openApiDoc({
        tags: ["Workspaces"],
        summary: "List workspace email domain auto-join rules",
        bearerAuth: true,
        params: workspaceIdParamSchema,
      }),
      preHandler: [requireAuth, requireWorkspaceMember, requireRole("admin")],
    },
    async (request, reply) => {
      const { workspaceId } = request.membership!;
      const principal = request.principal!;

      const rules = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const res = await client.query<{
            id: string;
            workspace_id: string;
            domain: string;
            auto_join_enabled: boolean;
            default_role_id: string | null;
            created_at: Date;
            updated_at: Date;
          }>(
            `SELECT id, workspace_id, domain, auto_join_enabled, default_role_id, created_at, updated_at
             FROM email_domain_rules
             WHERE workspace_id = $1
             ORDER BY domain ASC`,
            [workspaceId],
          );
          return res.rows.map((r) => ({
            id: r.id,
            workspaceId: r.workspace_id,
            domain: r.domain,
            autoJoinEnabled: r.auto_join_enabled,
            defaultRoleId: r.default_role_id,
            createdAt: r.created_at,
            updatedAt: r.updated_at,
          }));
        },
      );

      return reply.status(200).send({ items: rules });
    },
  );

  // POST /workspaces/:workspaceId/governance/domain-rules
  fastify.post(
    "/workspaces/:workspaceId/governance/domain-rules",
    {
      ...openApiDoc({
        tags: ["Workspaces"],
        summary: "Create or update an email domain auto-join rule",
        bearerAuth: true,
        params: workspaceIdParamSchema,
        body: domainRuleBodySchema,
      }),
      preHandler: [requireAuth, requireWorkspaceMember, requireRole("admin")],
    },
    async (request, reply) => {
      const { workspaceId } = request.membership!;
      const principal = request.principal!;
      const body = domainRuleBodySchema.parse(request.body);

      if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(body.domain)) {
        return reply.status(400).send({
          error: {
            code: "INVALID_DOMAIN",
            message: "Domain must be a valid hostname (e.g. empulz.com)",
            requestId: request.id,
          },
        });
      }

      const rule = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const res = await client.query<{
            id: string;
            workspace_id: string;
            domain: string;
            auto_join_enabled: boolean;
            default_role_id: string | null;
            created_at: Date;
            updated_at: Date;
          }>(
            `INSERT INTO email_domain_rules (
               workspace_id, domain, auto_join_enabled, default_role_id, created_at, updated_at
             ) VALUES ($1, $2, $3, $4, now(), now())
             ON CONFLICT (workspace_id, domain)
             DO UPDATE SET
               auto_join_enabled = EXCLUDED.auto_join_enabled,
               default_role_id = EXCLUDED.default_role_id,
               updated_at = now()
             RETURNING id, workspace_id, domain, auto_join_enabled, default_role_id, created_at, updated_at`,
            [workspaceId, body.domain, body.autoJoinEnabled, body.defaultRoleId],
          );
          const row = res.rows[0]!;
          await recordTenantAuditLog(client, {
            workspaceId,
            actorId: principal.userId,
            actorType: "user",
            action: "governance.domain_rule_upserted",
            metadata: {
              ruleId: row.id,
              domain: row.domain,
              autoJoinEnabled: row.auto_join_enabled,
              defaultRoleId: row.default_role_id,
            },
            ipAddress: request.ip,
            userAgent: request.headers["user-agent"],
          });
          return {
            id: row.id,
            workspaceId: row.workspace_id,
            domain: row.domain,
            autoJoinEnabled: row.auto_join_enabled,
            defaultRoleId: row.default_role_id,
            createdAt: row.created_at,
            updatedAt: row.updated_at,
          };
        },
      );

      return reply.status(200).send({ rule });
    },
  );

  // DELETE /workspaces/:workspaceId/governance/domain-rules/:id
  fastify.delete(
    "/workspaces/:workspaceId/governance/domain-rules/:id",
    {
      ...openApiDoc({
        tags: ["Workspaces"],
        summary: "Delete an email domain auto-join rule",
        bearerAuth: true,
        params: idParamSchema,
      }),
      preHandler: [requireAuth, requireWorkspaceMember, requireRole("admin")],
    },
    async (request, reply) => {
      const { workspaceId } = request.membership!;
      const principal = request.principal!;
      const { id } = idParamSchema.parse(request.params);

      const deleted = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const res = await client.query<{ id: string; domain: string }>(
            `DELETE FROM email_domain_rules
             WHERE id = $1 AND workspace_id = $2
             RETURNING id, domain`,
            [id, workspaceId],
          );
          const row = res.rows[0];
          if (!row) return false;
          await recordTenantAuditLog(client, {
            workspaceId,
            actorId: principal.userId,
            actorType: "user",
            action: "governance.domain_rule_deleted",
            metadata: { ruleId: row.id, domain: row.domain },
            ipAddress: request.ip,
            userAgent: request.headers["user-agent"],
          });
          return true;
        },
      );

      if (!deleted) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Domain rule not found", requestId: request.id },
        });
      }

      return reply.status(200).send({ ok: true });
    },
  );

  // GET /workspaces/:workspaceId/governance/allowlist
  fastify.get(
    "/workspaces/:workspaceId/governance/allowlist",
    {
      ...openApiDoc({
        tags: ["Workspaces"],
        summary: "List workspace invite allowlist entries",
        bearerAuth: true,
        params: workspaceIdParamSchema,
      }),
      preHandler: [requireAuth, requireWorkspaceMember, requireRole("admin")],
    },
    async (request, reply) => {
      const { workspaceId } = request.membership!;
      const principal = request.principal!;

      const items = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const res = await client.query<{
            id: string;
            workspace_id: string;
            domain_or_email: string;
            created_by: string;
            created_at: Date;
          }>(
            `SELECT id, workspace_id, domain_or_email, created_by, created_at
             FROM invite_allowlist
             WHERE workspace_id = $1
             ORDER BY created_at DESC`,
            [workspaceId],
          );
          return res.rows.map((r) => ({
            id: r.id,
            workspaceId: r.workspace_id,
            domainOrEmail: r.domain_or_email,
            createdBy: r.created_by,
            createdAt: r.created_at,
          }));
        },
      );

      return reply.status(200).send({ items });
    },
  );

  // POST /workspaces/:workspaceId/governance/allowlist
  fastify.post(
    "/workspaces/:workspaceId/governance/allowlist",
    {
      ...openApiDoc({
        tags: ["Workspaces"],
        summary: "Add an email or domain pattern to workspace invite allowlist",
        bearerAuth: true,
        params: workspaceIdParamSchema,
        body: allowlistBodySchema,
      }),
      preHandler: [requireAuth, requireWorkspaceMember, requireRole("admin")],
    },
    async (request, reply) => {
      const { workspaceId } = request.membership!;
      const principal = request.principal!;
      const body = allowlistBodySchema.parse(request.body);

      const entry = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const res = await client.query<{
            id: string;
            workspace_id: string;
            domain_or_email: string;
            created_by: string;
            created_at: Date;
          }>(
            `INSERT INTO invite_allowlist (workspace_id, domain_or_email, created_by, created_at)
             VALUES ($1, $2, $3, now())
             ON CONFLICT (workspace_id, domain_or_email)
             DO UPDATE SET domain_or_email = EXCLUDED.domain_or_email
             RETURNING id, workspace_id, domain_or_email, created_by, created_at`,
            [workspaceId, body.domainOrEmail, principal.userId],
          );
          const row = res.rows[0]!;
          await recordTenantAuditLog(client, {
            workspaceId,
            actorId: principal.userId,
            actorType: "user",
            action: "governance.allowlist_added",
            metadata: { entryId: row.id, domainOrEmail: row.domain_or_email },
            ipAddress: request.ip,
            userAgent: request.headers["user-agent"],
          });
          return {
            id: row.id,
            workspaceId: row.workspace_id,
            domainOrEmail: row.domain_or_email,
            createdBy: row.created_by,
            createdAt: row.created_at,
          };
        },
      );

      return reply.status(201).send({ entry });
    },
  );

  // DELETE /workspaces/:workspaceId/governance/allowlist/:id
  fastify.delete(
    "/workspaces/:workspaceId/governance/allowlist/:id",
    {
      ...openApiDoc({
        tags: ["Workspaces"],
        summary: "Remove an entry from workspace invite allowlist",
        bearerAuth: true,
        params: idParamSchema,
      }),
      preHandler: [requireAuth, requireWorkspaceMember, requireRole("admin")],
    },
    async (request, reply) => {
      const { workspaceId } = request.membership!;
      const principal = request.principal!;
      const { id } = idParamSchema.parse(request.params);

      const deleted = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const res = await client.query<{ id: string; domain_or_email: string }>(
            `DELETE FROM invite_allowlist
             WHERE id = $1 AND workspace_id = $2
             RETURNING id, domain_or_email`,
            [id, workspaceId],
          );
          const row = res.rows[0];
          if (!row) return false;
          await recordTenantAuditLog(client, {
            workspaceId,
            actorId: principal.userId,
            actorType: "user",
            action: "governance.allowlist_deleted",
            metadata: { entryId: row.id, domainOrEmail: row.domain_or_email },
            ipAddress: request.ip,
            userAgent: request.headers["user-agent"],
          });
          return true;
        },
      );

      if (!deleted) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Allowlist entry not found", requestId: request.id },
        });
      }

      return reply.status(200).send({ ok: true });
    },
  );

  // PATCH /workspaces/:workspaceId/members/:memberId/guest-expiry
  fastify.patch(
    "/workspaces/:workspaceId/members/:memberId/guest-expiry",
    {
      ...openApiDoc({
        tags: ["Workspaces"],
        summary: "Set or clear guest expiration timestamp for a workspace member",
        bearerAuth: true,
        params: memberGuestExpiryParamSchema,
        body: guestExpiryBodySchema,
      }),
      preHandler: [requireAuth, requireWorkspaceMember, requireRole("admin")],
    },
    async (request, reply) => {
      const { workspaceId } = request.membership!;
      const principal = request.principal!;
      const { memberId } = memberGuestExpiryParamSchema.parse(request.params);
      const body = guestExpiryBodySchema.parse(request.body);

      const updated = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const expiresAt = body.guestExpiresAt ? new Date(body.guestExpiresAt) : null;
          const res = await client.query<{
            user_id: string;
            is_guest: boolean;
            guest_expires_at: Date | null;
          }>(
            `UPDATE workspace_members
             SET guest_expires_at = $3::timestamptz,
                 is_guest = CASE WHEN $3::timestamptz IS NOT NULL THEN true ELSE is_guest END
             WHERE workspace_id = $1 AND user_id = $2
             RETURNING user_id, is_guest, guest_expires_at`,
            [workspaceId, memberId, expiresAt],
          );
          const row = res.rows[0];
          if (!row) return null;

          await recordTenantAuditLog(client, {
            workspaceId,
            actorId: principal.userId,
            actorType: "user",
            action: "member.guest_expiry_updated",
            metadata: {
              targetUserId: memberId,
              guestExpiresAt: row.guest_expires_at?.toISOString() ?? null,
            },
            ipAddress: request.ip,
            userAgent: request.headers["user-agent"],
          });

          return {
            userId: row.user_id,
            isGuest: row.is_guest,
            guestExpiresAt: row.guest_expires_at,
          };
        },
      );

      if (!updated) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Member not found", requestId: request.id },
        });
      }

      return reply.status(200).send({ member: updated });
    },
  );

  // GET /workspaces/:workspaceId/onboarding
  fastify.get(
    "/workspaces/:workspaceId/onboarding",
    {
      ...openApiDoc({
        tags: ["Workspaces"],
        summary: "Get workspace onboarding steps and user completion status",
        bearerAuth: true,
        params: workspaceIdParamSchema,
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId } = request.membership!;
      const principal = request.principal!;

      const data = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const existingSteps = await client.query<{
            id: string;
            step_key: string;
            title: string;
            description: string;
            target_url: string | null;
            sort_order: number;
            is_required: boolean;
          }>(
            `SELECT id, step_key, title, description, target_url, sort_order, is_required
             FROM workspace_onboarding_steps
             WHERE workspace_id = $1
             ORDER BY sort_order ASC, created_at ASC`,
            [workspaceId],
          );

          let stepsRows = existingSteps.rows;
          if (stepsRows.length === 0) {
            for (const def of DEFAULT_ONBOARDING_STEPS) {
              await client.query(
                `INSERT INTO workspace_onboarding_steps (
                   workspace_id, step_key, title, description, target_url, sort_order, is_required
                 ) VALUES ($1, $2, $3, $4, $5, $6, $7)
                 ON CONFLICT (workspace_id, step_key) DO NOTHING`,
                [
                  workspaceId,
                  def.stepKey,
                  def.title,
                  def.description,
                  def.targetUrl,
                  def.sortOrder,
                  def.isRequired,
                ],
              );
            }
            const seededRes = await client.query<{
              id: string;
              step_key: string;
              title: string;
              description: string;
              target_url: string | null;
              sort_order: number;
              is_required: boolean;
            }>(
              `SELECT id, step_key, title, description, target_url, sort_order, is_required
               FROM workspace_onboarding_steps
               WHERE workspace_id = $1
               ORDER BY sort_order ASC, created_at ASC`,
              [workspaceId],
            );
            stepsRows = seededRes.rows;
          }

          const progressRes = await client.query<{ step_key: string; completed_at: Date }>(
            `SELECT step_key, completed_at
             FROM user_onboarding_progress
             WHERE workspace_id = $1 AND user_id = $2`,
            [workspaceId, principal.userId],
          );
          const completedMap = new Map(
            progressRes.rows.map((p) => [p.step_key, p.completed_at] as const),
          );

          const steps = stepsRows.map((s) => ({
            id: s.id,
            stepKey: s.step_key,
            title: s.title,
            description: s.description,
            targetUrl: s.target_url,
            sortOrder: s.sort_order,
            isRequired: s.is_required,
            completed: completedMap.has(s.step_key),
            completedAt: completedMap.get(s.step_key) ?? null,
          }));

          const completedCount = steps.filter((s) => s.completed).length;

          return {
            steps,
            completedCount,
            totalCount: steps.length,
            isComplete: steps.length > 0 && completedCount === steps.length,
          };
        },
      );

      return reply.status(200).send(data);
    },
  );

  // POST /workspaces/:workspaceId/onboarding/complete-step
  fastify.post(
    "/workspaces/:workspaceId/onboarding/complete-step",
    {
      ...openApiDoc({
        tags: ["Workspaces"],
        summary: "Mark an onboarding step as completed for the current user",
        bearerAuth: true,
        params: workspaceIdParamSchema,
        body: completeOnboardingStepBodySchema,
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId } = request.membership!;
      const principal = request.principal!;
      const { stepKey } = completeOnboardingStepBodySchema.parse(request.body);

      const completed = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const res = await client.query<{ step_key: string; completed_at: Date }>(
            `INSERT INTO user_onboarding_progress (workspace_id, user_id, step_key, completed_at)
             VALUES ($1, $2, $3, now())
             ON CONFLICT (workspace_id, user_id, step_key)
             DO UPDATE SET completed_at = user_onboarding_progress.completed_at
             RETURNING step_key, completed_at`,
            [workspaceId, principal.userId, stepKey],
          );
          return res.rows[0]!;
        },
      );

      return reply.status(200).send({
        ok: true,
        stepKey: completed.step_key,
        completedAt: completed.completed_at,
      });
    },
  );
};
