import { create } from "zustand";

export interface AuthUser {
  id: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  emailVerified?: boolean;
  createdAt?: string | Date;
}

export type AuthStatus = "bootstrapping" | "authed" | "guest";

export interface AuthState {
  status: AuthStatus;
  user: AuthUser | null;
  accessToken: string | null;
  setAuth: (accessToken: string, user: AuthUser) => void;
  setUser: (user: AuthUser) => void;
  setAccessToken: (accessToken: string) => void;
  clearAuth: () => void;
  bootstrap: () => Promise<void>;
  logout: () => Promise<void>;
}

export const useAuthStore = create<AuthState>((set, get) => ({
  status: "bootstrapping",
  user: null,
  accessToken: null,

  setAuth: (accessToken: string, user: AuthUser) => {
    set({
      status: "authed",
      accessToken,
      user,
    });
  },

  setUser: (user: AuthUser) => {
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
    try {
      // 1. Silent refresh using HttpOnly cookie via same-origin proxy
      const refreshRes = await fetch("/api/v1/auth/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      });

      if (!refreshRes.ok) {
        get().clearAuth();
        return;
      }

      const refreshData = await refreshRes.json();
      const token = refreshData.accessToken;
      if (!token || typeof token !== "string") {
        get().clearAuth();
        return;
      }

      // 2. Fetch current user profile with received access token
      const meRes = await fetch("/api/v1/me", {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });

      if (!meRes.ok) {
        get().clearAuth();
        return;
      }

      const meData = await meRes.json();
      if (meData?.user) {
        get().setAuth(token, meData.user);
      } else {
        get().clearAuth();
      }
    } catch {
      get().clearAuth();
    }
  },

  logout: async () => {
    try {
      const token = get().accessToken;
      await fetch("/api/v1/auth/logout", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      });
    } catch {
      // Always clear in-memory credentials even if network fails
    } finally {
      get().clearAuth();
    }
  },
}));
