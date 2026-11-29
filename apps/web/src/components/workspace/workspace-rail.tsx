import React, { useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { Compass, Loader2, Moon, Plus, Sun } from "lucide-react";
import { createWorkspaceSchema } from "@empulz/shared";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../ui/dialog";
import {
  clearWorkspaceCache,
  createWorkspace,
  setLastWorkspaceId,
  workspaceKeys,
  type WorkspaceDto,
} from "../../lib/workspace-api";
import { useAuthStore } from "../../stores/auth";
import { useRealtimeStore } from "../../stores/realtime";
import { useThemeStore } from "../../stores/theme";
import { useUiStore } from "../../stores/ui";

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length >= 2) {
    return `${parts[0]![0] ?? ""}${parts[1]![0] ?? ""}`.toUpperCase();
  }
  return name.trim().slice(0, 2).toUpperCase() || "W";
}

interface WorkspaceRailProps {
  workspaces: WorkspaceDto[];
  activeWorkspaceId: string;
}

export function WorkspaceRail({ workspaces, activeWorkspaceId }: WorkspaceRailProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const railRefs = useRef<Array<HTMLAnchorElement | HTMLButtonElement | null>>([]);

  const currentUser = useAuthStore((s) => s.user);
  const presenceMap = useRealtimeStore((s) => s.presenceByWorkspace[activeWorkspaceId]);
  const realtimeStatus = useRealtimeStore((s) => s.status);
  const effectiveTheme = useThemeStore((s) => s.effectiveTheme);
  const setTheme = useThemeStore((s) => s.setTheme);
  const setQuickSwitcherOpen = useUiStore((s) => s.setQuickSwitcherOpen);
  const setStatusModalOpen = useUiStore((s) => s.setStatusModalOpen);

  const [createOpen, setCreateOpen] = useState(false);
  const [wsName, setWsName] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);

  const isUserOnline = Boolean(
    currentUser?.id && (presenceMap?.[currentUser.id] ?? realtimeStatus === "open"),
  );

  const handleKeyDown = (index: number, e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      const next = railRefs.current[(index + 1) % railRefs.current.length];
      next?.focus();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      const prev =
        railRefs.current[(index - 1 + railRefs.current.length) % railRefs.current.length];
      prev?.focus();
    }
  };

  const handleWorkspaceClick = (targetId: string) => {
    if (targetId !== activeWorkspaceId) {
      clearWorkspaceCache(activeWorkspaceId);
    }
    setLastWorkspaceId(targetId);
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isCreating) return;
    setCreateError(null);

    const parsed = createWorkspaceSchema.safeParse({ name: wsName });
    if (!parsed.success) {
      setCreateError(parsed.error.issues[0]?.message ?? "Invalid workspace name");
      return;
    }

    setIsCreating(true);
    try {
      const ws = await createWorkspace(parsed.data.name);
      clearWorkspaceCache(activeWorkspaceId);
      await queryClient.invalidateQueries({ queryKey: workspaceKeys.all });
      setLastWorkspaceId(ws.id);
      setWsName("");
      setCreateOpen(false);
      navigate(`/w/${ws.id}`);
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : "Failed to create workspace");
    } finally {
      setIsCreating(false);
    }
  };

  return (
    <nav
      aria-label="Workspaces"
      className="w-[64px] shrink-0 h-full bg-[var(--bg-rail)] border-r border-[var(--border-hairline)] flex flex-col items-center justify-between py-3 z-30 select-none overflow-y-auto"
    >
      {/* Top Workspace Stack & Quick Actions */}
      <div className="flex flex-col items-center gap-2.5 w-full">
        {workspaces.map((ws, idx) => {
          const isActive = ws.id === activeWorkspaceId;
          return (
            <div key={ws.id} className="relative flex items-center justify-center w-full group">
              <span
                aria-hidden="true"
                className={`w-1 bg-indigo-500 rounded-r-full absolute left-0 transition-all duration-150 ${
                  isActive
                    ? "h-8 opacity-100"
                    : "h-2 opacity-0 group-hover:h-5 group-hover:opacity-70"
                }`}
              />
              <Link
                ref={(el) => {
                  railRefs.current[idx] = el;
                }}
                to={`/w/${ws.id}`}
                onClick={() => handleWorkspaceClick(ws.id)}
                onKeyDown={(e) => handleKeyDown(idx, e)}
                aria-current={isActive ? "page" : undefined}
                aria-label={ws.name}
                title={ws.name}
                className={`h-10 w-10 rounded-2xl flex items-center justify-center font-bold text-[13px] tracking-tight transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
                  isActive
                    ? "bg-indigo-600 text-white shadow-xs ring-2 ring-indigo-400/70 rounded-xl"
                    : "bg-white/[0.06] text-slate-200 hover:bg-white/[0.12] hover:text-white hover:rounded-xl"
                }`}
              >
                {getInitials(ws.name)}
              </Link>
            </div>
          );
        })}

        <div className="w-8 h-px bg-white/10 my-0.5" />

        <button
          ref={(el) => {
            railRefs.current[workspaces.length] = el;
          }}
          type="button"
          onClick={() => setCreateOpen(true)}
          onKeyDown={(e) => handleKeyDown(workspaces.length, e)}
          aria-label="Create workspace"
          title="Create workspace"
          className="h-10 w-10 rounded-xl border border-dashed border-white/15 bg-white/[0.03] hover:bg-indigo-600/25 hover:border-indigo-500/50 text-slate-300 hover:text-indigo-300 flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 cursor-pointer"
        >
          <Plus className="h-4 w-4" />
        </button>

        <button
          type="button"
          data-testid="rail-quick-switcher"
          onClick={() => setQuickSwitcherOpen(true)}
          aria-label="Quick switcher"
          title="Quick Switcher (Cmd+K)"
          className="h-10 w-10 rounded-xl bg-white/[0.04] hover:bg-[var(--bg-hover)] border border-white/10 text-slate-300 hover:text-white flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 cursor-pointer"
        >
          <Compass className="h-4 w-4" />
        </button>
      </div>

      {/* Bottom Controls: Theme Toggle & User Presence Avatar */}
      <div className="flex flex-col items-center gap-2.5 pt-3">
        <button
          type="button"
          onClick={() => setTheme(effectiveTheme === "dark" ? "light" : "dark")}
          aria-label="Toggle color theme"
          title={
            effectiveTheme === "dark"
              ? "Switch to Crisp Daylight (Light) Mode"
              : "Switch to Obsidian Studio (Dark) Mode"
          }
          className="h-9 w-9 rounded-lg bg-white/[0.04] hover:bg-white/[0.1] border border-white/10 text-slate-300 hover:text-white flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 cursor-pointer"
        >
          {effectiveTheme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
        </button>

        {currentUser && (
          <button
            type="button"
            onClick={() => setStatusModalOpen(true)}
            aria-label="User profile and status"
            title={`${currentUser.displayName} (${isUserOnline ? "online" : "offline"}) • Click to update status`}
            className="relative group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 rounded-xl cursor-pointer"
          >
            <div className="w-10 h-10 rounded-xl bg-indigo-600/90 text-white font-bold text-xs flex items-center justify-center ring-2 ring-white/10 group-hover:ring-indigo-400 transition-all">
              {getInitials(currentUser.displayName)}
            </div>
            <span
              aria-hidden="true"
              className={`w-3 h-3 rounded-full ring-2 ring-[var(--bg-rail)] absolute -bottom-0.5 -right-0.5 ${
                isUserOnline ? "bg-emerald-500" : "bg-slate-500"
              }`}
            />
          </button>
        )}
      </div>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Create a workspace</DialogTitle>
            <DialogDescription>
              Create a new team workspace or join an existing one via invite.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleCreateSubmit} noValidate className="space-y-4">
            <div className="space-y-1.5">
              <label htmlFor="rail-ws-name" className="block text-xs font-semibold text-text">
                Workspace name
              </label>
              <input
                id="rail-ws-name"
                type="text"
                value={wsName}
                onChange={(e) => setWsName(e.target.value)}
                placeholder="Acme Design"
                aria-invalid={!!createError}
                className="w-full px-3 py-2 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
              />
              {createError && (
                <p role="alert" className="text-xs text-danger font-medium">
                  {createError}
                </p>
              )}
            </div>

            <div className="flex items-center justify-between pt-2">
              <Link
                to="/onboarding"
                onClick={() => setCreateOpen(false)}
                className="text-xs text-indigo-400 hover:underline"
              >
                Or join with invite link
              </Link>
              <div className="flex items-center gap-2">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setCreateOpen(false)}
                  type="button"
                >
                  Cancel
                </Button>
                <Button type="submit" size="sm" disabled={isCreating} className="gap-1.5">
                  {isCreating && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  Create
                </Button>
              </div>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </nav>
  );
}
