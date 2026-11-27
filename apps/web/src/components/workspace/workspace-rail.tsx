import React, { useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2, Plus } from "lucide-react";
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

  const [createOpen, setCreateOpen] = useState(false);
  const [wsName, setWsName] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);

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
      className="w-16 border-r border-border bg-surface flex flex-col items-center py-4 gap-3 shrink-0 overflow-y-auto"
    >
      {workspaces.map((ws, idx) => {
        const isActive = ws.id === activeWorkspaceId;
        return (
          <Link
            key={ws.id}
            ref={(el) => {
              railRefs.current[idx] = el;
            }}
            to={`/w/${ws.id}`}
            onClick={() => handleWorkspaceClick(ws.id)}
            onKeyDown={(e) => handleKeyDown(idx, e)}
            aria-current={isActive ? "page" : undefined}
            aria-label={ws.name}
            title={ws.name}
            className={`group relative h-10 w-10 rounded-xl flex items-center justify-center font-bold text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
              isActive
                ? "bg-primary text-primary-foreground shadow-sm ring-2 ring-primary/40 ring-offset-2 ring-offset-surface"
                : "bg-background border border-border text-text hover:border-primary/50"
            }`}
          >
            {getInitials(ws.name)}
          </Link>
        );
      })}

      <button
        ref={(el) => {
          railRefs.current[workspaces.length] = el;
        }}
        type="button"
        onClick={() => setCreateOpen(true)}
        onKeyDown={(e) => handleKeyDown(workspaces.length, e)}
        aria-label="Create workspace"
        title="Create workspace"
        className="h-10 w-10 rounded-xl border border-dashed border-border flex items-center justify-center text-muted hover:text-text hover:border-primary/50 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring cursor-pointer"
      >
        <Plus className="h-4 w-4" />
      </button>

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
                className="w-full px-3 py-2 rounded-lg bg-background border border-border text-sm text-text placeholder-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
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
