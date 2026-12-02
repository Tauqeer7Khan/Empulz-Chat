import { z } from "zod";
import type { WS_PROTOCOL_VERSION } from "../ws/schemas.js";
import { GDRIVE_UNFURL_TARGET_KINDS, linkUnfurlProviderEnum } from "./gdrive-schemas.js";

export * from "./gdrive-schemas.js";

export const INTEGRATION_PROVIDERS = ["github", "google_calendar"] as const;
export type IntegrationProvider = (typeof INTEGRATION_PROVIDERS)[number];

export const GITHUB_UNFURL_TARGET_KINDS = ["github_issue", "github_pr", "github_repo"] as const;
export type GitHubUnfurlTargetKind = (typeof GITHUB_UNFURL_TARGET_KINDS)[number];

export const GITHUB_UNFURL_QUEUE_NAME = "github-unfurl" as const;
export const MAX_UNFURLS_PER_MESSAGE = 3;

export const GOOGLE_CALENDAR_FREEBUSY_SCOPE =
  "https://www.googleapis.com/auth/calendar.freebusy" as const;
export const GOOGLE_CALENDAR_SYNC_QUEUE_NAME = "google-calendar-sync" as const;

export const GENERIC_UNFURL_QUEUE_NAME = "generic-unfurl" as const;

export const ALL_UNFURL_TARGET_KINDS = [
  ...GITHUB_UNFURL_TARGET_KINDS,
  ...GDRIVE_UNFURL_TARGET_KINDS,
  "generic_link",
] as const;

export const genericUnfurlJobSchema = z
  .object({
    workspaceId: z.string().uuid(),
    channelId: z.string().uuid(),
    messageId: z.string().uuid(),
    authorId: z.string().uuid(),
    urls: z.array(z.string().url()).min(1).max(MAX_UNFURLS_PER_MESSAGE),
  })
  .strict();

export type GenericUnfurlJobPayload = z.infer<typeof genericUnfurlJobSchema>;

export const unfurlRequestSchema = z
  .object({
    url: z.string().url(),
    workspaceId: z.string().uuid().optional(),
    channelId: z.string().uuid().optional(),
    messageId: z.string().uuid().optional(),
  })
  .strict();

export type UnfurlRequestInput = z.infer<typeof unfurlRequestSchema>;

export const messageUnfurlSchema = z.object({
  id: z.string().uuid(),
  messageId: z.string().uuid(),
  url: z.string().url(),
  provider: linkUnfurlProviderEnum.optional(),
  kind: z.enum(ALL_UNFURL_TARGET_KINDS),
  title: z.string(),
  subtitle: z.string().nullable(),
  state: z.string().nullable(),
  metadata: z.record(z.string(), z.unknown()),
  fetchedAt: z.union([z.string(), z.date()]),
});

export type MessageUnfurlDto = z.infer<typeof messageUnfurlSchema>;

export const githubIntegrationStatusSchema = z.object({
  configured: z.boolean(),
  connected: z.boolean(),
  externalUsername: z.string().nullable(),
  scopes: z.string().nullable(),
  connectedAt: z.string().nullable(),
});

export type GitHubIntegrationStatusDto = z.infer<typeof githubIntegrationStatusSchema>;

export const githubUnfurlJobSchema = z
  .object({
    workspaceId: z.string().uuid(),
    channelId: z.string().uuid(),
    messageId: z.string().uuid(),
    authorId: z.string().uuid(),
    urls: z.array(z.string().url()).min(1).max(MAX_UNFURLS_PER_MESSAGE),
  })
  .strict();

export type GitHubUnfurlJobPayload = z.infer<typeof githubUnfurlJobSchema>;

export const githubRepoFeedSyncSchema = z
  .object({
    repo: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, "Must be owner/repo"),
    channelId: z.string().uuid(),
  })
  .strict();

export type GitHubRepoFeedSyncInput = z.infer<typeof githubRepoFeedSyncSchema>;

export interface GitHubRepoFeedResponseDto {
  data: {
    messageId: string;
    itemCount: number;
    repo: string;
  };
}

export interface WsMessageUnfurlFrame {
  v: typeof WS_PROTOCOL_VERSION;
  type: "message.unfurl";
  workspaceId: string;
  channelId: string;
  ts: string;
  data: {
    messageId: string;
    unfurls: MessageUnfurlDto[];
  };
}

export const googleCalendarIntegrationStatusSchema = z.object({
  configured: z.boolean(),
  connected: z.boolean(),
  accountEmail: z.string().nullable(),
  scopes: z.array(z.string()),
  connectedAt: z.string().nullable(),
  expiresAt: z.string().nullable(),
  autoStatusEnabled: z.boolean(),
});

export type GoogleCalendarIntegrationStatusDto = z.infer<
  typeof googleCalendarIntegrationStatusSchema
>;

export const googleCalendarSyncJobSchema = z
  .object({
    workspaceId: z.string().uuid().optional(),
    userId: z.string().uuid().optional(),
  })
  .strict();

export type GoogleCalendarSyncJobPayload = z.infer<typeof googleCalendarSyncJobSchema>;

export interface WsMemberStatusUpdatedFrame {
  v: typeof WS_PROTOCOL_VERSION;
  type: "member.status_updated";
  workspaceId: string;
  ts: string;
  data: {
    userId: string;
    customStatusText: string | null;
    customStatusEmoji: string | null;
    customStatusExpiresAt: string | null;
  };
}
