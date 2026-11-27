import { useState } from "react";
import {
  MessageSquare,
  Hash,
  PanelRightClose,
  PanelRightOpen,
  SidebarClose,
  SidebarOpen,
} from "lucide-react";
import { Button } from "../components/ui/button";

export function ShellView() {
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [drawerOpen, setDrawerOpen] = useState(false);

  return (
    <div className="flex flex-1 overflow-hidden min-h-0 bg-background text-text">
      {/* Zone 1 — Workspace Rail (~64px / w-16) */}
      <nav
        aria-label="Workspaces"
        className="w-16 border-r border-border bg-surface flex flex-col items-center py-4 gap-3 shrink-0"
      >
        <div
          className="h-10 w-10 rounded-xl bg-primary text-primary-foreground flex items-center justify-center font-bold text-sm shadow-sm"
          title="Active Workspace"
        >
          E
        </div>
        <div
          className="h-10 w-10 rounded-xl border border-dashed border-border flex items-center justify-center text-muted text-xs hover:border-primary/50 transition-colors cursor-pointer"
          title="Add Workspace"
        >
          +
        </div>
      </nav>

      {/* Zone 2 — Navigation Sidebar (240–280px, collapsible) */}
      {sidebarOpen && (
        <aside
          aria-label="Channels and Direct Messages"
          className="w-64 border-r border-border bg-surface/40 flex flex-col shrink-0"
        >
          <div className="h-12 border-b border-border flex items-center justify-between px-3">
            <span className="font-semibold text-sm truncate">Acme Workspace</span>
            <Button
              variant="ghost"
              size="icon"
              aria-label="Collapse sidebar"
              onClick={() => setSidebarOpen(false)}
            >
              <SidebarClose className="h-4 w-4" />
            </Button>
          </div>

          <div className="flex-1 overflow-y-auto p-3 space-y-4">
            <div>
              <div className="text-xs font-semibold text-muted uppercase tracking-wider mb-2">
                Channels
              </div>
              <div className="space-y-1 text-sm text-muted">
                <div className="flex items-center gap-2 px-2 py-1.5 rounded-md hover:bg-surface/80 cursor-pointer text-text font-medium bg-surface">
                  <Hash className="h-4 w-4 text-primary" />
                  <span>general</span>
                </div>
                <div className="flex items-center gap-2 px-2 py-1.5 rounded-md hover:bg-surface/80 cursor-pointer">
                  <Hash className="h-4 w-4" />
                  <span>announcements</span>
                </div>
              </div>
            </div>

            <div>
              <div className="text-xs font-semibold text-muted uppercase tracking-wider mb-2">
                Direct Messages
              </div>
              <div className="space-y-1 text-sm text-muted">
                <div className="flex items-center gap-2 px-2 py-1.5 rounded-md hover:bg-surface/80 cursor-pointer">
                  <span className="h-2 w-2 rounded-full bg-emerald-500" />
                  <span>Alice (you)</span>
                </div>
                <div className="flex items-center gap-2 px-2 py-1.5 rounded-md hover:bg-surface/80 cursor-pointer">
                  <span className="h-2 w-2 rounded-full bg-muted" />
                  <span>Bob</span>
                </div>
              </div>
            </div>
          </div>
        </aside>
      )}

      {/* Collapsed sidebar expand button */}
      {!sidebarOpen && (
        <div className="border-r border-border bg-surface/20 p-2 flex flex-col shrink-0">
          <Button
            variant="ghost"
            size="icon"
            aria-label="Expand sidebar"
            onClick={() => setSidebarOpen(true)}
          >
            <SidebarOpen className="h-4 w-4" />
          </Button>
        </div>
      )}

      {/* Zone 3 — Main Viewport */}
      <main id="main-content" className="flex-1 flex flex-col min-w-0 bg-background">
        {/* Channel Header */}
        <header className="h-12 border-b border-border flex items-center justify-between px-4 shrink-0 bg-surface/10">
          <div className="flex items-center gap-2">
            <Hash className="h-4 w-4 text-primary" />
            <span className="font-semibold text-sm">general</span>
            <span className="text-xs text-muted">| Company-wide chat and announcements</span>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setDrawerOpen(!drawerOpen)}
              className="gap-2 text-xs"
              aria-label={drawerOpen ? "Close details drawer" : "Open details drawer"}
            >
              {drawerOpen ? (
                <>
                  <PanelRightClose className="h-4 w-4" />
                  <span>Close Details</span>
                </>
              ) : (
                <>
                  <PanelRightOpen className="h-4 w-4" />
                  <span>Details</span>
                </>
              )}
            </Button>
          </div>
        </header>

        {/* Message Feed Placeholder */}
        <div className="flex-1 overflow-y-auto p-6 flex flex-col justify-center items-center text-center">
          <div className="h-12 w-12 rounded-full bg-surface border border-border flex items-center justify-center text-primary mb-3">
            <MessageSquare className="h-6 w-6" />
          </div>
          <h2 className="text-lg font-medium text-text mb-1">Welcome to #general</h2>
          <p className="text-sm text-muted max-w-sm">
            This is the start of the #general channel. Messages and full real-time chat arrive in
            upcoming steps.
          </p>
        </div>

        {/* Composer Placeholder */}
        <div className="p-4 border-t border-border bg-surface/20">
          <div className="border border-border rounded-lg bg-surface/60 p-3 text-sm text-muted">
            <span>Message #general (composer enabled in DC-4)</span>
          </div>
        </div>
      </main>

      {/* Zone 4 — Context Right Drawer (360–420px / w-96, hidden by default) */}
      {drawerOpen && (
        <aside
          aria-label="Context Details Drawer"
          className="w-96 border-l border-border bg-surface flex flex-col shrink-0"
        >
          <div className="h-12 border-b border-border flex items-center justify-between px-4">
            <span className="font-semibold text-sm">Channel Details</span>
            <Button
              variant="ghost"
              size="icon"
              aria-label="Close details drawer"
              onClick={() => setDrawerOpen(false)}
            >
              <PanelRightClose className="h-4 w-4" />
            </Button>
          </div>
          <div className="p-4 space-y-4 text-sm">
            <div>
              <div className="text-xs font-semibold text-muted uppercase tracking-wider mb-1">
                About
              </div>
              <p className="text-muted text-xs">
                Company-wide announcements and team communication.
              </p>
            </div>
            <div>
              <div className="text-xs font-semibold text-muted uppercase tracking-wider mb-1">
                Members (2)
              </div>
              <ul className="space-y-1 text-xs text-muted">
                <li className="flex items-center gap-2">
                  <span className="h-2 w-2 rounded-full bg-emerald-500" />
                  <span>Alice (Workspace Owner)</span>
                </li>
                <li className="flex items-center gap-2">
                  <span className="h-2 w-2 rounded-full bg-muted" />
                  <span>Bob (Member)</span>
                </li>
              </ul>
            </div>
          </div>
        </aside>
      )}
    </div>
  );
}
