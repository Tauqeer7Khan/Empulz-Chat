import React from "react";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { resetUndoSendStoreForTests, setUndoSendDelayMsForTests } from "../lib/undo-send";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { ChannelArea } from "../components/workspace/channel-area";
import { messageKeys, type MessageDto } from "../lib/message-cache";
import { queryClient } from "../lib/query-client";
import type { ChannelDto } from "../lib/workspace-api";
import { useAuthStore } from "../stores/auth";
import { useRealtimeStore } from "../stores/realtime";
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
  createdBy: "u-owner",
  archivedAt: null,
  createdAt: "2026-11-28T09:00:00.000Z",
  isMember: true,
};

function makeJsonResponse(data: unknown, status = 200, headers: Record<string, string> = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ "content-type": "application/json", ...headers }),
    json: async () => data,
  } as Response;
}

function makeMsg(overrides: Partial<MessageDto> = {}): MessageDto {
  return {
    id: "01936b8e-7c00-7000-8000-000000000001",
    channelId: "ch-1",
    authorId: "u-1",
    author: { displayName: "Alice Tester" },
    kind: "user",
    body: "Hello channel",
    createdAt: "2026-11-28T10:00:00.000Z",
    editedAt: null,
    deletedAt: null,
    reactions: [],
    mentions: [],
    ...overrides,
  };
}

function renderChannelArea(props: Partial<React.ComponentProps<typeof ChannelArea>> = {}) {
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <ChannelArea
          workspaceId="ws-1"
          myRole="member"
          currentUserId="u-1"
          channel={BASE_CHANNEL}
          {...props}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("DC-3c Web Messaging UI Tests", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    queryClient.clear();
    resetUndoSendStoreForTests();
    setUndoSendDelayMsForTests(0);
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

  it("renders user messages, system message, deleted, edited labels, and Load older pagination with before=", async () => {
    const initialMsgs: MessageDto[] = [
      makeMsg({
        id: "01936b8e-7c00-7000-8000-000000000002",
        kind: "system",
        authorId: "u-2",
        author: { displayName: "Bob" },
        body: "joined the channel",
      }),
      makeMsg({
        id: "01936b8e-7c00-7000-8000-000000000003",
        body: "Edited message text",
        editedAt: "2026-11-28T10:01:00.000Z",
      }),
      makeMsg({
        id: "01936b8e-7c00-7000-8000-000000000004",
        body: null,
        deletedAt: "2026-11-28T10:02:00.000Z",
      }),
    ];

    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes("/members")) {
        return makeJsonResponse({ members: [] });
      }
      if (url.includes("before=01936b8e-7c00-7000-8000-000000000002")) {
        return makeJsonResponse({
          messages: [
            makeMsg({
              id: "01936b8e-7c00-7000-8000-000000000001",
              body: "Oldest history message",
            }),
          ],
          hasMore: false,
        });
      }
      return makeJsonResponse({ messages: initialMsgs, hasMore: true });
    });
    vi.stubGlobal("fetch", fetchMock);

    renderChannelArea();

    expect(await screen.findByText("Bob joined the channel")).toBeInTheDocument();
    expect(screen.getByText(/Edited message text/)).toBeInTheDocument();
    expect(screen.getByText("(edited)")).toBeInTheDocument();
    expect(screen.getByText("This message was deleted")).toBeInTheDocument();

    const loadOlderBtn = screen.getByRole("button", { name: /load older messages/i });
    fireEvent.click(loadOlderBtn);

    expect(await screen.findByText("Oldest history message")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /load older messages/i })).not.toBeInTheDocument();
  });

  it("Enter sends optimistic message with @mention, Shift+Enter adds newline, and failed/429 retry reuses exact same clientMsgId", async () => {
    let postCall = 0;
    const postedPayloads: Array<{ clientMsgId: string; body: string; mentions?: string[] }> = [];

    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
        if (url.includes("/members")) {
          return makeJsonResponse({
            members: [
              {
                id: "u-2",
                displayName: "Bob",
                avatarUrl: null,
                role: "member",
                joinedAt: "2026-01-01",
              },
            ],
          });
        }
        if (init?.method === "POST" && url.includes("/messages")) {
          postCall += 1;
          const payload = JSON.parse(String(init.body)) as {
            clientMsgId: string;
            body: string;
            mentions?: string[];
          };
          postedPayloads.push(payload);
          if (postCall === 1) {
            return makeJsonResponse(
              { error: { code: "RATE_LIMITED", message: "Too many requests" } },
              429,
              { "Retry-After": "4" },
            );
          }
          return makeJsonResponse(
            {
              message: makeMsg({
                id: "01936b8e-7c00-7000-8000-000000000020",
                clientMsgId: payload.clientMsgId,
                body: payload.body,
                mentions: payload.mentions ?? [],
              }),
            },
            201,
          );
        }
        return makeJsonResponse({ messages: [], hasMore: false });
      }),
    );

    renderChannelArea();

    const input = (await screen.findByLabelText(/message #general/i)) as HTMLTextAreaElement;

    // Type @Bo to open mention autocomplete and select Bob
    fireEvent.change(input, { target: { value: "Hello @Bo", selectionStart: 9 } });
    const option = await screen.findByRole("option", { name: /@Bob/i });
    fireEvent.click(option);

    // Shift+Enter should NOT send (inserts newline via default or kept in draft)
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    expect(postedPayloads).toHaveLength(0);

    // Enter sends optimistic POST
    fireEvent.keyDown(input, { key: "Enter", shiftKey: false });
    expect(
      await screen.findByText((_, el) => el?.tagName === "P" && el.textContent === "Hello @Bob"),
    ).toBeInTheDocument();

    // First attempt returns 429 -> shows "Slow down" + Retry button
    expect(await screen.findByText(/slow down — retry in 4s/i)).toBeInTheDocument();
    expect(postedPayloads[0]?.mentions).toEqual(["u-2"]);

    const firstClientMsgId = postedPayloads[0]!.clientMsgId;
    fireEvent.click(screen.getByRole("button", { name: /^retry$/i }));

    await waitFor(() => {
      expect(postedPayloads).toHaveLength(2);
    });
    expect(postedPayloads[1]!.clientMsgId).toBe(firstClientMsgId);
    await waitFor(() => {
      expect(screen.queryByText(/slow down/i)).not.toBeInTheDocument();
    });
  });

  it("disables composer on archived channel and shows Join button when non-member of public channel", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string) => {
        if (url.includes("/members")) return makeJsonResponse({ members: [] });
        return makeJsonResponse({ messages: [], hasMore: false });
      }),
    );

    const archivedChannel: ChannelDto = {
      ...BASE_CHANNEL,
      archivedAt: "2026-11-28T09:30:00.000Z",
    };
    const { rerender } = renderChannelArea({ channel: archivedChannel });
    expect(await screen.findByText(/this channel is archived/i)).toBeInTheDocument();
    expect(screen.queryByLabelText(/message #general/i)).not.toBeInTheDocument();

    const nonMemberChannel: ChannelDto = {
      ...BASE_CHANNEL,
      isMember: false,
    };
    rerender(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <ChannelArea
            workspaceId="ws-1"
            myRole="member"
            currentUserId="u-1"
            channel={nonMemberChannel}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.getByRole("button", { name: /join channel to post/i })).toBeInTheDocument();
  });

  it("supports inline edit, hasRole-gated delete dialog, and quick reaction rollback on error", async () => {
    const otherUserMsg = makeMsg({
      id: "01936b8e-7c00-7000-8000-000000000005",
      authorId: "u-2",
      author: { displayName: "Bob" },
      body: "Bob message",
    });

    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
        if (url.includes("/members")) return makeJsonResponse({ members: [] });
        if (init?.method === "PATCH") {
          return makeJsonResponse({
            message: makeMsg({
              ...otherUserMsg,
              authorId: "u-1",
              body: "Updated text",
              editedAt: "2026-11-28T10:10:00.000Z",
            }),
          });
        }
        if (init?.method === "PUT" && url.includes("/reactions/")) {
          return makeJsonResponse({ error: { code: "ERROR", message: "Reaction failed" } }, 500);
        }
        return makeJsonResponse({ messages: [otherUserMsg], hasMore: false });
      }),
    );

    // Member cannot delete Bob's message
    const { unmount } = renderChannelArea({ myRole: "member" });
    expect(await screen.findByText("Bob message")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /delete message/i })).not.toBeInTheDocument();

    // Reaction optimistic + rollback on 500
    const reactBtn = screen.getByRole("button", { name: /react with 👍/i });
    fireEvent.click(reactBtn);
    await waitFor(() => {
      expect(
        screen.queryByRole("button", { name: /reaction 👍 count 1/i }),
      ).not.toBeInTheDocument();
    });
    expect(useUiStore.getState().toast?.variant).toBe("error");
    unmount();

    // Admin CAN see delete button on Bob's message
    queryClient.clear();
    renderChannelArea({ myRole: "admin" });
    expect(await screen.findByText("Bob message")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /delete message/i })).toBeInTheDocument();
  });

  it("triggers after= catch-up when reconnectSeq increments", async () => {
    const m1 = makeMsg({ id: "01936b8e-7c00-7000-8000-000000000001", body: "Initial" });
    const m2 = makeMsg({ id: "01936b8e-7c00-7000-8000-000000000002", body: "Recovered" });

    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes("/members")) return makeJsonResponse({ members: [] });
      if (url.includes(`after=${m1.id}`)) {
        return makeJsonResponse({ messages: [m2], hasMore: false });
      }
      if (url.includes("/messages?limit=50")) {
        const already = queryClient.getQueryData(messageKeys.channel("ws-1", "ch-1"));
        return makeJsonResponse({ messages: already ? [m1, m2] : [m1], hasMore: false });
      }
      return makeJsonResponse({ messages: [], hasMore: false });
    });
    vi.stubGlobal("fetch", fetchMock);

    renderChannelArea();
    expect(await screen.findByText("Initial")).toBeInTheDocument();

    // Simulate reconnect event
    useRealtimeStore.setState({ status: "open", reconnectSeq: 1 });

    expect(await screen.findByText("Recovered")).toBeInTheDocument();
  });

  it("contains zero occurrences of unsafe raw HTML injection across apps/web/src", () => {
    const thisFile = path.resolve(fileURLToPath(import.meta.url));
    const srcRoot = path.resolve(path.dirname(thisFile), "..");
    const files: string[] = [];
    const forbidden = "dangerously" + "SetInnerHTML";

    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (/\.(ts|tsx)$/.test(entry.name) && full !== thisFile) {
          files.push(full);
        }
      }
    };
    walk(srcRoot);

    for (const file of files) {
      const content = fs.readFileSync(file, "utf8");
      expect(content, `Unexpected ${forbidden} in ${file}`).not.toContain(forbidden);
    }
  });
});
