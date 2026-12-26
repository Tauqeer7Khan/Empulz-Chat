import { create } from "zustand";
import { API_BASE_URL } from "../lib/env";
import { rememberAvatars } from "./avatars";
import { attemptTokenRefresh } from "../lib/auth-refresh";

export interface AuthUser {
  id: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  emailVerified?: boolean;
  isSuperAdmin?: boolean;
  createdAt?: string | Date;
}

export type AuthStatus = "bootstrapping" | "authed" | "guest";

export interface AuthState {
  status: AuthStatus;
  user: AuthUser | null;
  accessToken: string | null;
  /** The last session check ended without an answer (API down, 5xx or timeout). */
  sessionCheckFailed: boolean;
  setAuth: (accessToken: string, user: AuthUser) => void;
  setUser: (user: AuthUser) => void;
  setAccessToken: (accessToken: string) => void;
  clearAuth: () => void;
  bootstrap: () => Promise<void>;
  logout: () => Promise<void>;
}

const BOOTSTRAP_TIMEOUT_MS = 75_000;

export const useAuthStore = create<AuthState>((set, get) => ({
  status: "bootstrapping",
  user: null,
  accessToken: null,
  sessionCheckFailed: false,

  setAuth: (accessToken: string, user: AuthUser) => {
    rememberAvatars([user]);
    set({
      status: "authed",
      accessToken,
      user,
    });
  },

  setUser: (user: AuthUser) => {
    rememberAvatars([user]);
    set({ user });
  },

  setAccessToken: (accessToken: string) => {
    set({ accessToken });
  },

  clearAuth: () => {
    set({
      status: "guest",
      accessToken: null,
      user: null,
    });
  },

  bootstrap: async () => {
    // The sign-in form can be used while this check is still running, so a late
    // answer must never overwrite a session the user has just started.
    const tokenAtStart = get().accessToken;
    const signedInMeanwhile = (expectedToken: string | null) =>
      get().status === "authed" && get().accessToken !== expectedToken;

    set({ sessionCheckFailed: false });
    try {
      const refreshResult = await attemptTokenRefresh();
      if (refreshResult.unauthorized) {
        if (!signedInMeanwhile(tokenAtStart)) {
          get().clearAuth();
        }
        return;
      }

      const token = refreshResult.token;
      if (!token) {
        // 400/5xx/network/timeout must not silently log the user out
        return;
      }

      const meRes = await fetch(`${API_BASE_URL}/me`, {
        method: "GET",
        credentials: "include",
        headers: {
          Authorization: `Bearer ${token}`,
        },
        signal: AbortSignal.timeout(BOOTSTRAP_TIMEOUT_MS),
      });

      if (signedInMeanwhile(token)) {
        return;
      }

      if (meRes.status === 401 || meRes.status === 403) {
        get().clearAuth();
        return;
      }

      if (!meRes.ok) {
        return;
      }

      const meData = await meRes.json();
      if (meData?.user) {
        get().setAuth(token, meData.user);
      } else {
        get().clearAuth();
      }
    } catch {
      // Network error or timeout (e.g. Render cold start) must not log the user out
    } finally {
      // Still undecided: let the UI move on instead of showing the splash forever
      if (get().status === "bootstrapping") {
        set({ sessionCheckFailed: true });
      }
    }
  },

  logout: async () => {
    try {
      const token = get().accessToken;
      await fetch(`${API_BASE_URL}/auth/logout`, {
        method: "POST",
        credentials: "include",
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      });
    } catch {
      // Always clear in-memory credentials even if network fails
    } finally {
      get().clearAuth();
    }
  },
}));
