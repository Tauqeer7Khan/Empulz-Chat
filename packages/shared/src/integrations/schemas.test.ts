import { describe, it, expect } from "vitest";
import {
  GITHUB_UNFURL_QUEUE_NAME,
  MAX_UNFURLS_PER_MESSAGE,
  githubIntegrationStatusSchema,
  githubRepoFeedSyncSchema,
  githubUnfurlJobSchema,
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
});
