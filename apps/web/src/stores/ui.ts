import { create } from "zustand";

export interface ToastMessage {
  id: number;
  message: string;
  variant: "info" | "error";
  actionLabel?: string;
  onAction?: () => void;
}

export type MainNavFilter = "channel" | "unreads" | "mentions" | "meetings";

export interface UiState {
  sidebarOpen: boolean;
  drawerOpen: boolean;
  pinsOpen: boolean;
  savedItemsOpen: boolean;
  canvasOpen: boolean;
  activeThreadParentId: string | null;
  searchOpen: boolean;
  quickSwitcherOpen: boolean;
  statusModalOpen: boolean;
  mainNavFilter: MainNavFilter;
  mutedChannelIds: Record<string, boolean>;
  highlightedMessageId: string | null;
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
  setPinsOpen: (open: boolean) => void;
  togglePins: () => void;
  setSavedItemsOpen: (open: boolean) => void;
  toggleSavedItems: () => void;
  setCanvasOpen: (open: boolean) => void;
  toggleCanvas: () => void;
  openThread: (parentId: string) => void;
  closeThread: () => void;
  setSearchOpen: (open: boolean) => void;
  toggleSearch: () => void;
  setQuickSwitcherOpen: (open: boolean) => void;
  toggleQuickSwitcher: () => void;
  setStatusModalOpen: (open: boolean) => void;
  setMainNavFilter: (filter: MainNavFilter) => void;
  setChannelMuted: (channelId: string, muted: boolean) => void;
  triggerJumpHighlight: (messageId: string | null) => void;
  showToast: (
    message: string,
    variant?: "info" | "error",
    action?: { label: string; onAction: () => void },
  ) => void;
  dismissToast: () => void;
  setPendingInviteToken: (token: string | null) => void;
  clearPendingInviteToken: () => void;
}

let toastSeq = 1;
let highlightClearTimer: ReturnType<typeof setTimeout> | null = null;

export const useUiStore = create<UiState>((set) => ({
  sidebarOpen: true,
  drawerOpen: false,
  pinsOpen: false,
  savedItemsOpen: false,
  canvasOpen: false,
  activeThreadParentId: null,
  searchOpen: false,
  quickSwitcherOpen: false,
  statusModalOpen: false,
  mainNavFilter: "channel",
  mutedChannelIds: {},
  highlightedMessageId: null,
  toast: null,
  pendingInviteToken: null,

  setSidebarOpen: (open) => set({ sidebarOpen: open }),
  toggleSidebar: () => set((s) => ({ sidebarOpen: !s.sidebarOpen })),
  setDrawerOpen: (open) =>
    set((s) => ({
      drawerOpen: open,
      pinsOpen: open ? false : s.pinsOpen,
      savedItemsOpen: open ? false : s.savedItemsOpen,
      canvasOpen: open ? false : s.canvasOpen,
      activeThreadParentId: open ? null : s.activeThreadParentId,
    })),
  toggleDrawer: () =>
    set((s) => {
      const next = !s.drawerOpen;
      return {
        drawerOpen: next,
        pinsOpen: next ? false : s.pinsOpen,
        savedItemsOpen: next ? false : s.savedItemsOpen,
        canvasOpen: next ? false : s.canvasOpen,
        activeThreadParentId: next ? null : s.activeThreadParentId,
      };
    }),
  setPinsOpen: (open) =>
    set((s) => ({
      pinsOpen: open,
      drawerOpen: open ? false : s.drawerOpen,
      savedItemsOpen: open ? false : s.savedItemsOpen,
      canvasOpen: open ? false : s.canvasOpen,
      activeThreadParentId: open ? null : s.activeThreadParentId,
    })),
  togglePins: () =>
    set((s) => {
      const next = !s.pinsOpen;
      return {
        pinsOpen: next,
        drawerOpen: next ? false : s.drawerOpen,
        savedItemsOpen: next ? false : s.savedItemsOpen,
        canvasOpen: next ? false : s.canvasOpen,
        activeThreadParentId: next ? null : s.activeThreadParentId,
      };
    }),
  setSavedItemsOpen: (open) =>
    set((s) => ({
      savedItemsOpen: open,
      drawerOpen: open ? false : s.drawerOpen,
      pinsOpen: open ? false : s.pinsOpen,
      canvasOpen: open ? false : s.canvasOpen,
      activeThreadParentId: open ? null : s.activeThreadParentId,
    })),
  toggleSavedItems: () =>
    set((s) => {
      const next = !s.savedItemsOpen;
      return {
        savedItemsOpen: next,
        drawerOpen: next ? false : s.drawerOpen,
        pinsOpen: next ? false : s.pinsOpen,
        canvasOpen: next ? false : s.canvasOpen,
        activeThreadParentId: next ? null : s.activeThreadParentId,
      };
    }),
  setCanvasOpen: (open) =>
    set((s) => ({
      canvasOpen: open,
      drawerOpen: open ? false : s.drawerOpen,
      pinsOpen: open ? false : s.pinsOpen,
      savedItemsOpen: open ? false : s.savedItemsOpen,
      activeThreadParentId: open ? null : s.activeThreadParentId,
    })),
  toggleCanvas: () =>
    set((s) => {
      const next = !s.canvasOpen;
      return {
        canvasOpen: next,
        drawerOpen: next ? false : s.drawerOpen,
        pinsOpen: next ? false : s.pinsOpen,
        savedItemsOpen: next ? false : s.savedItemsOpen,
        activeThreadParentId: next ? null : s.activeThreadParentId,
      };
    }),
  openThread: (parentId) =>
    set({
      activeThreadParentId: parentId,
      drawerOpen: false,
      pinsOpen: false,
      savedItemsOpen: false,
      canvasOpen: false,
    }),
  closeThread: () => set({ activeThreadParentId: null }),
  setSearchOpen: (open) => set({ searchOpen: open }),
  toggleSearch: () => set((s) => ({ searchOpen: !s.searchOpen })),
  setQuickSwitcherOpen: (open) => set({ quickSwitcherOpen: open }),
  toggleQuickSwitcher: () => set((s) => ({ quickSwitcherOpen: !s.quickSwitcherOpen })),
  setStatusModalOpen: (open) => set({ statusModalOpen: open }),
  setMainNavFilter: (filter) => set({ mainNavFilter: filter }),
  setChannelMuted: (channelId, muted) =>
    set((s) => ({
      mutedChannelIds: { ...s.mutedChannelIds, [channelId]: muted },
    })),
  triggerJumpHighlight: (messageId) => {
    if (highlightClearTimer) {
      clearTimeout(highlightClearTimer);
      highlightClearTimer = null;
    }
    set({ highlightedMessageId: messageId });
    if (messageId) {
      highlightClearTimer = setTimeout(() => {
        highlightClearTimer = null;
        set((state) =>
          state.highlightedMessageId === messageId ? { highlightedMessageId: null } : state,
        );
      }, 2400);
    }
  },

  showToast: (message, variant = "info", action) =>
    set({
      toast: {
        id: toastSeq++,
        message,
        variant,
        actionLabel: action?.label,
        onAction: action?.onAction,
      },
    }),

  dismissToast: () => set({ toast: null }),

  setPendingInviteToken: (token) => set({ pendingInviteToken: token }),
  clearPendingInviteToken: () => set({ pendingInviteToken: null }),
}));
