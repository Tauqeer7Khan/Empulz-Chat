import React, { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2, Search, Users, X } from "lucide-react";
import { Button } from "../../ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../../ui/dialog";
import {
  createGroupDm,
  createOrGetDm,
  workspaceKeys,
  type WorkspaceMemberDto,
} from "../../../lib/workspace-api";
import { useUiStore } from "../../../stores/ui";

const MAX_GROUP_DM_OTHER_MEMBERS = 8;

interface CreateGroupDmModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceId: string;
  members: WorkspaceMemberDto[];
  currentUserId: string;
  onCreated: (channelId: string) => void;
}

export function CreateGroupDmModal({
  open,
  onOpenChange,
  workspaceId,
  members,
  currentUserId,
  onCreated,
}: CreateGroupDmModalProps) {
  const queryClient = useQueryClient();
  const showToast = useUiStore((s) => s.showToast);

  const [query, setQuery] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [groupName, setGroupName] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const candidateMembers = useMemo(
    () => members.filter((m) => m.id !== currentUserId),
    [members, currentUserId],
  );

  const memberById = useMemo(
    () => new Map(candidateMembers.map((m) => [m.id, m])),
    [candidateMembers],
  );

  const filteredMembers = useMemo(() => {
    const q = query.trim().toLowerCase();
    return candidateMembers.filter((m) => {
      if (selectedIds.includes(m.id)) return false;
      if (!q) return true;
      return (
        m.displayName.toLowerCase().includes(q) ||
        (m.email ? m.email.toLowerCase().includes(q) : false)
      );
    });
  }, [candidateMembers, query, selectedIds]);

  const toggleSelect = (userId: string) => {
    setSelectedIds((prev) => {
      if (prev.includes(userId)) {
        return prev.filter((id) => id !== userId);
      }
      if (prev.length >= MAX_GROUP_DM_OTHER_MEMBERS) {
        return prev;
      }
      return [...prev, userId];
    });
  };

  const resetAndClose = (nextOpen: boolean) => {
    if (!nextOpen) {
      setQuery("");
      setSelectedIds([]);
      setGroupName("");
    }
    onOpenChange(nextOpen);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedIds.length === 0 || submitting) return;

    setSubmitting(true);
    try {
      let channelId: string;
      if (selectedIds.length === 1) {
        const dm = await createOrGetDm(workspaceId, selectedIds[0]!);
        channelId = dm.id;
      } else {
        const groupDm = await createGroupDm(workspaceId, {
          memberIds: selectedIds,
          name: groupName.trim() || undefined,
        });
        channelId = groupDm.id;
      }
      await queryClient.invalidateQueries({ queryKey: workspaceKeys.channels(workspaceId) });
      resetAndClose(false);
      onCreated(channelId);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to start conversation", "error");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={resetAndClose}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Users className="h-4 w-4 text-indigo-400" />
            <span>Start a Direct Message</span>
          </DialogTitle>
          <DialogDescription>
            Select 1 member for a direct message or 2 to 8 members for a Group DM.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3">
          <div className="flex items-center justify-between text-xs">
            <span className="text-[var(--text-muted)]">Members</span>
            <span
              data-testid="group-dm-counter"
              className="px-2 py-0.5 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-hairline)] font-mono text-[11px] text-[var(--text-secondary)]"
            >
              {selectedIds.length} of {MAX_GROUP_DM_OTHER_MEMBERS} members selected
            </span>
          </div>

          {selectedIds.length > 0 && (
            <div className="flex flex-wrap gap-1.5" data-testid="selected-member-chips">
              {selectedIds.map((id) => {
                const member = memberById.get(id);
                if (!member) return null;
                return (
                  <span
                    key={id}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-indigo-500/15 border border-indigo-500/30 text-xs text-indigo-300"
                  >
                    <span>{member.displayName}</span>
                    <button
                      type="button"
                      onClick={() => toggleSelect(id)}
                      aria-label={`Remove ${member.displayName}`}
                      className="hover:text-white cursor-pointer"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                );
              })}
            </div>
          )}

          <div className="relative">
            <Search className="h-3.5 w-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search workspace members..."
              aria-label="Search workspace members"
              className="w-full pl-8 pr-3 py-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
          </div>

          <div className="max-h-44 overflow-y-auto rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] divide-y divide-[var(--border-hairline)]">
            {filteredMembers.length === 0 ? (
              <div className="px-3 py-4 text-center text-xs text-[var(--text-muted)]">
                No matching members
              </div>
            ) : (
              filteredMembers.map((member) => (
                <button
                  key={member.id}
                  type="button"
                  disabled={selectedIds.length >= MAX_GROUP_DM_OTHER_MEMBERS}
                  onClick={() => toggleSelect(member.id)}
                  className="w-full flex items-center justify-between px-3 py-2 text-left text-xs hover:bg-[var(--bg-hover)] disabled:opacity-50 cursor-pointer"
                >
                  <div className="min-w-0">
                    <div className="font-medium text-[var(--text-primary)] truncate">
                      {member.displayName}
                    </div>
                    {member.email && (
                      <div className="text-[11px] text-[var(--text-muted)] truncate">
                        {member.email}
                      </div>
                    )}
                  </div>
                  <span className="text-[11px] text-indigo-400 font-medium shrink-0 ml-2">Add</span>
                </button>
              ))
            )}
          </div>

          {selectedIds.length >= 2 && (
            <div className="space-y-1">
              <label
                htmlFor="group-dm-name-input"
                className="block text-xs font-medium text-[var(--text-primary)]"
              >
                Group Name (optional)
              </label>
              <input
                id="group-dm-name-input"
                type="text"
                maxLength={64}
                value={groupName}
                onChange={(e) => setGroupName(e.target.value)}
                placeholder="e.g. Launch Squad"
                className="w-full px-3 py-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="ghost" onClick={() => resetAndClose(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={selectedIds.length === 0 || submitting}>
              {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />}
              {selectedIds.length >= 2 ? "Create Group DM" : "Start Direct Message"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
