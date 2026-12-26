import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CanvasTemplatesPanel } from "../components/workspace/canvas-templates-panel";
import { FilesView } from "../components/workspace/files-view";
import * as messagesApi from "../lib/messages-api";
import { queryClient } from "../lib/query-client";

describe("Files page", () => {
  beforeEach(() => {
    localStorage.clear();
    queryClient.clear();
  });

  it("shows the server of a file, filters, and remembers downloads", async () => {
    const item = {
      id: "f-1",
      messageId: "m-1",
      channelId: "ch-1",
      channelName: "general",
      workspaceId: "ws-2",
      workspaceName: "Empulz Team",
      senderName: "Tauqeer Khan",
      createdAt: "2026-12-26T09:00:00.000Z",
      links: [],
      file: {
        id: "f-1",
        fileName: "plan.pdf",
        fileSize: 2048,
        mimeType: "application/pdf",
        url: "/api/v1/storage/files/plan",
        thumbnailUrl: null,
      },
    };
    const list = vi
      .spyOn(messagesApi, "listSharedItems")
      .mockResolvedValue({ items: [item], nextCursor: null });
    const onShowInChat = vi.fn();
    render(
      <QueryClientProvider client={queryClient}>
        <FilesView
          servers={[
            { id: "ws-1", name: "Hire Intelligence" },
            { id: "ws-2", name: "Empulz Team" },
          ]}
          mobileSidebarOpen={false}
          onOpenMobileSidebar={vi.fn()}
          onBackToChannel={vi.fn()}
          onShowInChat={onShowInChat}
        />
      </QueryClientProvider>,
    );

    expect(await screen.findByText("Empulz Team")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show plan.pdf in chat" }));
    expect(onShowInChat).toHaveBeenCalledWith(item);
    fireEvent.click(screen.getByRole("link", { name: "Download plan.pdf" }));

    fireEvent.click(screen.getByRole("button", { name: "Docs" }));
    fireEvent.click(screen.getByRole("button", { name: "Filters" }));
    fireEvent.click(screen.getByRole("button", { name: "Hire Intelligence" }));
    fireEvent.click(screen.getByRole("button", { name: "Oldest first" }));
    fireEvent.click(screen.getByRole("button", { name: "Uploaded by me" }));
    await waitFor(() =>
      expect(list).toHaveBeenLastCalledWith({
        type: "docs",
        sort: "oldest",
        mine: true,
        workspaceId: "ws-1",
        cursor: undefined,
      }),
    );

    // Downloaded from the other server
    fireEvent.click(screen.getByRole("button", { name: "Downloaded" }));
    expect(screen.queryByText("plan.pdf")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "All servers" }));
    expect(screen.getByText("plan.pdf")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Photos" }));
    expect(screen.queryByText("plan.pdf")).not.toBeInTheDocument();
  });
});

describe("Canvas templates", () => {
  beforeEach(() => localStorage.clear());

  it("uses a ready-made template and keeps a template the user creates", () => {
    const onUse = vi.fn();
    const { unmount } = render(<CanvasTemplatesPanel canvasText="# My notes" onUse={onUse} />);
    fireEvent.click(screen.getByRole("button", { name: "Meeting notes" }));
    expect(onUse).toHaveBeenLastCalledWith(expect.objectContaining({ id: "meeting" }));

    fireEvent.click(screen.getByRole("button", { name: "Create template" }));
    expect(screen.getByLabelText("Template text")).toHaveValue("# My notes");
    fireEvent.change(screen.getByLabelText("Template name"), { target: { value: "Client call" } });
    fireEvent.click(screen.getByRole("button", { name: "Save template" }));
    unmount();

    render(<CanvasTemplatesPanel canvasText="" onUse={onUse} />);
    fireEvent.click(screen.getByRole("button", { name: "Client call" }));
    expect(onUse).toHaveBeenLastCalledWith(expect.objectContaining({ text: "# My notes" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete template Client call" }));
    expect(screen.queryByRole("button", { name: "Client call" })).not.toBeInTheDocument();
  });
});
