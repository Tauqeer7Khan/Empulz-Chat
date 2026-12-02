import { z } from "zod";

export const LINK_UNFURL_PROVIDERS = ["github", "gdrive", "generic"] as const;
export const linkUnfurlProviderEnum = z.enum(LINK_UNFURL_PROVIDERS);
export type LinkUnfurlProvider = z.infer<typeof linkUnfurlProviderEnum>;

export const GDRIVE_UNFURL_TARGET_KINDS = [
  "gdrive_file",
  "gdrive_doc",
  "gdrive_sheet",
  "gdrive_slides",
] as const;
export type GDriveUnfurlTargetKind = (typeof GDRIVE_UNFURL_TARGET_KINDS)[number];

export const GDRIVE_UNFURL_QUEUE_NAME = "gdrive-unfurl" as const;
export const MAX_GDRIVE_UNFURLS_PER_MESSAGE = 3;

export const googleDriveLinkUnfurlSchema = z.object({
  fileId: z.string().min(1),
  title: z.string().min(1),
  mimeType: z.string().min(1),
  iconUrl: z.string().url().nullable().optional(),
  webViewLink: z.string().url(),
  thumbnailLink: z.string().url().nullable().optional(),
});

export type GoogleDriveLinkUnfurlDto = z.infer<typeof googleDriveLinkUnfurlSchema>;

export const gdriveUnfurlJobSchema = z
  .object({
    workspaceId: z.string().uuid(),
    channelId: z.string().uuid(),
    messageId: z.string().uuid(),
    authorId: z.string().uuid(),
    urls: z.array(z.string().url()).min(1).max(MAX_GDRIVE_UNFURLS_PER_MESSAGE),
  })
  .strict();

export type GDriveUnfurlJobPayload = z.infer<typeof gdriveUnfurlJobSchema>;

export const googleDriveIntegrationStatusSchema = z.object({
  configured: z.boolean(),
  mode: z.enum(["api_key", "opengraph_fallback"]),
});

export type GoogleDriveIntegrationStatusDto = z.infer<typeof googleDriveIntegrationStatusSchema>;
