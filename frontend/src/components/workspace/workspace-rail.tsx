import React, { useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { FolderOpen, Loader2, Moon, Plus, Settings, Sun } from "lucide-react";
import { createWorkspaceSchema } from "@empulz/shared";
import { LightsSwitch } from "../newyear/lights-switch";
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
import { AvatarContent } from "../ui/avatar-content";
import { useUiStore } from "../../stores/ui";

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length >= 2) {
    return `${parts[0]![0] ?? ""}${parts[1]![0] ?? ""}`.toUpperCase();
  }
  return name.trim().slice(0, 2).toUpperCase() || "W";
}

interface WorkspaceRailProps {
  /** Left out where there is no chat area to show the files in */
  onToggleFiles?: () => void;
  filesOpen?: boolean;
  workspaces: WorkspaceDto[];
  activeWorkspaceId: string;
}

export function WorkspaceRail({
  workspaces,
  activeWorkspaceId,
  filesOpen,
  onToggleFiles,
}: WorkspaceRailProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const railRefs = useRef<Array<HTMLAnchorElement | HTMLButtonElement | null>>([]);

  const currentUser = useAuthStore((s) => s.user);
  const presenceMap = useRealtimeStore((s) => s.presenceByWorkspace[activeWorkspaceId]);
  const realtimeStatus = useRealtimeStore((s) => s.status);
  const effectiveTheme = useThemeStore((s) => s.effectiveTheme);
  const setTheme = useThemeStore((s) => s.setTheme);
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
      await queryClient.invalidateQueries({ queryKey: workspaceKeys.all, refetchType: "all" });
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
      className="glass-panel w-[58px] rounded-[20px] shrink-0 h-full flex flex-col items-center justify-between py-3.5 z-30 select-none overflow-y-auto"
    >
      {/* Top Workspace Stack */}
      <div className="flex flex-col items-center gap-3 w-full">
        {workspaces.map((ws, idx) => {
          const isActive = ws.id === activeWorkspaceId;
          return (
            <div key={ws.id} className="relative flex items-center justify-center w-full group">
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
                className={`h-10 w-10 rounded-full flex items-center justify-center text-[13px] font-semibold transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
                  isActive
                    ? "brand-fill shadow-[var(--shadow-md)]"
                    : "glass-chip hover:scale-[1.05]"
                }`}
              >
                {getInitials(ws.name)}
              </Link>
            </div>
          );
        })}

        {onToggleFiles && (
          <button
            type="button"
            onClick={onToggleFiles}
            aria-label="Files"
            aria-pressed={filesOpen}
            title="Files"
            className={`h-10 w-10 shrink-0 rounded-full flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring cursor-pointer ${
              filesOpen ? "brand-fill" : "glass-chip hover:text-primary"
            }`}
          >
            <FolderOpen className="h-[18px] w-[18px]" aria-hidden="true" />
          </button>
        )}

        {Boolean(currentUser?.isSuperAdmin) && (
          <button
            ref={(el) => {
              railRefs.current[workspaces.length] = el;
            }}
            type="button"
            onClick={() => setCreateOpen(true)}
            onKeyDown={(e) => handleKeyDown(workspaces.length, e)}
            aria-label="Create workspace"
            title="Create workspace"
            className="glass-chip h-10 w-10 rounded-full hover:text-primary flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring cursor-pointer"
          >
            <Plus className="h-4 w-4" />
          </button>
        )}
      </div>

      {/* Bottom Controls: Settings, Theme Toggle & User Presence Avatar */}
      <div className="flex flex-col items-center gap-3 pt-3">
        {/* First, so the buttons below stay in place when it comes and goes with dark mode */}
        <LightsSwitch />
        <Link
          to="/settings/profile"
          aria-label="Profile and session settings"
          title="Settings"
          className="glass-chip h-9 w-9 shrink-0 rounded-full hover:text-primary flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
        >
          <Settings className="h-4 w-4" aria-hidden="true" />
        </Link>
        <button
          type="button"
          onClick={() => setTheme(effectiveTheme === "dark" ? "light" : "dark")}
          aria-label={effectiveTheme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
          title={effectiveTheme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
          className="glass-chip h-9 w-9 rounded-full hover:text-primary flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring cursor-pointer"
        >
          {effectiveTheme === "dark" ? (
            <Sun className="h-4 w-4" aria-hidden="true" />
          ) : (
            <Moon className="h-4 w-4" aria-hidden="true" />
          )}
        </button>

        {currentUser && (
          <button
            type="button"
            onClick={() => setStatusModalOpen(true)}
            aria-label="User profile and status"
            title={`${currentUser.displayName} (${isUserOnline ? "online" : "offline"}) • Click to update status`}
            className="relative group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring rounded-full cursor-pointer"
          >
            <div className="w-10 h-10 rounded-full brand-fill font-semibold text-[13px] flex items-center justify-center shadow-[var(--shadow-sm)] group-hover:scale-105 transition-transform">
              <AvatarContent userId={currentUser.id}>
                {getInitials(currentUser.displayName)}
              </AvatarContent>
            </div>
            <span
              aria-hidden="true"
              className={`w-3.5 h-3.5 rounded-full ring-[2.5px] ring-[var(--bg-elevated)] absolute -bottom-0.5 -right-0.5 ${
                isUserOnline ? "bg-forest" : "bg-muted"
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
                className="w-full px-3 py-2 rounded-[var(--radius-control)] bg-background border border-[var(--border-hairline)] text-sm text-text placeholder:text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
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
                className="text-xs text-primary hover:underline"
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
