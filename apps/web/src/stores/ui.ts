import { create } from "zustand";

export interface ToastMessage {
  id: number;
  message: string;
  variant: "info" | "error";
}

export interface UiState {
  sidebarOpen: boolean;
  drawerOpen: boolean;
  toast: ToastMessage | null;
  /**
   * Pending invite token held in memory ONLY so unauthenticated users arriving at
   * /invite#t=<token> retain the token across /login?next=/invite -> /invite.
   * sessionStorage/localStorage are intentionally NOT used for tokens; a hard page
   * reload before completing login drops this token (acceptable for Demo Cut).
   */
  pendingInviteToken: string | null;
  setSidebarOpen: (open: boolean) => void;
  toggleSidebar: () => void;
  setDrawerOpen: (open: boolean) => void;
  toggleDrawer: () => void;
  showToast: (message: string, variant?: "info" | "error") => void;
  dismissToast: () => void;
  setPendingInviteToken: (token: string | null) => void;
  clearPendingInviteToken: () => void;
}

let toastSeq = 1;

export const useUiStore = create<UiState>((set) => ({
  sidebarOpen: true,
  drawerOpen: false,
  toast: null,
  pendingInviteToken: null,

  setSidebarOpen: (open) => set({ sidebarOpen: open }),
  toggleSidebar: () => set((s) => ({ sidebarOpen: !s.sidebarOpen })),
  setDrawerOpen: (open) => set({ drawerOpen: open }),
  toggleDrawer: () => set((s) => ({ drawerOpen: !s.drawerOpen })),

  showToast: (message, variant = "info") =>
    set({
      toast: { id: toastSeq++, message, variant },
    }),

  dismissToast: () => set({ toast: null }),

  setPendingInviteToken: (token) => set({ pendingInviteToken: token }),
  clearPendingInviteToken: () => set({ pendingInviteToken: null }),
}));
