import { describe, it, expect } from "vitest";
import {
  GDRIVE_UNFURL_QUEUE_NAME,
  GITHUB_UNFURL_QUEUE_NAME,
  MAX_UNFURLS_PER_MESSAGE,
  gdriveUnfurlJobSchema,
  githubIntegrationStatusSchema,
  githubRepoFeedSyncSchema,
  githubUnfurlJobSchema,
  googleDriveLinkUnfurlSchema,
  linkUnfurlProviderEnum,
  messageUnfurlSchema,
} from "./schemas.js";

describe("Integration schemas", () => {
  const validId = "019672f2-1f8e-7000-8000-000000000001";

  it("validates a message unfurl DTO", () => {
    const parsed = messageUnfurlSchema.parse({
      id: validId,
      messageId: validId,
      url: "https://github.com/octocat/Hello-World/issues/42",
      kind: "github_issue",
      title: "Found a bug",
      subtitle: "octocat/Hello-World #42",
      state: "open",
      metadata: { owner: "octocat", repo: "Hello-World", number: 42 },
      fetchedAt: "2026-11-28T10:00:00.000Z",
    });

    expect(parsed.kind).toBe("github_issue");
    expect(parsed.state).toBe("open");
  });

  it("validates GitHub integration status DTO", () => {
    const status = githubIntegrationStatusSchema.parse({
      configured: true,
      connected: true,
      externalUsername: "octocat",
      scopes: "read:user repo",
      connectedAt: "2026-11-28T10:00:00.000Z",
    });
    expect(status.externalUsername).toBe("octocat");
  });

  it("enforces bounds on githubUnfurlJobSchema", () => {
    expect(GITHUB_UNFURL_QUEUE_NAME).toBe("github-unfurl");
    expect(MAX_UNFURLS_PER_MESSAGE).toBe(3);

    expect(() =>
      githubUnfurlJobSchema.parse({
        workspaceId: validId,
        channelId: validId,
        messageId: validId,
        authorId: validId,
        urls: [],
      }),
    ).toThrow();

    expect(() =>
      githubUnfurlJobSchema.parse({
        workspaceId: validId,
        channelId: validId,
        messageId: validId,
        authorId: validId,
        urls: [
          "https://github.com/a/b",
          "https://github.com/c/d",
          "https://github.com/e/f",
          "https://github.com/g/h",
        ],
      }),
    ).toThrow();
  });

  it("validates githubRepoFeedSyncSchema owner/repo and channelId", () => {
    const parsed = githubRepoFeedSyncSchema.parse({
      repo: "  facebook/react  ",
      channelId: validId,
    });
    expect(parsed).toEqual({ repo: "facebook/react", channelId: validId });

    expect(githubRepoFeedSyncSchema.safeParse({ repo: "react", channelId: validId }).success).toBe(
      false,
    );
    expect(
      githubRepoFeedSyncSchema.safeParse({ repo: "facebook/react/extra", channelId: validId })
        .success,
    ).toBe(false);
    expect(
      githubRepoFeedSyncSchema.safeParse({ repo: "facebook/react", channelId: "bad-id" }).success,
    ).toBe(false);
  });

  it("validates Google Drive unfurl metadata, provider enum, and job payload", () => {
    expect(GDRIVE_UNFURL_QUEUE_NAME).toBe("gdrive-unfurl");
    expect(linkUnfurlProviderEnum.parse("github")).toBe("github");
    expect(linkUnfurlProviderEnum.parse("gdrive")).toBe("gdrive");
    expect(linkUnfurlProviderEnum.safeParse("dropbox").success).toBe(false);

    const driveMeta = googleDriveLinkUnfurlSchema.parse({
      fileId: "1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs",
      title: "Q4 Launch Plan",
      mimeType: "application/vnd.google-apps.document",
      iconUrl:
        "https://drive-thirdparty.googleusercontent.com/16/type/application/vnd.google-apps.document",
      webViewLink: "https://docs.google.com/document/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs/edit",
      thumbnailLink: "https://lh3.googleusercontent.com/thumb/123",
    });
    expect(driveMeta.fileId).toBe("1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs");

    const unfurl = messageUnfurlSchema.parse({
      id: validId,
      messageId: validId,
      url: driveMeta.webViewLink,
      provider: "gdrive",
      kind: "gdrive_doc",
      title: driveMeta.title,
      subtitle: "Google Docs",
      state: null,
      metadata: driveMeta,
      fetchedAt: "2026-11-30T00:00:00.000Z",
    });
    expect(unfurl.provider).toBe("gdrive");
    expect(unfurl.kind).toBe("gdrive_doc");

    expect(() =>
      gdriveUnfurlJobSchema.parse({
        workspaceId: validId,
        channelId: validId,
        messageId: validId,
        authorId: validId,
        urls: [driveMeta.webViewLink],
      }),
    ).not.toThrow();
  });
});
