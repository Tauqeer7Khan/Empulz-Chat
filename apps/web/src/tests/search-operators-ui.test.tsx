import React from "react";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, waitFor, fireEvent, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { WorkspaceShell } from "../views/workspace-shell";
import { queryClient } from "../lib/query-client";
import { useAuthStore } from "../stores/auth";
import { useRealtimeStore } from "../stores/realtime";
import { useUiStore } from "../stores/ui";

const USER_ALICE = {
  id: "u-1",
  email: "alice@acme.test",
  displayName: "Alice Chen",
  avatarUrl: null,
};

function makeJsonResponse(data: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ "content-type": "application/json" }),
    json: async () => data,
  } as Response;
}

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="location-probe">{loc.pathname}</div>;
}

describe("Phase 7.2 Advanced Search Operators & Jump Highlight UI Tests", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    queryClient.clear();
    useAuthStore.setState({
      status: "authed",
      user: USER_ALICE,
      accessToken: "mem-token",
    });
    useUiStore.setState({
      sidebarOpen: true,
      drawerOpen: false,
      pinsOpen: false,
      activeThreadParentId: null,
      searchOpen: false,
      highlightedMessageId: null,
      toast: null,
      pendingInviteToken: null,
    });
    useRealtimeStore.setState({
      status: "open",
      reconnectSeq: 0,
      presenceByWorkspace: { "ws-1": { "u-2": true } },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("inserts operator chips, renders dynamic autocomplete for in:/from:/has:, manages active filter pills, and jumps with highlight", async () => {
    const searchCalls: string[] = [];
    const scrollIntoViewMock = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoViewMock;

    const engMessages = [
      {
        id: "msg-jump-1",
        channelId: "ch-eng",
        authorId: "u-2",
        clientMsgId: "c-1",
        kind: "user",
        author: { displayName: "Bob Martinez" },
        body: "Architecture deploy guide https://docs.empulz.chat/deploy",
        parentId: null,
        replyCount: 0,
        lastReplyAt: null,
        pinnedAt: null,
        pinnedBy: null,
        pinnedByName: null,
        editedAt: null,
        deletedAt: null,
        createdAt: "2026-11-30T01:00:00.000Z",
        reactions: [],
        mentions: [],
        attachments: [
          {
            id: "att-1",
            fileName: "deploy.pdf",
            fileSize: 1024,
            mimeType: "application/pdf",
            url: "/api/v1/storage/files/deploy.pdf",
            createdAt: "2026-11-30T01:00:00.000Z",
          },
        ],
      },
    ];

    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string) => {
        if (url === "/api/v1/workspaces") {
          return makeJsonResponse({
            workspaces: [{ id: "ws-1", name: "Acme Labs", slug: "acme-labs", role: "owner" }],
          });
        }
        if (url === "/api/v1/workspaces/ws-1/channels") {
          return makeJsonResponse({
            channels: [
              {
                id: "ch-gen",
                workspaceId: "ws-1",
                type: "public",
                name: "general",
                topic: "General",
                createdBy: "u-1",
                archivedAt: null,
                createdAt: "2026-11-28T09:00:00.000Z",
                isMember: true,
                hasUnread: false,
                mentionCount: 0,
              },
              {
                id: "ch-eng",
                workspaceId: "ws-1",
                type: "public",
                name: "engineering",
                topic: "Engineering",
                createdBy: "u-1",
                archivedAt: null,
                createdAt: "2026-11-28T09:05:00.000Z",
                isMember: true,
                hasUnread: false,
                mentionCount: 0,
              },
            ],
          });
        }
        if (url === "/api/v1/workspaces/ws-1/members") {
          return makeJsonResponse({
            members: [
              {
                id: "u-1",
                displayName: "Alice Chen",
                email: "alice@acme.test",
                avatarUrl: null,
                role: "owner",
                joinedAt: "2026-11-28T09:00:00.000Z",
              },
              {
                id: "u-2",
                displayName: "Bob",
                email: "bob@acme.test",
                avatarUrl: null,
                role: "admin",
                joinedAt: "2026-11-28T09:05:00.000Z",
              },
            ],
          });
        }
        if (url === "/api/v1/workspaces/ws-1/presence") {
          return makeJsonResponse({ online: ["u-2"] });
        }
        if (url.startsWith("/api/v1/workspaces/ws-1/messages/search")) {
          searchCalls.push(url);
          return makeJsonResponse({
            data: {
              items: [
                {
                  id: "msg-jump-1",
                  channelId: "ch-eng",
                  channelName: "engineering",
                  channelType: "public",
                  author: { id: "u-2", displayName: "Bob", avatarUrl: null },
                  body: "Architecture deploy guide https://docs.empulz.chat/deploy",
                  createdAt: "2026-11-30T01:00:00.000Z",
                  editedAt: null,
                  attachments: [
                    {
                      id: "att-1",
                      fileName: "deploy.pdf",
                      fileSize: 1024,
                      mimeType: "application/pdf",
                      url: "/api/v1/storage/files/deploy.pdf",
                      createdAt: "2026-11-30T01:00:00.000Z",
                    },
                  ],
                },
              ],
              nextCursor: null,
            },
          });
        }
        if (url.includes("/channels/ch-eng/messages")) {
          return makeJsonResponse({ messages: engMessages, hasMore: false });
        }
        if (url.includes("/messages")) {
          return makeJsonResponse({ messages: [], hasMore: false });
        }
        return makeJsonResponse({}, 404);
      }),
    );

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/w/ws-1/c/ch-gen"]}>
          <Routes>
            <Route
              path="/w/:workspaceId/c/:channelId"
              element={
                <>
                  <WorkspaceShell />
                  <LocationProbe />
                </>
              }
            />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByTestId("open-search-button"));
    const searchInput = await screen.findByTestId("message-search-input");

    // 1. Clicking in:# chip inserts operator and shows joined channel dropdown
    fireEvent.click(screen.getByTestId("operator-chip-in:#"));
    expect(searchInput).toHaveValue("in:#");
    const suggestions = await screen.findByTestId("search-operator-suggestions");
    expect(suggestions).toHaveTextContent("#general");
    expect(suggestions).toHaveTextContent("#engineering");

    // Select #engineering from autocomplete
    fireEvent.click(within(suggestions).getByRole("option", { name: /#engineering/i }));
    expect(searchInput).toHaveValue("in:#engineering ");
    expect(screen.getByTestId("active-filter-tag-in")).toHaveTextContent("in: #engineering");

    // 2. Typing from: shows member dropdown and selects Bob
    fireEvent.change(searchInput, { target: { value: "in:#engineering from:" } });
    const memberSuggestions = await screen.findByTestId("search-operator-suggestions");
    expect(memberSuggestions).toHaveTextContent("@Bob");
    fireEvent.click(within(memberSuggestions).getByRole("option", { name: /@Bob/i }));
    expect(searchInput).toHaveValue("in:#engineering from:@Bob ");
    expect(screen.getByTestId("active-filter-tag-from")).toHaveTextContent("from: @Bob");

    // 3. Clicking has:file chip appends operator and runs search
    fireEvent.click(screen.getByTestId("operator-chip-has:file"));
    expect(searchInput).toHaveValue("in:#engineering from:@Bob has:file ");
    expect(screen.getByTestId("active-filter-tag-has")).toHaveTextContent("has: file");

    // Result card shows attachment badge, link badge, and Jump to message
    const resultCard = await screen.findByTestId("search-result-msg-jump-1");
    expect(resultCard).toHaveTextContent("📎 1 file");
    expect(resultCard).toHaveTextContent("🔗 1 link");
    expect(resultCard).toHaveTextContent("Jump to message");

    // Remove active filter pill works cleanly
    fireEvent.click(screen.getByRole("button", { name: /remove has filter/i }));
    expect(screen.queryByTestId("active-filter-tag-has")).not.toBeInTheDocument();

    // 4. Jump to message navigates to /w/ws-1/c/ch-eng and triggers .flash-jump-highlight
    fireEvent.click(await screen.findByTestId("search-result-msg-jump-1"));
    await waitFor(() => {
      expect(screen.getByTestId("location-probe")).toHaveTextContent("/w/ws-1/c/ch-eng");
      expect(screen.queryByTestId("message-search-input")).not.toBeInTheDocument();
    });

    await waitFor(() => {
      const targetMsg = document.querySelector('[data-message-id="msg-jump-1"]');
      expect(targetMsg).not.toBeNull();
      expect(targetMsg!.className).toContain("flash-jump-highlight");
      expect(scrollIntoViewMock).toHaveBeenCalled();
    });
    expect(useUiStore.getState().highlightedMessageId).toBe("msg-jump-1");
    expect(searchCalls.length).toBeGreaterThanOrEqual(1);
  });
});
