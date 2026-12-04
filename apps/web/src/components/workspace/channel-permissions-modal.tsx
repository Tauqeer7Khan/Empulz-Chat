import React, { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Loader2, Shield, Slash, X } from "lucide-react";
import {
  PERMISSION_DESCRIPTORS,
  formatPermissionBits,
  parsePermissionBits,
  type PermissionKey,
} from "@empulz/shared";
import {
  listChannelPermissions,
  listRoles,
  upsertChannelPermissionOverwrite,
  workspaceKeys,
} from "../../lib/workspace-api";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../ui/dialog";

type OverwriteState = "allow" | "neutral" | "deny";

export interface ChannelPermissionsModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceId: string;
  channelId: string;
  channelName: string;
}

export function ChannelPermissionsModal({
  open,
  onOpenChange,
  workspaceId,
  channelId,
  channelName,
}: ChannelPermissionsModalProps) {
  const queryClient = useQueryClient();
  const [selectedRoleId, setSelectedRoleId] = useState<string>("");
  const [draftOverrides, setDraftOverrides] = useState<
    Partial<Record<PermissionKey, OverwriteState>>
  >({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const rolesQuery = useQuery({
    queryKey: workspaceKeys.roles(workspaceId),
    queryFn: () => listRoles(workspaceId),
    enabled: open,
    retry: false,
  });

  const overwritesQuery = useQuery({
    queryKey: ["workspace", workspaceId, "channel", channelId, "permissions"],
    queryFn: () => listChannelPermissions(workspaceId, channelId),
    enabled: open,
    retry: false,
  });

  const roles = useMemo(() => rolesQuery.data ?? [], [rolesQuery.data]);
  const activeRoleId = selectedRoleId || roles[0]?.id || "";

  const permStates = useMemo(() => {
    const match = overwritesQuery.data?.find(
      (ow) =>
        ow.channelId === channelId && ow.targetType === "role" && ow.targetId === activeRoleId,
    );
    const allowBits = parsePermissionBits(match?.allowPermissions);
    const denyBits = parsePermissionBits(match?.denyPermissions);
    const resolved = {} as Record<PermissionKey, OverwriteState>;
    for (const d of PERMISSION_DESCRIPTORS) {
      const draft = draftOverrides[d.key];
      if (draft) {
        resolved[d.key] = draft;
      } else if ((allowBits & d.bit) !== 0n) {
        resolved[d.key] = "allow";
      } else if ((denyBits & d.bit) !== 0n) {
        resolved[d.key] = "deny";
      } else {
        resolved[d.key] = "neutral";
      }
    }
    return resolved;
  }, [activeRoleId, channelId, draftOverrides, overwritesQuery.data]);

  const handleSave = async () => {
    if (!activeRoleId) return;
    setSaving(true);
    setError(null);
    try {
      let allowBits = 0n;
      let denyBits = 0n;
      for (const d of PERMISSION_DESCRIPTORS) {
        if (permStates[d.key] === "allow") allowBits |= d.bit;
        else if (permStates[d.key] === "deny") denyBits |= d.bit;
      }

      await upsertChannelPermissionOverwrite(workspaceId, channelId, {
        targetType: "role",
        targetId: activeRoleId,
        allowPermissions: formatPermissionBits(allowBits),
        denyPermissions: formatPermissionBits(denyBits),
      });

      setDraftOverrides({});
      await queryClient.invalidateQueries({
        queryKey: ["workspace", workspaceId, "channel", channelId, "permissions"],
      });
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save channel permissions");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl max-h-[calc(100dvh-1.5rem)] sm:max-h-[85dvh] flex flex-col">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Shield className="h-4 w-4 text-indigo-400" />
            <span>Channel Settings — #{channelName}</span>
          </DialogTitle>
          <DialogDescription>
            Permissions tab: configure Allow, Neutral, or Deny overwrites per role.
          </DialogDescription>
        </DialogHeader>

        <div className="border-b border-[var(--border-hairline)] pb-2 flex items-center gap-2">
          <span className="px-2.5 py-1 rounded-md bg-indigo-500/15 text-indigo-400 text-xs font-semibold">
            Permissions
          </span>
          {roles.length > 0 && (
            <select
              aria-label="Select role"
              value={activeRoleId}
              onChange={(e) => {
                setSelectedRoleId(e.target.value);
                setDraftOverrides({});
              }}
              className="ml-auto rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-1 text-xs text-[var(--text-primary)]"
            >
              {roles.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="flex-1 overflow-y-auto space-y-2 py-2 pr-1">
          {rolesQuery.isLoading || overwritesQuery.isLoading ? (
            <div className="flex items-center justify-center py-8 text-xs text-[var(--text-muted)] gap-2">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>Loading permissions...</span>
            </div>
          ) : roles.length === 0 ? (
            <p className="text-xs text-[var(--text-muted)] py-6 text-center">
              No custom roles found in this workspace yet.
            </p>
          ) : (
            PERMISSION_DESCRIPTORS.map((perm) => {
              const state = permStates[perm.key];
              return (
                <div
                  key={perm.key}
                  className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-[var(--text-primary)]">
                      {perm.label}
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)]">{perm.description}</div>
                  </div>
                  <div
                    className="flex items-center gap-1 shrink-0"
                    role="group"
                    aria-label={perm.label}
                  >
                    <button
                      type="button"
                      aria-label={`Allow ${perm.label}`}
                      onClick={() => setDraftOverrides((p) => ({ ...p, [perm.key]: "allow" }))}
                      className={`h-7 w-7 rounded flex items-center justify-center border cursor-pointer ${
                        state === "allow"
                          ? "bg-emerald-500/20 border-emerald-500 text-emerald-400"
                          : "border-[var(--border-hairline)] text-[var(--text-muted)] hover:text-emerald-400"
                      }`}
                    >
                      <Check className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label={`Neutral ${perm.label}`}
                      onClick={() => setDraftOverrides((p) => ({ ...p, [perm.key]: "neutral" }))}
                      className={`h-7 w-7 rounded flex items-center justify-center border cursor-pointer ${
                        state === "neutral"
                          ? "bg-[var(--bg-hover)] border-[var(--border-strong)] text-[var(--text-primary)]"
                          : "border-[var(--border-hairline)] text-[var(--text-muted)]"
                      }`}
                    >
                      <Slash className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label={`Deny ${perm.label}`}
                      onClick={() => setDraftOverrides((p) => ({ ...p, [perm.key]: "deny" }))}
                      className={`h-7 w-7 rounded flex items-center justify-center border cursor-pointer ${
                        state === "deny"
                          ? "bg-rose-500/20 border-rose-500 text-rose-400"
                          : "border-[var(--border-hairline)] text-[var(--text-muted)] hover:text-rose-400"
                      }`}
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {error && <p className="text-xs text-rose-400">{error}</p>}

        <div className="sticky bottom-0 bg-[var(--bg-elevated)] flex justify-end gap-2 pt-3 pb-1 border-t border-[var(--border-hairline)]">
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            type="button"
            disabled={saving || !activeRoleId}
            onClick={() => void handleSave()}
          >
            {saving ? "Saving..." : "Save Permissions"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
