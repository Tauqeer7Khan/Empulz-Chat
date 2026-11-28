import { z } from "zod";
import type { WS_PROTOCOL_VERSION } from "../ws/schemas.js";

export const INTEGRATION_PROVIDERS = ["github"] as const;
export type IntegrationProvider = (typeof INTEGRATION_PROVIDERS)[number];

export const GITHUB_UNFURL_TARGET_KINDS = ["github_issue", "github_pr", "github_repo"] as const;
export type GitHubUnfurlTargetKind = (typeof GITHUB_UNFURL_TARGET_KINDS)[number];

export const GITHUB_UNFURL_QUEUE_NAME = "github-unfurl" as const;
export const MAX_UNFURLS_PER_MESSAGE = 3;

export const messageUnfurlSchema = z.object({
  id: z.string().uuid(),
  messageId: z.string().uuid(),
  url: z.string().url(),
  kind: z.enum(GITHUB_UNFURL_TARGET_KINDS),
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
