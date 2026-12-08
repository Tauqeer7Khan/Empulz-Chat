import React from "react";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { ChannelArea } from "../components/workspace/channel-area";
import { queryClient } from "../lib/query-client";
import { workspaceKeys, type ChannelDto } from "../lib/workspace-api";
import { messageKeys } from "../lib/message-cache";
import { useAuthStore } from "../stores/auth";
import { handleRealtimeFrame } from "../stores/realtime";
import { useUiStore } from "../stores/ui";

const USER_ADMIN = {
  id: "u-admin",
  email: "admin@example.com",
  displayName: "Admin User",
  avatarUrl: null,
};
const USER_MEMBER = {
  id: "u-member",
  email: "member@example.com",
  displayName: "Member User",
  avatarUrl: null,
};
const WS_ID = "ws-lifecycle-test";

function makeChannel(overrides: Partial<ChannelDto> = {}): ChannelDto {
  return {
    id: "ch-1",
    workspaceId: WS_ID,
    type: "public",
    name: "announcements",
    topic: "Team updates",
    description: null,
    createdBy: USER_ADMIN.id,
    archivedAt: null,
    archivedBy: null,
    createdAt: new Date().toISOString(),
    isMember: true,
    hasUnread: false,
    mentionCount: 0,
    lastMessageId: null,
    lastMessageAt: null,
    lastReadMessageId: null,
    ...overrides,
  } as unknown as ChannelDto;
}

function makeJsonResponse(data: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ "content-type": "application/json" }),
    json: async () => data,
  } as Response;
}

function renderChannelArea(
  channel: ChannelDto,
  userId = USER_ADMIN.id,
  myRole: "owner" | "admin" | "member" = "admin",
) {
  return render(
    <MemoryRouter>
      <QueryClientProvider client={queryClient}>
        <ChannelArea workspaceId={WS_ID} myRole={myRole} currentUserId={userId} channel={channel} />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

describe("Channel Lifecycle UI Tests (Phase 2.2)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    queryClient.clear();
    useAuthStore.setState({ status: "authed", user: USER_ADMIN, accessToken: "token" });
    useUiStore.setState({
      sidebarOpen: true,
      drawerOpen: false,
      toast: null,
      pendingInviteToken: null,
    });

    // Default fetch: messages endpoint returns empty list
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string) => {
        if (String(url).includes("/messages")) {
          return makeJsonResponse({ messages: [], hasMore: false });
        }
        if (String(url).includes("/members") && !String(url).includes("/channels")) {
          return makeJsonResponse({ members: [] });
        }
        return makeJsonResponse({});
      }),
    );

    // Seed channel data in react-query
    queryClient.setQueryData(workspaceKeys.members(WS_ID), []);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders channel topic text", async () => {
    const channel = makeChannel({ topic: "Important announcements" });
    renderChannelArea(channel);
    expect(await screen.findByTestId("channel-topic-text")).toHaveTextContent(
      "Important announcements",
    );
  });

  it("shows 'Add a topic' placeholder when topic is empty and user is a member", async () => {
    const channel = makeChannel({ topic: null, isMember: true });
    renderChannelArea(channel);
    expect(await screen.findByTestId("channel-topic-text")).toHaveTextContent("Add a topic");
  });

  it("shows 'No topic set' when topic is empty and user is NOT a member", async () => {
    const channel = makeChannel({ topic: null, isMember: false });
    renderChannelArea(channel, USER_MEMBER.id, "member");
    // non-member: canEditTopic = false
    expect(await screen.findByTestId("channel-topic-text")).toHaveTextContent("No topic set");
  });

  it("shows Edit Topic option in settings menu for channel member", async () => {
    const channel = makeChannel({ isMember: true, topic: "Current topic" });
    renderChannelArea(channel, USER_MEMBER.id, "member");
    // channel.isMember = true → canEditTopic = true → Edit Topic is in settings menu
    fireEvent.click(await screen.findByTestId("channel-settings-menu-button"));
    expect(await screen.findByRole("menuitem", { name: "Edit Topic" })).toBeInTheDocument();
  });

  it("hides Edit Topic option in settings menu for non-member non-manager", async () => {
    const channel = makeChannel({ isMember: false });
    renderChannelArea(channel, USER_MEMBER.id, "member");
    fireEvent.click(await screen.findByTestId("channel-settings-menu-button"));
    await waitFor(() => {
      expect(screen.queryByRole("menuitem", { name: "Edit Topic" })).not.toBeInTheDocument();
    });
  });

  it("shows Archived badge when channel is archived", async () => {
    const channel = makeChannel({ archivedAt: new Date().toISOString() });
    renderChannelArea(channel);
    expect(await screen.findByText("Archived")).toBeInTheDocument();
  });

  it("admin sees Archive/Unarchive button in header for non-general channel", async () => {
    const channel = makeChannel({ archivedAt: null });
    renderChannelArea(channel, USER_ADMIN.id, "admin");
    fireEvent.click(await screen.findByTestId("channel-settings-menu-button"));
    // canArchive = true for admin on non-DM, non-general channel
    expect(await screen.findByRole("menuitem", { name: /archive channel/i })).toBeInTheDocument();
  });

  it("admin sees Unarchive button when channel is archived", async () => {
    const channel = makeChannel({ archivedAt: new Date().toISOString() });
    renderChannelArea(channel, USER_ADMIN.id, "admin");
    fireEvent.click(await screen.findByTestId("channel-settings-menu-button"));
    expect(
      await screen.findByRole("menuitem", { name: /^unarchive channel$/i }),
    ).toBeInTheDocument();
  });

  it("non-admin member does NOT see Archive button", async () => {
    const channel = makeChannel({ archivedAt: null, createdBy: USER_ADMIN.id });
    renderChannelArea(channel, USER_MEMBER.id, "member");
    fireEvent.click(await screen.findByTestId("channel-settings-menu-button"));
    await waitFor(() => {
      expect(screen.queryByRole("menuitem", { name: /archive channel/i })).not.toBeInTheDocument();
    });
  });

  it("clicking archive button opens confirm dialog", async () => {
    const channel = makeChannel({ archivedAt: null });
    renderChannelArea(channel, USER_ADMIN.id, "admin");

    fireEvent.click(await screen.findByTestId("channel-settings-menu-button"));
    const archiveBtn = await screen.findByRole("menuitem", { name: /^archive channel$/i });
    fireEvent.click(archiveBtn);

    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText(/archive #announcements/i)).toBeInTheDocument();
  });

  it("message composer shows archived banner when channel is archived", async () => {
    const channel = makeChannel({ archivedAt: new Date().toISOString(), isMember: true });
    renderChannelArea(channel, USER_ADMIN.id, "admin");
    // MessageComposer shows the archived banner text
    expect(await screen.findByText(/this channel is archived/i)).toBeInTheDocument();
  });

  it("message composer shows Unarchive button in banner for admin and hides for non-admin", async () => {
    const channel = makeChannel({ archivedAt: new Date().toISOString(), isMember: true });
    const { unmount } = renderChannelArea(channel, USER_ADMIN.id, "admin");
    expect(await screen.findByRole("button", { name: /^unarchive channel$/i })).toBeInTheDocument();
    unmount();

    renderChannelArea(channel, USER_MEMBER.id, "member");
    expect(await screen.findByText(/this channel is archived/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /unarchive/i })).not.toBeInTheDocument();
  });

  it("settings menu button is visible for non-DM channels", async () => {
    const channel = makeChannel();
    renderChannelArea(channel);
    expect(await screen.findByTestId("channel-settings-menu-button")).toBeInTheDocument();
  });

  it("settings menu opens on click and shows options", async () => {
    const channel = makeChannel({ isMember: true });
    renderChannelArea(channel, USER_ADMIN.id, "admin");

    const settingsBtn = await screen.findByTestId("channel-settings-menu-button");
    fireEvent.click(settingsBtn);

    expect(await screen.findByRole("menu")).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /edit topic/i })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /archive channel/i })).toBeInTheDocument();
  });

  it("channel.updated and channel.archived WS frames update React Query cache", async () => {
    const channel = makeChannel({ topic: "Old topic" });
    queryClient.setQueryData(workspaceKeys.channels(WS_ID), [channel]);
    queryClient.setQueryData(workspaceKeys.channelDetail(WS_ID, channel.id), { channel });
    queryClient.setQueryData(messageKeys.channel(WS_ID, channel.id), {
      messages: [],
      hasMore: false,
    });

    renderChannelArea(channel);
    expect(await screen.findByTestId("channel-topic-text")).toHaveTextContent("Old topic");

    handleRealtimeFrame({
      v: 1,
      type: "channel.updated",
      workspaceId: WS_ID,
      channelId: channel.id,
      data: { channel: { topic: "New WS topic" } },
    });

    const cachedAfterUpdate = queryClient.getQueryData<ChannelDto[]>(workspaceKeys.channels(WS_ID));
    expect(cachedAfterUpdate?.[0]).toMatchObject({ topic: "New WS topic" });

    const archivedAt = new Date().toISOString();
    handleRealtimeFrame({
      v: 1,
      type: "channel.archived",
      workspaceId: WS_ID,
      channelId: channel.id,
      data: { archivedAt, archivedBy: USER_ADMIN.id },
    });

    const cachedAfterArchive = queryClient.getQueryData<ChannelDto[]>(
      workspaceKeys.channels(WS_ID),
    );
    expect(cachedAfterArchive?.[0]).toMatchObject({ archivedAt, archivedBy: USER_ADMIN.id });
  });
});
