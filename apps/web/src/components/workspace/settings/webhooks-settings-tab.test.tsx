import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as WorkspaceApi from "../../../lib/workspace-api";
import { WebhooksSettingsTab } from "./webhooks-settings-tab";

const { mockListWebhooks, mockCreateWebhook, mockUpdateWebhook, mockDeleteWebhook } = vi.hoisted(
  () => ({
    mockListWebhooks: vi.fn(),
    mockCreateWebhook: vi.fn(),
    mockUpdateWebhook: vi.fn(),
    mockDeleteWebhook: vi.fn(),
  }),
);

vi.mock("../../../lib/workspace-api", async (importOriginal) => {
  const actual = await importOriginal<typeof WorkspaceApi>();
  return {
    ...actual,
    listWebhooks: mockListWebhooks,
    createWebhook: mockCreateWebhook,
    updateWebhook: mockUpdateWebhook,
    deleteWebhook: mockDeleteWebhook,
  };
});

function renderWithQuery(ui: React.ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>);
}

describe("WebhooksSettingsTab", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders existing webhooks and creates a new webhook with one-time token modal", async () => {
    mockListWebhooks.mockResolvedValueOnce([
      {
        id: "wh-1",
        workspaceId: "ws-1",
        channelId: "ch-1",
        channelName: "general",
        name: "GitHub CI",
        avatarUrl: null,
        tokenPrefix: "whk_live_abc",
        isActive: true,
        lastUsedAt: null,
        createdAt: "2026-11-30T00:00:00.000Z",
      },
    ]);

    mockCreateWebhook.mockResolvedValueOnce({
      id: "wh-2",
      workspaceId: "ws-1",
      channelId: "ch-1",
      channelName: "general",
      name: "Deploy Bot",
      avatarUrl: null,
      tokenPrefix: "whk_live_xyz",
      isActive: true,
      lastUsedAt: null,
      createdAt: "2026-11-30T00:01:00.000Z",
      token: "whk_live_xyz_secret_123",
      webhookUrl: "http://localhost:4000/api/v1/webhooks/incoming/whk_live_xyz_secret_123",
    });

    renderWithQuery(
      <WebhooksSettingsTab
        workspaceId="ws-1"
        channels={[{ id: "ch-1", name: "general", type: "public" }]}
      />,
    );

    expect(await screen.findByText("GitHub CI")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /create webhook/i }));
    const nameInput = await screen.findByLabelText(/webhook name/i);
    fireEvent.change(nameInput, { target: { value: "Deploy Bot" } });

    mockListWebhooks.mockResolvedValueOnce([]);
    fireEvent.click(screen.getByRole("button", { name: /generate webhook/i }));

    await waitFor(() => {
      expect(mockCreateWebhook).toHaveBeenCalledWith("ws-1", {
        name: "Deploy Bot",
        channelId: "ch-1",
        avatarUrl: undefined,
      });
    });

    expect(
      await screen.findByText(
        /http:\/\/localhost:4000\/api\/v1\/webhooks\/incoming\/whk_live_xyz_secret_123/,
      ),
    ).toBeTruthy();
    expect(screen.getByText(/curl -X POST/i)).toBeTruthy();
  });
});
