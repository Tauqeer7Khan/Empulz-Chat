import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router";
import type { ChannelDto } from "../lib/workspace-api";
import { queryClient } from "../lib/query-client";
import { workspaceKeys } from "../lib/workspace-api";
import { useAuthStore } from "../stores/auth";
import { useUiStore } from "../stores/ui";
import {
  clearActiveChannelContext,
  handleRealtimeFrame,
  setActiveChannelContext,
  setRealtimeNavigator,
} from "../stores/realtime";
import { ChannelSidebar } from "../components/workspace/channel-sidebar";

function LocationTracker({ onLocation }: { onLocation: (path: string) => void }) {
  const loc = useLocation();
  const navigate = useNavigate();
  React.useEffect(() => {
    setRealtimeNavigator(navigate);
    return () => setRealtimeNavigator(null);
  }, [navigate]);
  React.useEffect(() => {
    onLocation(loc.pathname);
  }, [loc.pathname, onLocation]);
  return null;
}

describe("Real-Time Permission Eviction & Live Access Control UI Tests", () => {
  const workspaceId = "00000000-0000-4000-8000-000000000001";
  const generalId = "00000000-0000-4000-8000-000000000010";
  const secretId = "00000000-0000-4000-8000-000000000020";

  const baseChannels: ChannelDto[] = [
    {
      id: generalId,
      workspaceId,
      type: "public",
      name: "general",
      topic: null,
      description: null,
      isDefault: true,
      createdBy: "u1",
      archivedAt: null,
      createdAt: "2026-01-01T00:00:00Z",
      lastMessageId: null,
      lastMessageAt: null,
      lastReadMessageId: null,
      hasUnread: false,
      mentionCount: 0,
      isMember: true,
    },
    {
      id: secretId,
      workspaceId,
      type: "private",
      name: "secret-ops",
      topic: null,
      description: null,
      isDefault: false,
      createdBy: "u1",
      archivedAt: null,
      createdAt: "2026-01-01T00:00:00Z",
      lastMessageId: null,
      lastMessageAt: null,
      lastReadMessageId: null,
      hasUnread: false,
      mentionCount: 0,
      isMember: true,
    },
  ];

  beforeEach(() => {
    vi.restoreAllMocks();
    queryClient.clear();
    clearActiveChannelContext(secretId);
    useAuthStore.setState({
      status: "authed",
      user: {
        id: "u2",
        email: "member@example.com",
        displayName: "Member",
        avatarUrl: null,
        emailVerified: true,
      },
      accessToken: "tok",
    });
    useUiStore.setState({ toast: null, sidebarOpen: true });
    queryClient.setQueryData(workspaceKeys.channels(workspaceId), baseChannels);
  });

  it("a) redirects from revoked channel to default channel with toast on channel.access_updated { allowed: false }", () => {
    let latestPath = "";
    setActiveChannelContext(workspaceId, secretId);

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[`/w/${workspaceId}/c/${secretId}`]}>
          <LocationTracker onLocation={(p) => (latestPath = p)} />
          <Routes>
            <Route path="/w/:workspaceId/c/:channelId" element={<div>Channel View</div>} />
            <Route path="/" element={<div>Workspace List</div>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(latestPath).toBe(`/w/${workspaceId}/c/${secretId}`);

    act(() => {
      handleRealtimeFrame({
        type: "channel.access_updated",
        workspaceId,
        channelId: secretId,
        allowed: false,
      });
    });

    expect(latestPath).toBe(`/w/${workspaceId}/c/${generalId}`);
    expect(useUiStore.getState().toast?.message).toBe("Your access to this channel was removed.");
  });

  it("b) removes revoked channel from sidebar list on channel.access_updated { allowed: false }", async () => {
    function SidebarWrapper() {
      const { data = [] } = useQuery<ChannelDto[]>({
        queryKey: workspaceKeys.channels(workspaceId),
        queryFn: async () => baseChannels,
        enabled: false,
      });
      return (
        <ChannelSidebar
          workspace={{
            id: workspaceId,
            name: "Acme",
            slug: "acme",
            role: "member",
            createdAt: "2026-01-01T00:00:00Z",
          }}
          channels={data}
          activeChannelId={generalId}
          isLoading={false}
        />
      );
    }

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[`/w/${workspaceId}/c/${generalId}`]}>
          <SidebarWrapper />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(screen.getByText("secret-ops")).toBeInTheDocument();

    act(() => {
      handleRealtimeFrame({
        type: "channel.access_updated",
        workspaceId,
        channelId: secretId,
        allowed: false,
      });
    });

    await waitFor(() => {
      expect(screen.queryByText("secret-ops")).not.toBeInTheDocument();
    });
    expect(screen.getByText("general")).toBeInTheDocument();
  });

  it("c) redirects to workspace list with toast on workspace-level member.evicted", () => {
    let latestPath = "";
    setActiveChannelContext(workspaceId, generalId);

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[`/w/${workspaceId}/c/${generalId}`]}>
          <LocationTracker onLocation={(p) => (latestPath = p)} />
          <Routes>
            <Route path="/w/:workspaceId/c/:channelId" element={<div>Channel View</div>} />
            <Route path="/" element={<div>Workspace Selector</div>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    act(() => {
      handleRealtimeFrame({
        type: "member.evicted",
        workspaceId,
        reason: "kicked",
      });
    });

    expect(latestPath).toBe("/");
    expect(useUiStore.getState().toast?.message).toBe("You were removed from this workspace.");
  });
});
