import React from "react";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { MessageUnfurlDto } from "@empulz/shared";
import { GoogleDriveUnfurlCard } from "../components/messages/google-drive-unfurl-card";
import { MessageList } from "../components/messages/message-list";
import { WorkspaceSettingsView } from "../views/workspace-settings-view";
import { useAuthStore } from "../stores/auth";

function renderWithQuery(ui: React.ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>);
}

describe("Phase 8 Google Drive Card & Integrations Settings UI Tests", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useAuthStore.setState({
      status: "authed",
      user: {
        id: "u-1",
        email: "alice@acme.test",
        displayName: "Alice",
        avatarUrl: null,
        emailVerified: true,
      },
      accessToken: "jwt-token",
    });
  });

  it("renders GoogleDriveUnfurlCard with icon, title, MIME badge, thumbnail, and safe external link", () => {
    const unfurl: MessageUnfurlDto = {
      id: "uf-gd-1",
      messageId: "01936b8e-7c00-7000-8000-000000000001",
      url: "https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/edit",
      provider: "gdrive",
      kind: "gdrive_sheet",
      title: "Q4 Revenue Forecast",
      subtitle: "Google Sheets",
      state: null,
      metadata: {
        fileId: "1AbCdEfGhIjKlMnOpQrStUvWxYz",
        title: "Q4 Revenue Forecast",
        mimeType: "application/vnd.google-apps.spreadsheet",
        webViewLink: "https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/edit",
        thumbnailLink: "https://lh3.googleusercontent.com/thumb/q4-sheet",
      },
      fetchedAt: "2026-11-30T00:00:00.000Z",
    };

    render(<GoogleDriveUnfurlCard unfurl={unfurl} />);

    const card = screen.getByTestId("gdrive-unfurl-card");
    expect(card).toHaveTextContent("Google Sheets");
    expect(card).toHaveTextContent("Q4 Revenue Forecast");
    expect(card).toHaveTextContent("application/vnd.google-apps.spreadsheet");

    const openLink = screen.getByRole("link", { name: /open in google drive/i });
    expect(openLink).toHaveAttribute(
      "href",
      "https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/edit",
    );
    expect(openLink).toHaveAttribute("target", "_blank");
    expect(openLink).toHaveAttribute("rel", "noopener noreferrer");

    const thumb = screen.getByAltText("Q4 Revenue Forecast preview");
    expect(thumb).toHaveAttribute("src", "https://lh3.googleusercontent.com/thumb/q4-sheet");
  });

  it("renders GoogleDriveUnfurlCard inside MessageList for gdrive unfurls and strips unsafe links", () => {
    render(
      <MessageList
        workspaceId="ws-1"
        currentUserId="u-1"
        myRole="owner"
        isArchived={false}
        members={[]}
        initialLastReadId={null}
        hasInitialUnread={false}
        messages={[
          {
            id: "01936b8e-7c00-7000-8000-000000000010",
            channelId: "ch-1",
            authorId: "u-1",
            kind: "user",
            author: { displayName: "Alice" },
            body: "See slide deck https://docs.google.com/presentation/d/1SlideDeckId12345/edit",
            createdAt: "2026-11-30T01:00:00.000Z",
            editedAt: null,
            deletedAt: null,
            reactions: [],
            mentions: [],
            unfurls: [
              {
                id: "uf-gd-2",
                messageId: "01936b8e-7c00-7000-8000-000000000010",
                url: "https://docs.google.com/presentation/d/1SlideDeckId12345/edit",
                provider: "gdrive",
                kind: "gdrive_slides",
                title: "All-Hands Deck",
                subtitle: "Google Slides",
                state: null,
                metadata: {
                  fileId: "1SlideDeckId12345",
                  title: "All-Hands Deck",
                  mimeType: "application/vnd.google-apps.presentation",
                  webViewLink: "javascript:alert(1)",
                },
                fetchedAt: "2026-11-30T01:00:00.000Z",
              },
            ],
          },
        ]}
        hasMore={false}
        isLoading={false}
        isError={false}
        isLoadingOlder={false}
        onRetryLoad={() => {}}
        onLoadOlder={async () => {}}
        onRetrySend={() => {}}
        onDiscardPending={() => {}}
        onSaveEdit={async () => {}}
        onDeleteMessage={async () => {}}
        onToggleReaction={() => {}}
      />,
    );

    const card = screen.getByTestId("gdrive-unfurl-card");
    expect(card).toHaveTextContent("Google Slides");
    expect(card).toHaveTextContent("All-Hands Deck");
    // Unsafe javascript: webViewLink falls back cleanly to safe https unfurl.url
    expect(screen.getByRole("link", { name: /open in google drive/i })).toHaveAttribute(
      "href",
      "https://docs.google.com/presentation/d/1SlideDeckId12345/edit",
    );
  });

  it("renders Google Drive card inside WorkspaceSettingsView Integrations tab", async () => {
    global.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.endsWith("/workspaces")) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            workspaces: [
              { id: "ws-1", slug: "acme", name: "Acme", role: "owner", createdAt: "2026-11-01" },
            ],
          }),
        };
      }
      if (url.endsWith("/workspaces/ws-1/integrations/gdrive/status")) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ configured: true, mode: "api_key" }),
        };
      }
      if (
        url.includes("/integrations/github/status") ||
        url.includes("/integrations/google/status")
      ) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ configured: false, connected: false }),
        };
      }
      if (url.endsWith("/members")) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ members: [] }),
        };
      }
      if (url.endsWith("/channels")) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ channels: [] }),
        };
      }
      if (url.endsWith("/presence")) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ online: [] }),
        };
      }
      return { ok: false, status: 404, headers: new Headers() };
    });

    renderWithQuery(
      <MemoryRouter initialEntries={["/w/ws-1/settings"]}>
        <Routes>
          <Route path="/w/:workspaceId/settings" element={<WorkspaceSettingsView />} />
        </Routes>
      </MemoryRouter>,
    );

    const integrationsTab = await screen.findByRole("tab", { name: /integrations/i });
    fireEvent.click(integrationsTab);

    const gdriveCard = await screen.findByTestId("integration-google-drive");
    expect(await within(gdriveCard).findByText("API Key Configured")).toBeInTheDocument();
    expect(gdriveCard).toHaveTextContent("GOOGLE_DRIVE_API_KEY");
  });
});
