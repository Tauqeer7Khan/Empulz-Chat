import React, { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Loader2, Plus, ShieldCheck, X } from "lucide-react";
import type { RoleRequestDto } from "@empulz/shared";
import { Button } from "../ui/button";
import {
  createRole,
  listRoleRequests,
  listRoles,
  reviewRoleRequest,
  workspaceKeys,
} from "../../lib/workspace-api";
import { useUiStore } from "../../stores/ui";

interface RoleRequestsTabProps {
  workspaceId: string;
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]![0]}${parts[1]![0]}`.toUpperCase();
  }
  return name.trim().slice(0, 2).toUpperCase() || "U";
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

export function RoleRequestsTab({ workspaceId }: RoleRequestsTabProps) {
  const queryClient = useQueryClient();
  const showToast = useUiStore((s) => s.showToast);

  const [reviewingId, setReviewingId] = useState<string | null>(null);
  const [roleName, setRoleName] = useState("");
  const [roleColor, setRoleColor] = useState("#6366f1");
  const [roleMentionable, setRoleMentionable] = useState(true);

  const requestsQuery = useQuery({
    queryKey: workspaceKeys.roleRequests(workspaceId),
    queryFn: () => listRoleRequests(workspaceId, "pending"),
  });

  const rolesQuery = useQuery({
    queryKey: workspaceKeys.roles(workspaceId),
    queryFn: () => listRoles(workspaceId),
  });

  const createRoleMutation = useMutation({
    mutationFn: () =>
      createRole(workspaceId, {
        name: roleName.trim(),
        color: roleColor,
        isMentionable: roleMentionable,
      }),
    onSuccess: async (created) => {
      setRoleName("");
      await queryClient.invalidateQueries({ queryKey: workspaceKeys.roles(workspaceId) });
      showToast(`Role "${created.name}" created`);
    },
    onError: (err) => {
      showToast(err instanceof Error ? err.message : "Failed to create role", "error");
    },
  });

  const reviewMutation = useMutation({
    mutationFn: ({ requestId, action }: { requestId: string; action: "approve" | "reject" }) =>
      reviewRoleRequest(workspaceId, requestId, { action }),
    onMutate: ({ requestId }) => setReviewingId(requestId),
    onSuccess: async (updated: RoleRequestDto) => {
      await queryClient.invalidateQueries({ queryKey: workspaceKeys.roleRequests(workspaceId) });
      await queryClient.invalidateQueries({ queryKey: workspaceKeys.members(workspaceId) });
      showToast(
        updated.status === "approved"
          ? `Approved ${updated.roleName} for ${updated.userDisplayName}`
          : `Denied ${updated.roleName} for ${updated.userDisplayName}`,
      );
    },
    onError: (err) => {
      showToast(err instanceof Error ? err.message : "Failed to review request", "error");
    },
    onSettled: () => setReviewingId(null),
  });

  const pendingRequests = requestsQuery.data ?? [];
  const existingRoles = rolesQuery.data ?? [];

  return (
    <section aria-label="Role Requests" className="space-y-6">
      {/* Custom Role Creator */}
      <div className="p-5 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-hairline)] space-y-4">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div>
            <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
              Workspace Custom Roles ({existingRoles.length})
            </h2>
            <p className="text-xs text-[var(--text-secondary)]">
              Create mentionable roles that members can request from the workspace sidebar.
            </p>
          </div>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!roleName.trim() || createRoleMutation.isPending) return;
            createRoleMutation.mutate();
          }}
          className="flex flex-wrap items-end gap-3"
        >
          <div className="flex-1 min-w-[180px] space-y-1">
            <label
              htmlFor="new-role-name"
              className="block text-[11px] font-mono uppercase text-[var(--text-muted)]"
            >
              Role Name
            </label>
            <input
              id="new-role-name"
              type="text"
              value={roleName}
              onChange={(e) => setRoleName(e.target.value)}
              placeholder="e.g. Backend Team"
              maxLength={64}
              className="w-full px-3 py-1.5 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm text-[var(--text-primary)]"
            />
          </div>

          <div className="space-y-1">
            <label
              htmlFor="new-role-color"
              className="block text-[11px] font-mono uppercase text-[var(--text-muted)]"
            >
              Color
            </label>
            <input
              id="new-role-color"
              type="color"
              value={roleColor}
              onChange={(e) => setRoleColor(e.target.value)}
              className="h-9 w-12 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] cursor-pointer p-0.5"
            />
          </div>

          <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)] pb-2 cursor-pointer">
            <input
              type="checkbox"
              checked={roleMentionable}
              onChange={(e) => setRoleMentionable(e.target.checked)}
              className="rounded border-[var(--border-subtle)] text-primary"
            />
            <span>Mentionable (@role)</span>
          </label>

          <Button
            type="submit"
            size="sm"
            disabled={!roleName.trim() || createRoleMutation.isPending}
            className="gap-1.5"
          >
            {createRoleMutation.isPending ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Plus className="h-3.5 w-3.5" />
            )}
            <span>Create Role</span>
          </Button>
        </form>

        {existingRoles.length > 0 && (
          <div className="flex flex-wrap gap-2 pt-1">
            {existingRoles.map((r) => (
              <span
                key={r.id}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
              >
                <span
                  className="h-2 w-2 rounded-full shrink-0"
                  style={{ backgroundColor: r.color }}
                />
                <span>{r.name}</span>
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Pending Role Requests Moderation Queue */}
      <div className="rounded-[var(--radius-card)] bg-surface border border-[var(--border-hairline)] overflow-hidden shadow-sm">
        <div className="px-5 py-4 border-b border-[var(--border-hairline)] flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="h-4 w-4 text-primary" />
            <h3 className="font-display text-[17px] font-semibold text-[var(--text-primary)]">
              Pending Role Requests ({pendingRequests.length})
            </h3>
          </div>
        </div>

        {requestsQuery.isLoading ? (
          <div className="p-8 text-center text-sm text-[var(--text-muted)]">
            Loading role requests...
          </div>
        ) : pendingRequests.length === 0 ? (
          <div className="p-8 text-center text-sm text-[var(--text-muted)]">
            No pending role requests right now.
          </div>
        ) : (
          <div className="divide-y divide-[var(--border-hairline)]">
            {pendingRequests.map((req) => {
              const isBusy = reviewingId === req.id;
              return (
                <div
                  key={req.id}
                  data-testid={`role-request-row-${req.id}`}
                  className="p-4 flex flex-wrap items-center justify-between gap-4 hover:bg-[var(--bg-hover)]/40 transition-colors"
                >
                  <div className="flex items-start gap-3 min-w-0">
                    <div className="h-9 w-9 rounded-full bg-[var(--accent-primary-soft)] border border-primary/30 text-primary flex items-center justify-center text-xs font-bold shrink-0">
                      {getInitials(req.userDisplayName)}
                    </div>
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-semibold text-[var(--text-primary)]">
                          {req.userDisplayName}
                        </span>
                        <span className="text-xs font-mono text-[var(--text-muted)]">
                          {req.userEmail}
                        </span>
                        <span
                          className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-semibold border border-[var(--border-hairline)] bg-[var(--bg-canvas)]"
                          style={{ color: req.roleColor }}
                        >
                          <span
                            className="h-1.5 w-1.5 rounded-full"
                            style={{ backgroundColor: req.roleColor }}
                          />
                          {req.roleName}
                        </span>
                      </div>
                      {req.reason && (
                        <p className="text-xs text-[var(--text-secondary)]">{req.reason}</p>
                      )}
                      <p className="text-[11px] font-mono text-[var(--text-muted)]">
                        Requested {formatDate(req.createdAt)}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <Button
                      type="button"
                      size="sm"
                      disabled={isBusy}
                      onClick={() =>
                        reviewMutation.mutate({ requestId: req.id, action: "approve" })
                      }
                      className="bg-forest hover:opacity-90 text-primary-foreground gap-1.5 h-8 text-xs"
                    >
                      {isBusy ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Check className="h-3.5 w-3.5" />
                      )}
                      <span>Approve</span>
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={isBusy}
                      onClick={() => reviewMutation.mutate({ requestId: req.id, action: "reject" })}
                      className="border-danger/40 text-danger hover:bg-[var(--status-danger-soft)] gap-1.5 h-8 text-xs"
                    >
                      {isBusy ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <X className="h-3.5 w-3.5" />
                      )}
                      <span>Deny</span>
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
