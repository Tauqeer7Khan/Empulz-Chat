import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { StatusView } from "./status-view";

function renderWithClient(ui: React.ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>
    </MemoryRouter>,
  );
}

describe("StatusView Component", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("displays loading state while requests are in flight", () => {
    // Stub fetch to never resolve immediately
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() => new Promise(() => {})),
    );

    renderWithClient(<StatusView />);
    expect(screen.getByTestId("status-loading")).toBeInTheDocument();
    expect(screen.getByText(/checking system status/i)).toBeInTheDocument();
  });

  it("displays operational status when health and ready checks succeed", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((url: string) => {
        if (url.includes("/api/health")) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({ status: "ok" }),
          });
        }
        if (url.includes("/api/ready")) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              status: "ready",
              database: "ok",
              valkey: "ok",
            }),
          });
        }
        return Promise.reject(new Error("Unknown route"));
      }),
    );

    renderWithClient(<StatusView />);

    await waitFor(() => {
      expect(screen.getByTestId("status-content")).toBeInTheDocument();
    });

    expect(screen.getByText("Operational")).toBeInTheDocument();
    expect(screen.getByText("Ready")).toBeInTheDocument();
    expect(screen.getByText(/Postgres: ok \| Valkey: ok/i)).toBeInTheDocument();
  });

  it("displays error state when checks fail", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((url: string) => {
        if (url.includes("/api/health")) {
          return Promise.resolve({
            ok: false,
            status: 503,
            json: async () => ({
              error: { message: "Readiness check failed: database unavailable" },
            }),
          });
        }
        if (url.includes("/api/ready")) {
          return Promise.resolve({
            ok: false,
            status: 503,
            json: async () => ({
              error: { message: "Readiness check failed: database unavailable" },
            }),
          });
        }
        return Promise.reject(new Error("Network Error"));
      }),
    );

    renderWithClient(<StatusView />);

    await waitFor(() => {
      expect(screen.getByTestId("status-error")).toBeInTheDocument();
    });

    expect(screen.getByText(/Service Connectivity Degraded/i)).toBeInTheDocument();
  });
});
