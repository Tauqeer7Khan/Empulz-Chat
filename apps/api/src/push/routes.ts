import type { FastifyPluginAsync } from "fastify";
import {
  pushSubscriptionSchema,
  pushUnsubscribeSchema,
  vapidConfigSchema,
  z,
} from "@empulz/shared";
import type { AppDependencies } from "../app.js";
import { createRequireAuth } from "../auth/middleware.js";
import { openApiDoc } from "../openapi.js";

const vapidKeyResponseSchema = z.object({
  vapidPublicKey: z.string(),
});

const subscribeResponseSchema = z.object({
  ok: z.literal(true),
  id: z.string().uuid(),
});

const unsubscribeResponseSchema = z.object({
  ok: z.literal(true),
  removed: z.boolean(),
});

export interface PushRoutesOptions {
  deps: AppDependencies;
}

export const pushRoutes: FastifyPluginAsync<PushRoutesOptions> = async (fastify, opts) => {
  const { db, config } = opts.deps;
  const requireAuth = createRequireAuth(db, config.JWT_ACCESS_SECRET);

  // GET /push/vapid-public-key — Publicly fetches the server VAPID public key for browser subscription
  fastify.get(
    "/push/vapid-public-key",
    {
      ...openApiDoc({
        tags: ["Push"],
        summary: "Get VAPID public key",
        response: { 200: vapidKeyResponseSchema },
      }),
    },
    async (_request, reply) => {
      const vapid = vapidConfigSchema.parse({
        VAPID_PUBLIC_KEY: config.VAPID_PUBLIC_KEY,
        VAPID_PRIVATE_KEY: config.VAPID_PRIVATE_KEY,
        VAPID_SUBJECT: config.VAPID_SUBJECT,
      });
      return reply.status(200).send({ vapidPublicKey: vapid.VAPID_PUBLIC_KEY });
    },
  );

  // POST /push/subscribe — Requires auth. Upserts Web Push subscription for caller
  fastify.post(
    "/push/subscribe",
    {
      preHandler: [requireAuth],
      ...openApiDoc({
        tags: ["Push"],
        summary: "Subscribe to Web Push notifications",
        bearerAuth: true,
        body: pushSubscriptionSchema,
        response: { 200: subscribeResponseSchema },
      }),
    },
    async (request, reply) => {
      const body = pushSubscriptionSchema.parse(request.body);
      const principal = request.principal!;
      const headerUa =
        typeof request.headers["user-agent"] === "string"
          ? request.headers["user-agent"].slice(0, 512)
          : null;
      const userAgent = body.userAgent ?? headerUa;

      const res = await db.query(
        `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, user_agent)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (endpoint) DO UPDATE SET
           user_id = EXCLUDED.user_id,
           p256dh = EXCLUDED.p256dh,
           auth = EXCLUDED.auth,
           user_agent = COALESCE(EXCLUDED.user_agent, push_subscriptions.user_agent),
           updated_at = now()
         RETURNING id`,
        [principal.userId, body.endpoint, body.keys.p256dh, body.keys.auth, userAgent],
      );

      const id = (res.rows as Array<{ id: string }> | undefined)?.[0]?.id;
      return reply.status(200).send({ ok: true, id });
    },
  );

  // POST /push/unsubscribe — Requires auth. Removes subscription by endpoint for caller
  fastify.post(
    "/push/unsubscribe",
    {
      preHandler: [requireAuth],
      ...openApiDoc({
        tags: ["Push"],
        summary: "Unsubscribe from Web Push notifications",
        bearerAuth: true,
        body: pushUnsubscribeSchema,
        response: { 200: unsubscribeResponseSchema },
      }),
    },
    async (request, reply) => {
      const body = pushUnsubscribeSchema.parse(request.body);
      const principal = request.principal!;

      const res = await db.query(
        `DELETE FROM push_subscriptions
         WHERE endpoint = $1 AND user_id = $2
         RETURNING id`,
        [body.endpoint, principal.userId],
      );

      return reply.status(200).send({ ok: true, removed: (res.rowCount ?? 0) > 0 });
    },
  );
};
