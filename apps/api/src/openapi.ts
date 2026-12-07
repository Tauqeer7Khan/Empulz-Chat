import type { FastifySchema } from "fastify";
import { parsedMentionDtoSchema, specialMentionSchema, z } from "@empulz/shared";

export interface OpenApiRouteDoc {
  body?: z.ZodType;
  querystring?: z.ZodType;
  params?: z.ZodType;
  response?: Record<number, z.ZodType>;
}

declare module "fastify" {
  interface FastifyContextConfig {
    openapi?: OpenApiRouteDoc;
  }
}

export const OPENAPI_TAGS = [
  { name: "System", description: "Health, readiness, and real-time WebSocket gateway" },
  {
    name: "Auth",
    description: "Authentication, session refresh, WebSocket tickets, and user profile",
  },
  {
    name: "Workspaces",
    description: "Workspaces, members, roles, invites, custom status, and presence",
  },
  { name: "Channels", description: "Public/private channels, direct messages, and membership" },
  {
    name: "Messages",
    description: "Messages, keyset history, edits, deletion, reactions, and read state",
  },
  { name: "Search", description: "Full-text message search scoped to joined channels" },
  { name: "Integrations", description: "GitHub and Google Calendar OAuth integrations and feeds" },
  { name: "Attachments", description: "Direct presigned file uploads, completion, and downloads" },
  { name: "Push", description: "Web Push notification subscriptions and VAPID public key" },
] as const;

export type OpenApiTag = (typeof OPENAPI_TAGS)[number]["name"];

export const apiErrorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    requestId: z.string(),
  }),
});

export const healthResponseSchema = z.object({
  status: z.string(),
});

export const readyResponseSchema = z.object({
  status: z.string(),
  database: z.string(),
  valkey: z.string(),
});

export const userSummarySchema = z.object({
  id: z.string().uuid(),
  email: z.string().email(),
  displayName: z.string(),
  avatarUrl: z.string().nullable(),
  emailVerified: z.boolean(),
  createdAt: z.string().optional(),
});

export const okMessageResponseSchema = z.object({
  ok: z.boolean(),
  message: z.string(),
});

export const authSessionResponseSchema = z.object({
  accessToken: z.string(),
  user: userSummarySchema,
});

export const authLoginResponseSchema = z.union([
  authSessionResponseSchema,
  z.object({
    mfaRequired: z.literal(true),
    mfaTicket: z.string(),
  }),
]);

export const mfaStatusResponseSchema = z.object({
  totpEnabled: z.boolean(),
  recoveryCodesRemaining: z.number().int().min(0),
});

export const mfaTotpSetupResponseSchema = z.object({
  secret: z.string(),
  otpauthUrl: z.string(),
  qrCodeDataUrl: z.string(),
});

export const mfaTotpEnableResponseSchema = z.object({
  enabled: z.literal(true),
  recoveryCodes: z.array(z.string()),
});

export const passkeySummarySchema = z.object({
  id: z.string().uuid(),
  credentialId: z.string(),
  name: z.string(),
  createdAt: z.string(),
  lastUsedAt: z.string().nullable(),
});

export const passkeyListResponseSchema = z.object({
  passkeys: z.array(passkeySummarySchema),
});

export const passkeyIdParamSchema = z.object({
  passkeyId: z.string().uuid(),
});

export const sessionSummarySchema = z.object({
  id: z.string().uuid(),
  userAgent: z.string().nullable(),
  ipAddress: z.string().nullable(),
  createdAt: z.string(),
  lastActiveAt: z.string(),
  isCurrent: z.boolean(),
});

export const activeSessionsResponseSchema = z.object({
  sessions: z.array(sessionSummarySchema),
});

export const sessionIdParamSchema = z.object({
  sessionId: z.string().uuid(),
});

export const revokeOtherSessionsResponseSchema = z.object({
  ok: z.boolean(),
  revokedCount: z.number().int(),
  message: z.string(),
});

export const dataExportJobSummarySchema = z.object({
  id: z.string().uuid(),
  status: z.enum(["pending", "processing", "completed", "failed"]),
  downloadUrl: z.string().nullable(),
  expiresAt: z.string().nullable(),
  createdAt: z.string(),
});

export const dataExportStatusResponseSchema = z.object({
  job: dataExportJobSummarySchema.nullable(),
});

export const auditLogItemSchema = z.object({
  id: z.string().uuid(),
  action: z.string(),
  actorId: z.string().uuid().nullable(),
  actorName: z.string().nullable(),
  actorEmail: z.string().nullable(),
  actorAvatarUrl: z.string().nullable(),
  resourceType: z.string().nullable(),
  resourceId: z.string().nullable(),
  metadata: z.record(z.string(), z.unknown()),
  ipAddress: z.string().nullable(),
  createdAt: z.string(),
});

export const workspaceAuditLogsResponseSchema = z.object({
  auditLogs: z.array(auditLogItemSchema),
  nextCursor: z.string().nullable(),
});

export const workspaceIdParamSchema = z.object({
  workspaceId: z.string().uuid(),
});

export const workspaceInviteParamSchema = z.object({
  workspaceId: z.string().uuid(),
  inviteId: z.string().uuid(),
});

export const inviteTokenParamSchema = z.object({
  token: z.string().min(16).max(128),
});

export const emailInviteSummarySchema = z.object({
  id: z.string().uuid(),
  email: z.string().email(),
  role: z.enum(["admin", "member"]),
  expiresAt: z.string(),
});

export const inspectInviteResponseSchema = z.object({
  workspace: z.object({
    id: z.string().uuid(),
    name: z.string(),
    slug: z.string(),
  }),
  inviter: z.object({
    displayName: z.string(),
  }),
  role: z.string(),
  email: z.string().nullable(),
});

export const acceptInviteResponseSchema = z.object({
  ok: z.boolean(),
  workspaceId: z.string().uuid(),
  workspaceSlug: z.string(),
});

export const workspaceUserParamSchema = z.object({
  workspaceId: z.string().uuid(),
  userId: z.string().uuid(),
});

export const channelParamSchema = z.object({
  workspaceId: z.string().uuid(),
  channelId: z.string().uuid(),
});

export const channelCategoryParamSchema = z.object({
  workspaceId: z.string().uuid(),
  categoryId: z.string().uuid(),
});

export const roleRequestParamSchema = z.object({
  workspaceId: z.string().uuid(),
  requestId: z.string().uuid(),
});

export const roleDtoSchema = z.object({
  id: z.string().uuid(),
  workspaceId: z.string().uuid(),
  name: z.string(),
  color: z.string(),
  isMentionable: z.boolean(),
  permissionsBitwise: z.string().optional(),
  createdAt: z.string(),
});

export const roleRequestDtoSchema = z.object({
  id: z.string().uuid(),
  workspaceId: z.string().uuid(),
  userId: z.string().uuid(),
  userDisplayName: z.string(),
  userEmail: z.string(),
  roleId: z.string().uuid(),
  roleName: z.string(),
  roleColor: z.string(),
  status: z.enum(["pending", "approved", "rejected"]),
  reason: z.string().nullable(),
  reviewedBy: z.string().uuid().nullable(),
  reviewedAt: z.string().nullable(),
  createdAt: z.string(),
});

export const roleRequestsListResponseSchema = z.object({
  items: z.array(roleRequestDtoSchema),
  nextCursor: z.string().uuid().nullable(),
});

export const channelCategoryDtoSchema = z.object({
  id: z.string().uuid(),
  workspaceId: z.string().uuid(),
  name: z.string(),
  position: z.number().int(),
  isCollapsedDefault: z.boolean(),
  createdAt: z.string(),
});

export const channelMemberParamSchema = z.object({
  workspaceId: z.string().uuid(),
  channelId: z.string().uuid(),
  userId: z.string().uuid(),
});

export const messageParamSchema = z.object({
  workspaceId: z.string().uuid(),
  channelId: z.string().uuid(),
  messageId: z.string().uuid(),
});

export const workspaceMessageParamSchema = z.object({
  workspaceId: z.string().uuid(),
  messageId: z.string().uuid(),
});

export const reminderParamSchema = z.object({
  workspaceId: z.string().uuid(),
  reminderId: z.string().uuid(),
});

export const savedMessageDtoSchema = z.object({
  id: z.string().uuid(),
  workspaceId: z.string().uuid(),
  userId: z.string().uuid(),
  messageId: z.string().uuid(),
  note: z.string().nullable(),
  createdAt: z.string(),
  message: z.object({
    id: z.string().uuid(),
    channelId: z.string().uuid(),
    channelName: z.string().nullable(),
    channelType: z.enum(["public", "private", "dm"]),
    body: z.string().nullable(),
    createdAt: z.string(),
    author: z.object({
      id: z.string().uuid(),
      displayName: z.string(),
      avatarUrl: z.string().nullable(),
    }),
  }),
});

export const messageReminderDtoSchema = z.object({
  id: z.string().uuid(),
  workspaceId: z.string().uuid(),
  userId: z.string().uuid(),
  messageId: z.string().uuid(),
  dueAt: z.string(),
  status: z.enum(["pending", "completed", "cancelled"]),
  bullmqJobId: z.string().nullable(),
  createdAt: z.string(),
});

export const reactionParamSchema = z.object({
  workspaceId: z.string().uuid(),
  channelId: z.string().uuid(),
  messageId: z.string().uuid(),
  emoji: z.string(),
});

export const attachmentParamSchema = z.object({
  workspaceId: z.string().uuid(),
  attachmentId: z.string().uuid(),
});

export const storageUploadParamSchema = z.object({
  uploadToken: z.string(),
});

export const storageFileParamSchema = z.object({
  storageKey: z.string(),
});

export const webhookParamSchema = z.object({
  workspaceId: z.string().uuid(),
  webhookId: z.string().uuid(),
});

export const webhookIngestParamSchema = z.object({
  token: z.string(),
});

export const webhookDtoSchema = z.object({
  id: z.string().uuid(),
  workspaceId: z.string().uuid(),
  channelId: z.string().uuid(),
  name: z.string(),
  avatarUrl: z.string().nullable(),
  tokenPrefix: z.string(),
  isActive: z.boolean(),
  lastUsedAt: z.string().nullable(),
  createdAt: z.string(),
});

export const createdWebhookResponseSchema = z.object({
  webhook: webhookDtoSchema.extend({
    token: z.string(),
    webhookUrl: z.string(),
  }),
});

export const oauthCallbackQuerySchema = z.object({
  code: z.string().optional(),
  state: z.string().optional(),
  error: z.string().optional(),
});

export const attachmentDtoSchema = z.object({
  id: z.string().uuid(),
  fileName: z.string(),
  fileSize: z.number().int(),
  mimeType: z.string(),
  url: z.string(),
  thumbnailUrl: z.string().nullable().optional(),
  width: z.number().int().nullable().optional(),
  height: z.number().int().nullable().optional(),
  quarantineStatus: z.enum(["pending", "clean", "infected"]).optional(),
  createdAt: z.string(),
});

export const forwardedFromDtoSchema = z.object({
  messageId: z.string().uuid(),
  channelId: z.string().uuid(),
  channelName: z.string(),
  authorId: z.string().uuid(),
  authorName: z.string(),
  originalSnippet: z.string(),
  createdAt: z.string(),
});

export const messageDtoSchema = z.object({
  id: z.string().uuid(),
  channelId: z.string().uuid(),
  seq: z.number().int().positive(),
  authorId: z.string().uuid(),
  clientMsgId: z.string().uuid().optional(),
  kind: z.enum(["user", "system", "poll"]),
  body: z.string().nullable(),
  parentId: z.string().uuid().nullable().optional(),
  replyCount: z.number().int().optional(),
  lastReplyAt: z.string().nullable().optional(),
  pinnedAt: z.string().nullable().optional(),
  pinnedBy: z.string().uuid().nullable().optional(),
  pinnedByName: z.string().nullable().optional(),
  createdAt: z.string(),
  editedAt: z.string().nullable(),
  deletedAt: z.string().nullable(),
  ephemeralExpiresAt: z.string().nullable().optional(),
  isOneTimeView: z.boolean().optional(),
  oneTimeViewedAt: z.string().nullable().optional(),
  forwardedFromMessageId: z.string().uuid().nullable().optional(),
  forwardedFrom: forwardedFromDtoSchema.nullable().optional(),
  mentions: z.array(z.string().uuid()).optional(),
  specialMentions: z.array(specialMentionSchema).optional(),
  parsedMentions: z.array(parsedMentionDtoSchema).optional(),
  attachments: z.array(attachmentDtoSchema).optional(),
});

export const pinMessageResponseSchema = z.object({
  ok: z.boolean(),
  message: messageDtoSchema,
});

export const channelEventDtoSchema = z.object({
  id: z.string().uuid(),
  workspaceId: z.string().uuid(),
  channelId: z.string().uuid(),
  seq: z.number().int().positive(),
  type: z.enum([
    "message.created",
    "message.edited",
    "message.deleted",
    "reaction.added",
    "reaction.removed",
    "pin.changed",
  ]),
  messageId: z.string().uuid().nullable(),
  actorUserId: z.string().uuid().nullable(),
  payload: z.record(z.string(), z.unknown()),
  createdAt: z.string(),
});

export const channelEventsResponseSchema = z.object({
  events: z.array(channelEventDtoSchema),
  nextAfterSeq: z.number().int().nonnegative().nullable(),
  hasMore: z.boolean(),
});

export const messageEditDtoSchema = z.object({
  id: z.string().uuid(),
  messageId: z.string().uuid(),
  previousBody: z.string(),
  editedBy: z.string().uuid(),
  editedByName: z.string(),
  editedAt: z.string(),
});

export const messageEditsResponseSchema = z.object({
  edits: z.array(messageEditDtoSchema),
  nextCursor: z.string().uuid().nullable(),
  hasMore: z.boolean(),
});

export const markUnreadResponseSchema = z.object({
  lastReadMessageId: z.string().uuid().nullable(),
  mentionCount: z.number().int().nonnegative(),
});

export const unreadChannelItemSchema = z.object({
  channelId: z.string().uuid(),
  channelName: z.string().nullable(),
  channelType: z.enum(["public", "private", "dm"]),
  isGroupDm: z.boolean(),
  otherUserDisplayName: z.string().nullable(),
  unreadCount: z.number().int().nonnegative(),
  mentionCount: z.number().int().nonnegative(),
  lastReadMessageId: z.string().uuid().nullable(),
  latestMessageId: z.string().uuid(),
  latestAuthorId: z.string().uuid().nullable(),
  latestAuthorDisplayName: z.string().nullable(),
  latestExcerpt: z.string(),
  latestCreatedAt: z.string(),
});

export const unreadsResponseSchema = z.object({
  items: z.array(unreadChannelItemSchema),
  nextCursor: z.string().uuid().nullable(),
  hasMore: z.boolean(),
});

export const mentionReactionItemSchema = z.object({
  id: z.string().uuid(),
  kind: z.enum(["mention", "reaction"]),
  channelId: z.string().uuid(),
  channelName: z.string().nullable(),
  channelType: z.enum(["public", "private", "dm"]),
  isGroupDm: z.boolean(),
  otherUserDisplayName: z.string().nullable(),
  messageId: z.string().uuid(),
  actorId: z.string().uuid(),
  actorDisplayName: z.string(),
  emoji: z.string().nullable(),
  excerpt: z.string(),
  occurredAt: z.string(),
});

export const mentionsReactionsResponseSchema = z.object({
  items: z.array(mentionReactionItemSchema),
  nextCursor: z.string().nullable(),
  hasMore: z.boolean(),
});

export const unpinMessageResponseSchema = z.object({
  ok: z.boolean(),
  messageId: z.string().uuid(),
});

export const workspaceDtoSchema = z.object({
  id: z.string().uuid(),
  slug: z.string(),
  name: z.string(),
  role: z.enum(["owner", "admin", "member"]).optional(),
  createdAt: z.string(),
});

export const channelDtoSchema = z.object({
  id: z.string().uuid(),
  workspaceId: z.string().uuid(),
  type: z.enum(["public", "private", "dm"]),
  name: z.string().nullable(),
  topic: z.string().nullable(),
  description: z.string().nullable().optional(),
  categoryId: z.string().uuid().nullable().optional(),
  isAnnouncement: z.boolean().optional(),
  isDefault: z.boolean().optional(),
  slowModeSeconds: z.number().int().optional(),
  position: z.number().int().optional(),
  archivedAt: z.string().nullable(),
  archivedBy: z.string().uuid().nullable().optional(),
  createdAt: z.string(),
  isMember: z.boolean().optional(),
  hasUnread: z.boolean().optional(),
  mentionCount: z.number().int().optional(),
});

export const searchMessagesResponseSchema = z.object({
  data: z.object({
    items: z.array(
      z.object({
        id: z.string().uuid(),
        channelId: z.string().uuid(),
        channelName: z.string().nullable(),
        channelType: z.enum(["public", "private", "dm"]),
        author: z.object({
          id: z.string().uuid(),
          displayName: z.string(),
          avatarUrl: z.string().nullable(),
        }),
        body: z.string(),
        createdAt: z.string(),
        editedAt: z.string().nullable(),
        attachments: z.array(attachmentDtoSchema).optional(),
      }),
    ),
    nextCursor: z.string().uuid().nullable(),
  }),
});

export const genericOkSchema = z.record(z.string(), z.unknown());

export function zodToOpenApiJsonSchema(
  schema: z.ZodType,
  io: "input" | "output",
): Record<string, unknown> {
  const converted = z.toJSONSchema(schema, { io, unrepresentable: "any" }) as Record<
    string,
    unknown
  >;
  delete converted.$schema;
  return converted;
}

export function openapiSwaggerTransform({
  schema,
  url,
  route,
}: {
  schema: FastifySchema;
  url: string;
  route?: { config?: { openapi?: OpenApiRouteDoc } };
}): { schema: FastifySchema; url: string } {
  const doc = route?.config?.openapi;
  if (!doc) {
    return { schema, url };
  }

  const nextSchema: FastifySchema = { ...(schema ?? {}) };
  if (doc.body) {
    nextSchema.body = zodToOpenApiJsonSchema(doc.body, "input");
  }
  if (doc.querystring) {
    nextSchema.querystring = zodToOpenApiJsonSchema(doc.querystring, "input");
  }
  if (doc.params) {
    nextSchema.params = zodToOpenApiJsonSchema(doc.params, "input");
  }
  if (doc.response) {
    const convertedResponses: Record<string, unknown> = {};
    for (const [statusCode, zodRes] of Object.entries(doc.response)) {
      convertedResponses[statusCode] = zodToOpenApiJsonSchema(zodRes, "output");
    }
    nextSchema.response = convertedResponses;
  }

  return { schema: nextSchema, url };
}

export function openApiDoc(doc: {
  tags: OpenApiTag[];
  summary: string;
  description?: string;
  bearerAuth?: boolean;
  body?: z.ZodType;
  querystring?: z.ZodType;
  params?: z.ZodType;
  response?: Record<number, z.ZodType>;
}) {
  return {
    schema: {
      tags: doc.tags,
      summary: doc.summary,
      ...(doc.description ? { description: doc.description } : {}),
      ...(doc.bearerAuth ? { security: [{ bearerAuth: [] }] } : {}),
    },
    config: {
      openapi: {
        body: doc.body,
        querystring: doc.querystring,
        params: doc.params,
        response: {
          ...(doc.response ?? { 200: genericOkSchema }),
          400: apiErrorSchema,
          401: apiErrorSchema,
          403: apiErrorSchema,
        },
      },
    },
  };
}
