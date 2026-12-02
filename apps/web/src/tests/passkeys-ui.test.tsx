import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as simplewebauthn from "@simplewebauthn/browser";
import { PasskeysCard } from "../components/auth/passkeys-card";
import { useAuthStore } from "../stores/auth";
import { LoginView } from "../views/login-view";

vi.mock("@simplewebauthn/browser", () => ({
  startAuthentication: vi.fn(),
  startRegistration: vi.fn(),
}));

function makeJsonResponse(data: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ "content-type": "application/json" }),
    json: async () => data,
  } as Response;
}

describe("Passkeys Web UI", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.setState({
      status: "guest",
      user: null,
      accessToken: null,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders Sign in with Passkey button on LoginView and completes authentication", async () => {
    vi.mocked(simplewebauthn.startAuthentication).mockResolvedValue({
      id: "cred-1",
      rawId: "cred-1",
      type: "public-key",
      response: {
        clientDataJSON: "e30",
        authenticatorData: "e30",
        signature: "e30",
      },
      clientExtensionResults: {},
    });

    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string) => {
        if (url === "/api/v1/login-demo/status") {
          return makeJsonResponse({ error: { code: "NOT_FOUND" } }, 404);
        }
        if (url === "/api/v1/auth/passkeys/auth-options") {
          return makeJsonResponse({ challenge: "ch-1", rpId: "localhost" });
        }
        if (url === "/api/v1/auth/passkeys/auth-verify") {
          return makeJsonResponse({
            accessToken: "passkey-jwt",
            user: {
              id: "user-1",
              email: "alice@example.com",
              displayName: "Alice",
              avatarUrl: null,
              emailVerified: true,
            },
          });
        }
        return makeJsonResponse({});
      }),
    );

    render(
      <MemoryRouter initialEntries={["/login"]}>
        <Routes>
          <Route path="/login" element={<LoginView />} />
          <Route path="/onboarding" element={<div>Home</div>} />
          <Route path="/" element={<div>Home</div>} />
        </Routes>
      </MemoryRouter>,
    );

    const passkeyBtn = screen.getByRole("button", { name: /Sign in with Passkey/i });
    fireEvent.click(passkeyBtn);

    await waitFor(() => {
      expect(simplewebauthn.startAuthentication).toHaveBeenCalledTimes(1);
      expect(useAuthStore.getState().accessToken).toBe("passkey-jwt");
    });
  });

  it("lists passkeys, adds a new passkey via startRegistration, and deletes a passkey", async () => {
    useAuthStore.setState({
      status: "authed",
      user: {
        id: "user-1",
        email: "alice@example.com",
        displayName: "Alice",
        avatarUrl: null,
      },
      accessToken: "token-1",
    });

    vi.mocked(simplewebauthn.startRegistration).mockResolvedValue({
      id: "cred-new",
      rawId: "cred-new",
      type: "public-key",
      response: {
        clientDataJSON: "e30",
        attestationObject: "e30",
      },
      clientExtensionResults: {},
    });

    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
        if (url === "/api/v1/auth/passkeys" && (!init?.method || init.method === "GET")) {
          return makeJsonResponse({
            passkeys: [
              {
                id: "pk-1",
                credentialId: "cred-1",
                name: "MacBook Touch ID",
                createdAt: "2026-01-01T00:00:00.000Z",
                lastUsedAt: null,
              },
            ],
          });
        }
        if (url === "/api/v1/auth/passkeys/register-options") {
          return makeJsonResponse({ challenge: "reg-ch-1" });
        }
        if (url === "/api/v1/auth/passkeys/register-verify") {
          return makeJsonResponse({
            ok: true,
            passkey: {
              id: "pk-2",
              credentialId: "cred-new",
              name: "Passkey",
              createdAt: "2026-01-02T00:00:00.000Z",
              lastUsedAt: null,
            },
          });
        }
        if (url === "/api/v1/auth/passkeys/pk-1" && init?.method === "DELETE") {
          return makeJsonResponse({ ok: true, message: "Passkey removed" });
        }
        return makeJsonResponse({});
      }),
    );

    render(<PasskeysCard />);

    expect(await screen.findByText("MacBook Touch ID")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Add Passkey/i }));
    await waitFor(() => {
      expect(simplewebauthn.startRegistration).toHaveBeenCalledTimes(1);
      expect(screen.getByText("Passkey")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Delete MacBook Touch ID" }));
    await waitFor(() => {
      expect(screen.queryByText("MacBook Touch ID")).not.toBeInTheDocument();
    });
  });
});
