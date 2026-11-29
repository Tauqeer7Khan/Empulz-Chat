import React from "react";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { WorkspaceSettingsView } from "../views/workspace-settings-view";
import { ChannelArea } from "../components/workspace/channel-area";
import {
  applyServerEvent,
  EMPTY_MESSAGE_CACHE,
  messageKeys,
  type MessageDto,
  type MessageUnfurlDto,
} from "../lib/message-cache";
import { queryClient } from "../lib/query-client";
import type { ChannelDto } from "../lib/workspace-api";
import { useAuthStore } from "../stores/auth";
import { handleRealtimeFrame, useRealtimeStore } from "../stores/realtime";
import { useUiStore } from "../stores/ui";

const USER_1 = {
  id: "u-1",
  email: "alice@example.com",
  displayName: "Alice Tester",
  avatarUrl: null,
};

const BASE_CHANNEL: ChannelDto = {
  id: "ch-1",
  workspaceId: "ws-1",
  type: "public",
  name: "general",
  topic: "General chat",
  createdBy: "u-1",
  archivedAt: null,
  createdAt: "2026-11-28T09:00:00.000Z",
  isMember: true,
};

function makeJsonResponse(data: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ "content-type": "application/json" }),
    json: async () => data,
  } as Response;
}

function makeMessage(overrides: Partial<MessageDto> = {}): MessageDto {
  return {
    id: "01936b8e-7c00-7000-8000-000000000001",
    channelId: "ch-1",
    authorId: "u-1",
    author: { displayName: "Alice Tester" },
    kind: "user",
    body: "Check https://github.com/acme/chat/issues/123",
    createdAt: "2026-11-28T10:00:00.000Z",
    editedAt: null,
    deletedAt: null,
    reactions: [],
    mentions: [],
    unfurls: [],
    ...overrides,
  };
}

describe("DC-5b GitHub Integration Web UI Tests", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    queryClient.clear();
    useAuthStore.setState({
      status: "authed",
      user: USER_1,
      accessToken: "mem-token",
    });
    useUiStore.setState({
      sidebarOpen: true,
      drawerOpen: false,
      toast: null,
      pendingInviteToken: null,
    });
    useRealtimeStore.setState({ status: "open", reconnectSeq: 0 });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders GitHub Integrations card states (disconnected, connect redirect, connected @octocat, disconnect, and unconfigured) plus ?github=connected cleanup", async () => {
    let statusPayload = {
      configured: true,
      connected: false,
      externalUsername: null as string | null,
      scopes: null as string | null,
      connectedAt: null as string | null,
    };

    const assignMock = vi.fn();
    vi.stubGlobal("location", {
      ...window.location,
      assign: assignMock,
      href: "http://localhost:5173/w/ws-1/settings?github=connected",
      pathname: "/w/ws-1/settings",
      search: "?github=connected",
      hash: "",
    });
    const replaceStateSpy = vi.spyOn(window.history, "replaceState");

    const fetchMock = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === "/api/v1/workspaces") {
        return makeJsonResponse({
          workspaces: [{ id: "ws-1", name: "Acme", slug: "acme", role: "owner" }],
        });
      }
      if (url === "/api/v1/workspaces/ws-1/members") {
        return makeJsonResponse({
          members: [
            {
              id: "u-1",
              displayName: "Alice Tester",
              avatarUrl: null,
              role: "owner",
              joinedAt: "2026-11-28T09:00:00.000Z",
            },
          ],
        });
      }
      if (url === "/api/v1/workspaces/ws-1/presence") {
        return makeJsonResponse({ online: ["u-1"] });
      }
      if (url === "/api/v1/workspaces/ws-1/integrations/github/status") {
        return makeJsonResponse(statusPayload);
      }
      if (url === "/api/v1/workspaces/ws-1/channels") {
        return makeJsonResponse({ channels: [BASE_CHANNEL] });
      }
      if (
        url === "/api/v1/workspaces/ws-1/integrations/github/connect" &&
        init?.method === "POST"
      ) {
        return makeJsonResponse({
          authorizeUrl: "https://github.com/login/oauth/authorize?client_id=abc&state=xyz",
        });
      }
      if (url === "/api/v1/workspaces/ws-1/integrations/github" && init?.method === "DELETE") {
        statusPayload = {
          configured: true,
          connected: false,
          externalUsername: null,
          scopes: null,
          connectedAt: null,
        };
        return makeJsonResponse({ disconnected: true });
      }
      return makeJsonResponse({ error: { code: "NOT_FOUND", message: "Not found" } }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);

    // 1. Disconnected + ?github=connected param cleaned via history.replaceState
    const { unmount } = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/w/ws-1/settings?github=connected"]}>
          <Routes>
            <Route path="/w/:workspaceId/settings" element={<WorkspaceSettingsView />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByText(/github account connected successfully/i)).toBeInTheDocument();
    expect(replaceStateSpy).toHaveBeenCalled();
    expect(await screen.findByText("Not connected")).toBeInTheDocument();

    const connectBtn = screen.getByRole("button", { name: /connect github/i });
    expect(connectBtn).toBeEnabled();
    fireEvent.click(connectBtn);

    await waitFor(() => {
      expect(assignMock).toHaveBeenCalledWith(
        "https://github.com/login/oauth/authorize?client_id=abc&state=xyz",
      );
    });
    unmount();

    // 2. Connected as @octocat -> Disconnect transitions back to Not connected
    queryClient.clear();
    statusPayload = {
      configured: true,
      connected: true,
      externalUsername: "octocat",
      scopes: "read:user repo",
      connectedAt: "2026-11-28T10:00:00.000Z",
    };

    const view2 = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/w/ws-1/settings"]}>
          <Routes>
            <Route path="/w/:workspaceId/settings" element={<WorkspaceSettingsView />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByText("Connected as @octocat")).toBeInTheDocument();
    expect(screen.getByText(/scopes: read:user repo/i)).toBeInTheDocument();

    const disconnectBtn = screen.getByRole("button", { name: /disconnect/i });
    fireEvent.click(disconnectBtn);

    expect(await screen.findByText("Not connected")).toBeInTheDocument();
    view2.unmount();

    // 3. Not configured on server disables Connect GitHub with helper notice
    queryClient.clear();
    statusPayload = {
      configured: false,
      connected: false,
      externalUsername: null,
      scopes: null,
      connectedAt: null,
    };

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/w/ws-1/settings"]}>
          <Routes>
            <Route path="/w/:workspaceId/settings" element={<WorkspaceSettingsView />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByText("Not configured on server")).toBeInTheDocument();
    expect(screen.getByText(/github oauth is not configured on this server/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /connect github/i })).toBeDisabled();
  });

  it("renders GitHub Issue and PR unfurl cards with safe external links and hides unfurls when soft-deleted", async () => {
    const issueUnfurl: MessageUnfurlDto = {
      id: "uf-1",
      messageId: "01936b8e-7c00-7000-8000-000000000001",
      url: "https://github.com/acme/chat/issues/123",
      kind: "github_issue",
      title: "Fix WebSocket reconnect jitter",
      subtitle: "acme/chat #123",
      state: "open",
      metadata: {
        owner: "acme",
        repo: "chat",
        number: 123,
        author: "octocat",
        summary: "Prevent thundering herd after Valkey restart.",
      },
      fetchedAt: "2026-11-28T10:01:00.000Z",
    };

    const prUnfurl: MessageUnfurlDto = {
      id: "uf-2",
      messageId: "01936b8e-7c00-7000-8000-000000000001",
      url: "https://github.com/acme/chat/pull/45",
      kind: "github_pr",
      title: "Add AES-256-GCM token crypto",
      subtitle: "acme/chat #45",
      state: "merged",
      metadata: {
        owner: "acme",
        repo: "chat",
        number: 45,
        author: "maintainer",
      },
      fetchedAt: "2026-11-28T10:01:05.000Z",
    };

    const deletedMsgUnfurl: MessageUnfurlDto = {
      id: "uf-3",
      messageId: "01936b8e-7c00-7000-8000-000000000002",
      url: "https://github.com/acme/chat/issues/999",
      kind: "github_issue",
      title: "Should stay hidden when deleted",
      subtitle: "acme/chat #999",
      state: "closed",
      metadata: { owner: "acme", repo: "chat", number: 999 },
      fetchedAt: "2026-11-28T10:02:00.000Z",
    };

    const unsafeUrlUnfurl: MessageUnfurlDto = {
      id: "uf-unsafe",
      messageId: "01936b8e-7c00-7000-8000-000000000001",
      url: "javascript:alert(1)",
      kind: "github_repo",
      title: "Unsafe Link Title",
      subtitle: "Untrusted summary",
      state: "public",
      metadata: {},
      fetchedAt: "2026-11-28T10:01:10.000Z",
    };

    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string) => {
        if (url.includes("/members")) return makeJsonResponse({ members: [] });
        if (url.includes("/messages")) {
          return makeJsonResponse({
            messages: [
              makeMessage({
                id: "01936b8e-7c00-7000-8000-000000000001",
                unfurls: [issueUnfurl, prUnfurl, unsafeUrlUnfurl],
              }),
              makeMessage({
                id: "01936b8e-7c00-7000-8000-000000000002",
                body: null,
                deletedAt: "2026-11-28T10:05:00.000Z",
                unfurls: [deletedMsgUnfurl],
              }),
            ],
            hasMore: false,
          });
        }
        return makeJsonResponse({});
      }),
    );

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <ChannelArea
            workspaceId="ws-1"
            myRole="member"
            currentUserId="u-1"
            channel={BASE_CHANNEL}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const issueLink = await screen.findByRole("link", { name: "Fix WebSocket reconnect jitter" });
    expect(issueLink).toHaveAttribute("href", "https://github.com/acme/chat/issues/123");
    expect(issueLink).toHaveAttribute("target", "_blank");
    expect(issueLink).toHaveAttribute("rel", "noopener noreferrer");

    const prLink = screen.getByRole("link", { name: "Add AES-256-GCM token crypto" });
    expect(prLink).toHaveAttribute("href", "https://github.com/acme/chat/pull/45");
    expect(prLink).toHaveAttribute("target", "_blank");
    expect(prLink).toHaveAttribute("rel", "noopener noreferrer");

    expect(screen.getByText("Issue #123")).toBeInTheDocument();
    expect(screen.getByText("PR #45")).toBeInTheDocument();
    expect(screen.getByText("open")).toBeInTheDocument();
    expect(screen.getByText("merged")).toBeInTheDocument();
    expect(screen.getByText("@octocat")).toBeInTheDocument();

    // Unsafe javascript: protocol must NOT render as a link
    expect(screen.getByText("Unsafe Link Title")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Unsafe Link Title" })).not.toBeInTheDocument();

    // Soft-deleted message must NOT render unfurl card
    expect(screen.getByText("This message was deleted")).toBeInTheDocument();
    expect(screen.queryByText("Should stay hidden when deleted")).not.toBeInTheDocument();
  });

  it("applies live message.unfurl WS events idempotently via message-cache and handleRealtimeFrame", () => {
    const baseMsg = makeMessage({
      id: "01936b8e-7c00-7000-8000-000000000010",
      unfurls: [],
    });

    const initial = applyServerEvent(
      EMPTY_MESSAGE_CACHE,
      { type: "message.created", data: baseMsg },
      "u-2",
    );

    const uf1: MessageUnfurlDto = {
      id: "uf-live-1",
      messageId: baseMsg.id,
      url: "https://github.com/acme/core/issues/88",
      kind: "github_issue",
      title: "Initial Issue Title",
      subtitle: "acme/core #88",
      state: "open",
      metadata: { owner: "acme", repo: "core", number: 88 },
      fetchedAt: "2026-11-28T10:10:00.000Z",
    };

    // Singular data.unfurl upsert
    const afterAdd = applyServerEvent(
      initial,
      {
        type: "message.unfurl",
        data: { messageId: baseMsg.id, unfurl: uf1 },
      },
      "u-2",
    );
    expect(afterAdd.messages[0]?.unfurls).toHaveLength(1);
    expect(afterAdd.messages[0]?.unfurls?.[0]?.title).toBe("Initial Issue Title");

    // Re-applying with updated title & plural unfurls[] updates in-place idempotently
    const uf1Updated: MessageUnfurlDto = {
      ...uf1,
      title: "Updated Issue Title",
      state: "closed",
    };
    const afterUpsert = applyServerEvent(
      afterAdd,
      {
        type: "message.unfurl",
        data: { messageId: baseMsg.id, unfurls: [uf1Updated] },
      },
      "u-2",
    );
    expect(afterUpsert.messages[0]?.unfurls).toHaveLength(1);
    expect(afterUpsert.messages[0]?.unfurls?.[0]?.title).toBe("Updated Issue Title");
    expect(afterUpsert.messages[0]?.unfurls?.[0]?.state).toBe("closed");

    // Integration with queryClient + handleRealtimeFrame
    const key = messageKeys.channel("ws-1", "ch-1");
    queryClient.setQueryData(key, initial);

    handleRealtimeFrame({
      v: 1,
      type: "message.unfurl",
      workspaceId: "ws-1",
      channelId: "ch-1",
      data: { messageId: baseMsg.id, unfurls: [uf1Updated] },
    });

    const cached = queryClient.getQueryData<typeof initial>(key);
    expect(cached?.messages[0]?.unfurls).toHaveLength(1);
    expect(cached?.messages[0]?.unfurls?.[0]?.id).toBe("uf-live-1");
  });

  it("submits GitHub Repo Activity Feed form in Workspace Settings and renders confirmation banner", async () => {
    const feedPayloads: Array<{ repo: string; channelId: string }> = [];

    const fetchMock = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === "/api/v1/workspaces") {
        return makeJsonResponse({
          workspaces: [{ id: "ws-1", name: "Acme", slug: "acme", role: "owner" }],
        });
      }
      if (url === "/api/v1/workspaces/ws-1/members") {
        return makeJsonResponse({
          members: [
            {
              id: "u-1",
              displayName: "Alice Tester",
              avatarUrl: null,
              role: "owner",
              joinedAt: "2026-11-28T09:00:00.000Z",
            },
          ],
        });
      }
      if (url === "/api/v1/workspaces/ws-1/presence") {
        return makeJsonResponse({ online: ["u-1"] });
      }
      if (url === "/api/v1/workspaces/ws-1/channels") {
        return makeJsonResponse({
          channels: [
            BASE_CHANNEL,
            {
              ...BASE_CHANNEL,
              id: "ch-eng",
              name: "engineering",
              isMember: true,
            },
            {
              ...BASE_CHANNEL,
              id: "ch-other",
              name: "unjoined-room",
              isMember: false,
            },
          ],
        });
      }
      if (url === "/api/v1/workspaces/ws-1/integrations/github/status") {
        return makeJsonResponse({
          configured: true,
          connected: false,
          externalUsername: null,
          scopes: null,
          connectedAt: null,
        });
      }
      if (url === "/api/v1/workspaces/ws-1/integrations/github/feed" && init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as { repo: string; channelId: string };
        feedPayloads.push(body);
        return makeJsonResponse(
          {
            data: {
              messageId: "01936b8e-7c00-7000-8000-000000000099",
              itemCount: 3,
              repo: body.repo,
            },
          },
          201,
        );
      }
      return makeJsonResponse({});
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/w/ws-1/settings"]}>
          <Routes>
            <Route path="/w/:workspaceId/settings" element={<WorkspaceSettingsView />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const integrationsTab = await screen.findByRole("tab", { name: /integrations/i });
    fireEvent.click(integrationsTab);

    const repoInput = await screen.findByTestId("github-feed-repo-input");
    const channelSelect = screen.getByTestId("github-feed-channel-select");
    const submitBtn = screen.getByTestId("github-feed-submit-btn");

    // Excludes unjoined channels
    expect(channelSelect).toHaveTextContent("#general");
    expect(channelSelect).toHaveTextContent("#engineering");
    expect(channelSelect).not.toHaveTextContent("unjoined-room");

    fireEvent.change(repoInput, { target: { value: "vercel/next.js" } });
    fireEvent.change(channelSelect, { target: { value: "ch-eng" } });
    fireEvent.click(submitBtn);

    expect(
      await screen.findByText("Posted 3 activity items from vercel/next.js"),
    ).toBeInTheDocument();
    expect(feedPayloads).toEqual([{ repo: "vercel/next.js", channelId: "ch-eng" }]);
  });
});
