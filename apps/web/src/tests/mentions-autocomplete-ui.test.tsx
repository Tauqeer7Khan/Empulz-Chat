import React from "react";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, waitFor, fireEvent, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { WorkspaceShell } from "../views/workspace-shell";
import { queryClient } from "../lib/query-client";
import type { MessageDto } from "../lib/message-cache";
import type { ChannelDto, WorkspaceDto } from "../lib/workspace-api";
import { useAuthStore } from "../stores/auth";
import { useUiStore } from "../stores/ui";

const USER_ALICE = {
  id: "u-alice",
  email: "alice@example.com",
  displayName: "Alice Tester",
  avatarUrl: null,
};

const USER_BOB = {
  id: "u-bob",
  email: "bob@example.com",
  displayName: "Bob Builder",
  avatarUrl: null,
};

const WS_ID = "01936b8e-7c00-7000-8000-000000000010";
const CH_ID = "01936b8e-7c00-7000-8000-000000000020";

function makeJsonResponse(data: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ "content-type": "application/json" }),
    json: async () => data,
  } as Response;
}

const WORKSPACE_FIXTURE: WorkspaceDto = {
  id: WS_ID,
  slug: "acme",
  name: "Acme Labs",
  role: "admin",
  createdAt: "2026-11-01T00:00:00.000Z",
};

const CHANNEL_FIXTURE: ChannelDto = {
  id: CH_ID,
  workspaceId: WS_ID,
  type: "public",
  name: "general",
  topic: "General discussion",
  createdBy: USER_ALICE.id,
  archivedAt: null,
  createdAt: "2026-11-01T00:00:00.000Z",
  isMember: true,
  hasUnread: false,
  mentionCount: 0,
  lastMessageId: null,
  lastMessageAt: null,
  lastReadMessageId: null,
};

const INITIAL_MESSAGES: MessageDto[] = [
  {
    id: "01936b8e-7c00-7000-8000-000000000101",
    channelId: CH_ID,
    authorId: USER_BOB.id,
    author: { displayName: USER_BOB.displayName },
    kind: "user",
    body: "Heads up @channel — cc @Alice Tester and @Bob Builder",
    createdAt: "2026-11-29T07:00:00.000Z",
    editedAt: null,
    deletedAt: null,
    reactions: [],
    mentions: [USER_ALICE.id, USER_BOB.id],
    specialMentions: ["channel"],
    attachments: [],
    unfurls: [],
  },
];

function renderShell() {
  return render(
    <MemoryRouter initialEntries={[`/w/${WS_ID}/c/${CH_ID}`]}>
      <QueryClientProvider client={queryClient}>
        <Routes>
          <Route path="/w/:workspaceId/c/:channelId" element={<WorkspaceShell />} />
        </Routes>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

describe("Phase 3.3 Mentions Autocomplete & Navigation Web UI Tests", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    queryClient.clear();
    useAuthStore.setState({ status: "authed", user: USER_ALICE, accessToken: "token" });
    useUiStore.setState({
      sidebarOpen: true,
      drawerOpen: false,
      pinsOpen: false,
      activeThreadParentId: null,
      searchOpen: false,
      toast: null,
      pendingInviteToken: null,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubDefaultFetch() {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
        const u = String(url);
        if (u === "/api/v1/workspaces") {
          return makeJsonResponse({ workspaces: [WORKSPACE_FIXTURE] });
        }
        if (u === `/api/v1/workspaces/${WS_ID}/channels`) {
          return makeJsonResponse({ channels: [CHANNEL_FIXTURE] });
        }
        if (u === `/api/v1/workspaces/${WS_ID}/members`) {
          return makeJsonResponse({
            members: [
              {
                id: USER_ALICE.id,
                displayName: USER_ALICE.displayName,
                avatarUrl: null,
                role: "admin",
                joinedAt: "2026-11-01",
                customStatusEmoji: "🚀",
                customStatusText: "Deploying releases",
              },
              {
                id: USER_BOB.id,
                displayName: USER_BOB.displayName,
                avatarUrl: null,
                role: "member",
                joinedAt: "2026-11-01",
                customStatusEmoji: "🛠️",
                customStatusText: "Fixing pipelines",
              },
            ],
          });
        }
        if (u === `/api/v1/workspaces/${WS_ID}/presence`) {
          return makeJsonResponse({ online: [USER_BOB.id] });
        }
        if (u === `/api/v1/workspaces/${WS_ID}/channels/${CH_ID}/pins`) {
          return makeJsonResponse({ pinnedMessages: [] });
        }
        if (u.includes(`/channels/${CH_ID}/messages`) && (!init?.method || init.method === "GET")) {
          return makeJsonResponse({
            messages: INITIAL_MESSAGES,
            hasMore: false,
          });
        }
        return makeJsonResponse({});
      }),
    );
  }

  it("opens @ mention autocomplete with @channel, @here, online presence dots, supports ArrowDown+Enter, highlights broadcast pills, and opens profile popover", async () => {
    stubDefaultFetch();
    renderShell();

    // Wait for composer and existing message with @channel pill
    const composer = await screen.findByLabelText("Message #general");
    const broadcastPill = await screen.findByTestId("broadcast-mention-pill");
    expect(broadcastPill).toHaveTextContent("@channel");

    // Current user @Alice Tester highlight vs @Bob Builder mention button
    const aliceMentionBtn = screen.getByRole("button", { name: "@Alice Tester" });
    const bobMentionBtn = screen.getByRole("button", { name: "@Bob Builder" });
    expect(aliceMentionBtn.className).toContain("bg-primary/20");
    expect(bobMentionBtn.className).not.toContain("bg-primary/20");

    // Click @Bob Builder mention -> opens profile dialog with role, online dot & custom status
    fireEvent.click(bobMentionBtn);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Bob Builder")).toBeInTheDocument();
    expect(within(dialog).getByText("Online")).toBeInTheDocument();
    expect(within(dialog).getByText("member")).toBeInTheDocument();
    expect(within(dialog).getByText("Fixing pipelines")).toBeInTheDocument();

    // Close dialog via Escape
    fireEvent.keyDown(dialog, { key: "Escape" });

    // Type "@" in composer to open mentions listbox
    fireEvent.change(composer, { target: { value: "@", selectionStart: 1 } });

    const listbox = await screen.findByRole("listbox", { name: "Mention members" });
    const options = within(listbox).getAllByRole("option");
    expect(options.length).toBeGreaterThanOrEqual(4); // @channel, @here, Alice Tester, Bob Builder

    expect(within(listbox).getByText("@channel")).toBeInTheDocument();
    expect(within(listbox).getByText("Notify everyone in this channel")).toBeInTheDocument();
    expect(within(listbox).getByText("@here")).toBeInTheDocument();
    expect(within(listbox).getByText("Notify active members in this channel")).toBeInTheDocument();
    // Online presence indicator rendered inside member options
    expect(within(listbox).getAllByRole("img", { name: "Online" }).length).toBeGreaterThanOrEqual(
      1,
    );

    // ArrowDown twice moves selection from index 0 (@channel) -> index 1 (@here) -> index 2 (Alice Tester), then Tab inserts
    fireEvent.keyDown(composer, { key: "ArrowDown" });
    fireEvent.keyDown(composer, { key: "ArrowDown" });
    fireEvent.keyDown(composer, { key: "Tab" });

    await waitFor(() => {
      expect((composer as HTMLTextAreaElement).value).toBe("@Alice Tester ");
    });

    // Type "@ch" -> filters to @channel and Enter inserts "@channel "
    fireEvent.change(composer, { target: { value: "@ch", selectionStart: 3 } });
    const filteredListbox = await screen.findByRole("listbox", { name: "Mention members" });
    expect(within(filteredListbox).getByText("@channel")).toBeInTheDocument();
    expect(within(filteredListbox).queryByText("@here")).not.toBeInTheDocument();

    fireEvent.keyDown(composer, { key: "Enter" });
    await waitFor(() => {
      expect((composer as HTMLTextAreaElement).value).toBe("@channel ");
    });
  });
});
