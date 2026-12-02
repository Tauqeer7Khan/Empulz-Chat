import React from "react";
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
    body: "Initial message",
    createdAt: "2026-11-28T10:00:00.000Z",
    editedAt: null,
    deletedAt: null,
    reactions: [],
    mentions: [],
    attachments: [],
    unfurls: [],
    ...overrides,
  };
}

function renderChannelArea(channel = BASE_CHANNEL) {
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <ChannelArea
          workspaceId="ws-1"
          channel={channel}
          myRole="member"
          currentUserId={USER_1.id}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("DC-S4b File & Image Attachments Web UI Tests", () => {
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
    useRealtimeStore.setState({
      status: "open",
      reconnectSeq: 0,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("uploads an image and PDF via presign -> PUT -> complete, submits attachmentIds, and renders gallery/lightbox + file card", async () => {
    const initialMsg = makeMessage();
    queryClient.setQueryData(messageKeys.channel("ws-1", "ch-1"), {
      messages: [initialMsg],
      hasMore: false,
    });

    const uploadCalls: Array<{ url: string; method?: string; contentType?: string }> = [];
    let postedPayload: Record<string, unknown> | null = null;

    const fetchMock = vi
      .fn()
      .mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        const method = init?.method ?? "GET";

        if (url.endsWith("/workspaces/ws-1/members")) {
          return makeJsonResponse({
            members: [{ id: USER_1.id, displayName: USER_1.displayName }],
          });
        }
        if (url.includes("/workspaces/ws-1/channels/ch-1/messages?")) {
          return makeJsonResponse({ messages: [initialMsg], hasMore: false });
        }
        if (url.endsWith("/workspaces/ws-1/channels/ch-1/read")) {
          return makeJsonResponse({ marked: true });
        }

        if (url.endsWith("/workspaces/ws-1/attachments/presign") && method === "POST") {
          const body = JSON.parse(String(init?.body ?? "{}")) as { fileName: string };
          const isImg = body.fileName.endsWith(".png");
          return makeJsonResponse(
            {
              data: {
                uploadUrl: isImg
                  ? "/api/v1/storage/upload/tok-img"
                  : "/api/v1/storage/upload/tok-pdf",
                attachmentId: isImg ? "att-img-1" : "att-pdf-1",
                storageKey: isImg ? "ws-1--1--diagram.png" : "ws-1--2--specs.pdf",
              },
            },
            201,
          );
        }

        if (url.startsWith("/api/v1/storage/upload/") && method === "PUT") {
          const headers = new Headers(init?.headers as HeadersInit | undefined);
          uploadCalls.push({
            url,
            method,
            contentType: headers.get("Content-Type") ?? undefined,
          });
          return makeJsonResponse({ data: { uploaded: true, bytesWritten: 16 } }, 200);
        }

        if (url.endsWith("/workspaces/ws-1/attachments/att-img-1/complete") && method === "POST") {
          return makeJsonResponse({
            data: {
              attachment: {
                id: "att-img-1",
                fileName: "diagram.png",
                fileSize: 2048,
                mimeType: "image/png",
                url: "/api/v1/storage/files/ws-1--1--diagram.png",
                createdAt: "2026-11-28T10:05:00.000Z",
              },
            },
          });
        }

        if (url.endsWith("/workspaces/ws-1/attachments/att-pdf-1/complete") && method === "POST") {
          return makeJsonResponse({
            data: {
              attachment: {
                id: "att-pdf-1",
                fileName: "specs.pdf",
                fileSize: 4096,
                mimeType: "application/pdf",
                url: "/api/v1/storage/files/ws-1--2--specs.pdf",
                createdAt: "2026-11-28T10:05:00.000Z",
              },
            },
          });
        }

        if (url.endsWith("/workspaces/ws-1/channels/ch-1/messages") && method === "POST") {
          postedPayload = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
          return makeJsonResponse(
            {
              message: makeMessage({
                id: "01936b8e-7c00-7000-8000-000000000002",
                clientMsgId: String(postedPayload.clientMsgId),
                body: String(postedPayload.body),
                createdAt: "2026-11-28T10:06:00.000Z",
                attachments: [
                  {
                    id: "att-img-1",
                    fileName: "diagram.png",
                    fileSize: 2048,
                    mimeType: "image/png",
                    url: "/api/v1/storage/files/ws-1--1--diagram.png",
                    createdAt: "2026-11-28T10:05:00.000Z",
                  },
                  {
                    id: "att-pdf-1",
                    fileName: "specs.pdf",
                    fileSize: 4096,
                    mimeType: "application/pdf",
                    url: "/api/v1/storage/files/ws-1--2--specs.pdf",
                    createdAt: "2026-11-28T10:05:00.000Z",
                  },
                ],
              }),
            },
            201,
          );
        }

        return makeJsonResponse({});
      });
    vi.stubGlobal("fetch", fetchMock);

    renderChannelArea();

    const attachBtn = await screen.findByTestId("attachment-button");
    expect(attachBtn).toBeEnabled();

    const fileInput = screen.getByTestId("attachment-file-input") as HTMLInputElement;
    const pngFile = new File([new Uint8Array([137, 80, 78, 71])], "diagram.png", {
      type: "image/png",
    });
    const pdfFile = new File(["%PDF-1.4 demo"], "specs.pdf", {
      type: "application/pdf",
    });

    fireEvent.change(fileInput, { target: { files: [pngFile, pdfFile] } });

    await waitFor(() => {
      expect(screen.getAllByTestId("pending-attachment-chip")).toHaveLength(2);
      expect(screen.getByLabelText("diagram.png uploaded")).toBeInTheDocument();
      expect(screen.getByLabelText("specs.pdf uploaded")).toBeInTheDocument();
    });

    expect(uploadCalls).toEqual([
      { url: "/api/v1/storage/upload/tok-img", method: "PUT", contentType: "image/png" },
      { url: "/api/v1/storage/upload/tok-pdf", method: "PUT", contentType: "application/pdf" },
    ]);

    const textarea = screen.getByLabelText("Message #general");
    fireEvent.change(textarea, { target: { value: "Here are the latest files" } });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));

    await waitFor(() => {
      expect(postedPayload).not.toBeNull();
      expect(postedPayload?.attachmentIds).toEqual(["att-img-1", "att-pdf-1"]);
    });

    expect(screen.queryByTestId("pending-attachments")).not.toBeInTheDocument();

    const imgEl = await screen.findByTestId("attachment-image");
    expect(imgEl.tagName).toBe("IMG");
    expect(imgEl).toHaveAttribute("src", "/api/v1/storage/files/ws-1--1--diagram.png");
    expect(imgEl).toHaveAttribute("loading", "lazy");

    const fileCard = screen.getByTestId("attachment-file-card");
    expect(fileCard).toHaveTextContent("specs.pdf");
    const downloadLink = screen.getByRole("link", { name: "Download specs.pdf" });
    expect(downloadLink).toHaveAttribute("href", "/api/v1/storage/files/ws-1--2--specs.pdf");
    expect(downloadLink).toHaveAttribute("download", "specs.pdf");

    // Clicking image opens lightbox modal
    fireEvent.click(imgEl);
    await waitFor(() => {
      expect(screen.getByRole("dialog")).toHaveTextContent("diagram.png");
    });

    expect(fetchMock).toHaveBeenCalled();
  });

  it("allows removing a pending attachment chip before sending and rejects unsafe javascript URLs", async () => {
    const msgWithUnsafeAttachment = makeMessage({
      attachments: [
        {
          id: "att-bad-img",
          fileName: "xss.png",
          fileSize: 512,
          mimeType: "image/png",
          url: "javascript:alert(1)",
          createdAt: "2026-11-28T10:01:00.000Z",
        },
        {
          id: "att-safe-txt",
          fileName: "notes.txt",
          fileSize: 512,
          mimeType: "text/plain",
          url: "/api/v1/storage/files/ws-1--3--notes.txt",
          createdAt: "2026-11-28T10:01:00.000Z",
        },
      ],
    });
    queryClient.setQueryData(messageKeys.channel("ws-1", "ch-1"), {
      messages: [msgWithUnsafeAttachment],
      hasMore: false,
    });

    let sentBody: Record<string, unknown> | null = null;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        const method = init?.method ?? "GET";
        if (url.endsWith("/workspaces/ws-1/members")) {
          return makeJsonResponse({
            members: [{ id: USER_1.id, displayName: USER_1.displayName }],
          });
        }
        if (url.includes("/workspaces/ws-1/channels/ch-1/messages?")) {
          return makeJsonResponse({ messages: [msgWithUnsafeAttachment], hasMore: false });
        }
        if (url.endsWith("/workspaces/ws-1/attachments/presign") && method === "POST") {
          return makeJsonResponse(
            {
              data: {
                uploadUrl: "/api/v1/storage/upload/tok-txt",
                attachmentId: "att-tmp-1",
                storageKey: "ws-1--tmp--notes.txt",
              },
            },
            201,
          );
        }
        if (url.startsWith("/api/v1/storage/upload/") && method === "PUT") {
          return makeJsonResponse({ data: { uploaded: true, bytesWritten: 5 } }, 200);
        }
        if (url.endsWith("/workspaces/ws-1/attachments/att-tmp-1/complete") && method === "POST") {
          return makeJsonResponse({
            data: {
              attachment: {
                id: "att-tmp-1",
                fileName: "notes.txt",
                fileSize: 5,
                mimeType: "text/plain",
                url: "/api/v1/storage/files/ws-1--tmp--notes.txt",
                createdAt: "2026-11-28T10:05:00.000Z",
              },
            },
          });
        }
        if (url.endsWith("/workspaces/ws-1/channels/ch-1/messages") && method === "POST") {
          sentBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
          return makeJsonResponse({
            message: makeMessage({
              id: "01936b8e-7c00-7000-8000-000000000003",
              clientMsgId: String(sentBody.clientMsgId),
              body: String(sentBody.body),
              createdAt: "2026-11-28T10:07:00.000Z",
            }),
          });
        }
        return makeJsonResponse({});
      }),
    );

    renderChannelArea();

    // Unsafe javascript: image must not render
    expect(await screen.findByTestId("attachment-file-card")).toHaveTextContent("notes.txt");
    expect(screen.queryByTestId("attachment-image")).not.toBeInTheDocument();

    const fileInput = screen.getByTestId("attachment-file-input") as HTMLInputElement;
    const txtFile = new File(["hello"], "notes.txt", { type: "text/plain" });
    fireEvent.change(fileInput, { target: { files: [txtFile] } });

    await waitFor(() => {
      expect(screen.getByLabelText("notes.txt uploaded")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Remove notes.txt" }));
    expect(screen.queryByTestId("pending-attachments")).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Message #general"), {
      target: { value: "Plain message only" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));

    await waitFor(() => {
      expect(sentBody).not.toBeNull();
      expect(sentBody?.attachmentIds).toBeUndefined();
    });
  });
});
