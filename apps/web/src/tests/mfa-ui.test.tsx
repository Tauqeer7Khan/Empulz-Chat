import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TwoFactorCard } from "../components/auth/two-factor-card";
import { useAuthStore } from "../stores/auth";
import { LoginView } from "../views/login-view";

function makeJsonResponse(data: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ "content-type": "application/json" }),
    json: async () => data,
  } as Response;
}

describe("Two-Factor Authentication UI", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useAuthStore.setState({
      status: "guest",
      user: null,
      accessToken: null,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("completes 2FA setup modal flow and displays 10 recovery codes with copy/download", async () => {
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

    const codes = Array.from({ length: 10 }, (_, i) => `RECOV${String(i).padStart(5, "0")}`);

    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
        if (url === "/api/v1/auth/mfa/status") {
          return makeJsonResponse({ totpEnabled: false, recoveryCodesRemaining: 0 });
        }
        if (url === "/api/v1/auth/mfa/totp/setup" && init?.method === "POST") {
          return makeJsonResponse({
            secret: "JBSWY3DPEHPK3PXP",
            otpauthUrl: "otpauth://totp/Empulz%20Chat:alice@example.com?secret=JBSWY3DPEHPK3PXP",
            qrCodeDataUrl: "data:image/png;base64,iVBORw0KGgo=",
          });
        }
        if (url === "/api/v1/auth/mfa/totp/enable" && init?.method === "POST") {
          return makeJsonResponse({ enabled: true, recoveryCodes: codes });
        }
        return makeJsonResponse({});
      }),
    );

    render(<TwoFactorCard />);

    const enableBtn = await screen.findByRole("button", { name: "Enable 2FA" });
    fireEvent.click(enableBtn);

    await waitFor(() => {
      expect(screen.getByAltText("TOTP QR Code")).toBeInTheDocument();
      expect(screen.getByText("JBSWY3DPEHPK3PXP")).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText("6-Digit Verification Code"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Verify & Enable" }));

    await waitFor(() => {
      expect(screen.getByTestId("recovery-codes-grid")).toBeInTheDocument();
      expect(screen.getByText(codes[0]!)).toBeInTheDocument();
      expect(screen.getByText(codes[9]!)).toBeInTheDocument();
    });

    expect(screen.getByRole("button", { name: /Copy codes/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Download \.txt/i })).toBeInTheDocument();
  });

  it("renders 2FA challenge screen on login when mfaRequired is true and supports recovery code toggle", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
        if (url === "/api/v1/login-demo/status") {
          return makeJsonResponse({ error: { code: "NOT_FOUND" } }, 404);
        }
        if (url === "/api/v1/auth/login" && init?.method === "POST") {
          return makeJsonResponse({ mfaRequired: true, mfaTicket: "mfa-ticket-jwt" });
        }
        if (url === "/api/v1/auth/mfa/verify" && init?.method === "POST") {
          const parsed = JSON.parse(String(init.body)) as {
            mfaTicket: string;
            code: string;
            isRecoveryCode: boolean;
          };
          expect(parsed).toEqual({
            mfaTicket: "mfa-ticket-jwt",
            code: "RECOV00001",
            isRecoveryCode: true,
          });
          return makeJsonResponse({
            accessToken: "final-access-token",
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
          <Route path="/onboarding" element={<div>Onboarding Target</div>} />
          <Route path="/" element={<div>Home Target</div>} />
        </Routes>
      </MemoryRouter>,
    );

    fireEvent.change(screen.getByLabelText(/email address/i), {
      target: { value: "alice@example.com" },
    });
    fireEvent.change(screen.getByLabelText(/^password/i), {
      target: { value: "StrongPassword123!" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Sign In" }));

    await waitFor(() => {
      expect(screen.getByLabelText("6-Digit Authenticator Code")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Use recovery code" }));
    fireEvent.change(screen.getByLabelText("Recovery Code"), {
      target: { value: "RECOV00001" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Verify" }));

    await waitFor(() => {
      expect(useAuthStore.getState().accessToken).toBe("final-access-token");
    });
  });
});
