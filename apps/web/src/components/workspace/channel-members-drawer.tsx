import { useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, LogOut, Search, UserMinus, UserPlus, Users, X } from "lucide-react";
import { hasRole, type WorkspaceRole } from "@empulz/shared";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../ui/dialog";
import {
  addChannelMember,
  addGroupDmMember,
  leaveGroupDm,
  listChannelMembers,
  listWorkspaceMembers,
  removeChannelMember,
  workspaceKeys,
  type ChannelDto,
} from "../../lib/workspace-api";
import { useAuthStore } from "../../stores/auth";
import { useUiStore } from "../../stores/ui";
import { useRealtimeStore } from "../../stores/realtime";
import { PresenceDot } from "./presence-dot";

interface ChannelMembersDrawerProps {
  workspaceId: string;
  channel: ChannelDto;
  myRole?: WorkspaceRole;
  onClose: () => void;
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length >= 2) {
    return `${parts[0]![0] ?? ""}${parts[1]![0] ?? ""}`.toUpperCase();
  }
  return name.trim().slice(0, 2).toUpperCase() || "U";
}

function RolePill({ role }: { role: string }) {
  const normalized = role.toLowerCase();
  const tone =
    normalized === "owner"
      ? "bg-indigo-500/20 text-indigo-300 border-indigo-500/35"
      : normalized === "admin"
        ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
        : "bg-white/[0.04] text-[var(--text-secondary)] border-[var(--border-hairline)]";
  return (
    <span
      className={`px-1.5 py-0.5 rounded font-mono text-[10px] uppercase tracking-wider font-semibold border ${tone}`}
    >
      {role}
    </span>
  );
}

export function ChannelMembersDrawer({
  workspaceId,
  channel,
  myRole = "member",
  onClose,
}: ChannelMembersDrawerProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const currentUserId = useAuthStore((s) => s.user?.id ?? "");
  const showToast = useUiStore((s) => s.showToast);
  const presenceMap = useRealtimeStore((s) => s.presenceByWorkspace[workspaceId]);

  const [filterQuery, setFilterQuery] = useState("");
  const [selectedUserId, setSelectedUserId] = useState("");
  const [isAdding, setIsAdding] = useState(false);
  const [removingUserId, setRemovingUserId] = useState<string | null>(null);
  const [confirmRemoveMember, setConfirmRemoveMember] = useState<{
    userId: string;
    displayName: string;
  } | null>(null);

  const channelMembersQuery = useQuery({
    queryKey: workspaceKeys.channelMembers(workspaceId, channel.id),
    queryFn: () => listChannelMembers(workspaceId, channel.id),
  });

  const workspaceMembersQuery = useQuery({
    queryKey: workspaceKeys.members(workspaceId),
    queryFn: () => listWorkspaceMembers(workspaceId),
    retry: false,
  });

  const channelMembers = useMemo(() => channelMembersQuery.data ?? [], [channelMembersQuery.data]);
  const memberIdSet = new Set(channelMembers.map((m) => m.userId));
  const workspaceMemberById = new Map((workspaceMembersQuery.data ?? []).map((wm) => [wm.id, wm]));

  const isGroupDm = channel.type === "dm" && Boolean(channel.isGroupDm);
  const addableWorkspaceMembers =
    channel.type === "private" || (isGroupDm && channelMembers.length < 9)
      ? (workspaceMembersQuery.data ?? []).filter((wm) => !memberIdSet.has(wm.id))
      : [];

  const filteredMembers = useMemo(() => {
    const q = filterQuery.trim().toLowerCase();
    if (!q) return channelMembers;
    return channelMembers.filter(
      (m) =>
        m.displayName.toLowerCase().includes(q) ||
        m.role.toLowerCase().includes(q) ||
        (m.email && m.email.toLowerCase().includes(q)),
    );
  }, [channelMembers, filterQuery]);

  const onlineMembers = filteredMembers.filter((m) => Boolean(presenceMap?.[m.userId]));
  const offlineMembers = filteredMembers.filter((m) => !presenceMap?.[m.userId]);

  const [isLeavingGroup, setIsLeavingGroup] = useState(false);

  const handleAddMember = async () => {
    if (!selectedUserId || isAdding) return;
    setIsAdding(true);
    try {
      if (isGroupDm) {
        await addGroupDmMember(workspaceId, channel.id, selectedUserId);
        await queryClient.invalidateQueries({ queryKey: workspaceKeys.channels(workspaceId) });
        showToast("Member added to group");
      } else {
        await addChannelMember(workspaceId, channel.id, selectedUserId);
        showToast("Member added to channel");
      }
      setSelectedUserId("");
      await queryClient.invalidateQueries({
        queryKey: workspaceKeys.channelMembers(workspaceId, channel.id),
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to add member", "error");
    } finally {
      setIsAdding(false);
    }
  };

  const handleLeaveGroup = async () => {
    if (isLeavingGroup) return;
    setIsLeavingGroup(true);
    try {
      await leaveGroupDm(workspaceId, channel.id);
      await queryClient.invalidateQueries({ queryKey: workspaceKeys.channels(workspaceId) });
      showToast("Left group conversation");
      onClose();
      void navigate(`/w/${workspaceId}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to leave group", "error");
    } finally {
      setIsLeavingGroup(false);
    }
  };

  const canModerateMembers =
    channel.type !== "dm" &&
    (hasRole(myRole, "admin") || ("createdBy" in channel && channel.createdBy === currentUserId));

  const handleRemoveMember = async (targetUserId: string, displayName: string) => {
    if (removingUserId) return;
    setRemovingUserId(targetUserId);
    try {
      await removeChannelMember(workspaceId, channel.id, targetUserId);
      await queryClient.invalidateQueries({
        queryKey: workspaceKeys.channelMembers(workspaceId, channel.id),
      });
      setConfirmRemoveMember(null);
      showToast(`Removed ${displayName} from channel`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to remove member", "error");
    } finally {
      setRemovingUserId(null);
    }
  };

  const renderMemberRow = (member: (typeof channelMembers)[number], isOnline: boolean) => {
    const wsMeta = workspaceMemberById.get(member.userId);
    const statusEmoji = member.customStatusEmoji ?? wsMeta?.customStatusEmoji ?? null;
    const statusText = member.customStatusText ?? wsMeta?.customStatusText ?? null;
    return (
      <li
        key={member.userId}
        className={`group flex items-center justify-between gap-2 p-2 rounded-lg hover:bg-[var(--bg-hover)] transition-colors ${
          isOnline ? "" : "opacity-80 hover:opacity-100"
        }`}
      >
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          <div className="relative shrink-0">
            <div className="w-8 h-8 rounded-lg bg-indigo-600/20 border border-indigo-500/30 text-indigo-400 flex items-center justify-center text-xs font-bold">
              {getInitials(member.displayName)}
            </div>
            <span className="absolute -bottom-0.5 -right-0.5">
              <PresenceDot online={isOnline} />
            </span>
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span className="text-[13px] font-medium text-[var(--text-primary)] truncate">
                {member.displayName}
              </span>
              <RolePill role={member.role} />
            </div>
            {(statusEmoji || statusText || member.email) && (
              <div className="text-[11.5px] text-[var(--text-muted)] truncate flex items-center gap-1">
                {statusEmoji || statusText ? (
                  <span
                    title={statusText ?? undefined}
                    aria-label={statusText ?? "Custom status"}
                    className="truncate"
                  >
                    {statusEmoji ?? "💬"} {statusText}
                  </span>
                ) : (
                  <span className="font-mono text-[11px] truncate">{member.email}</span>
                )}
              </div>
            )}
          </div>
        </div>
        {canModerateMembers && member.userId !== currentUserId && (
          <Button
            size="icon"
            variant="ghost"
            aria-label={`Remove member ${member.displayName}`}
            disabled={removingUserId === member.userId}
            onClick={() =>
              setConfirmRemoveMember({
                userId: member.userId,
                displayName: member.displayName,
              })
            }
            className="h-7 w-7 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 text-[var(--text-muted)] hover:text-rose-400 hover:bg-rose-500/10"
          >
            <UserMinus className="h-3.5 w-3.5" />
          </Button>
        )}
      </li>
    );
  };

  return (
    <aside
      aria-label="Channel members drawer"
      className="w-[380px] shrink-0 h-full border-l border-[var(--border-hairline)] bg-[var(--bg-sidebar)] flex flex-col min-h-0"
    >
      {/* Sticky 52px Header */}
      <div className="h-[52px] border-b border-[var(--border-hairline)] flex items-center justify-between px-4 shrink-0 sticky top-0 z-10 bg-[var(--bg-sidebar)]">
        <div className="flex items-center gap-2 min-w-0">
          <Users className="h-4 w-4 text-indigo-400 shrink-0" />
          <div className="min-w-0">
            <h2 className="font-semibold text-[13.5px] text-[var(--text-primary)] leading-tight">
              Members {channelMembersQuery.isSuccess ? `(${channelMembers.length})` : ""}
            </h2>
            <p className="font-mono text-[11px] text-[var(--text-muted)] truncate">
              {channel.type === "private" ? "🔒 Private ACL" : `#${channel.name ?? "dm"}`}
            </p>
          </div>
        </div>
        <Button variant="ghost" size="icon" aria-label="Close drawer" onClick={onClose}>
          <X className="h-4 w-4" />
        </Button>
      </div>

      {/* Filter & Private Channel Add Picker */}
      <div className="p-3 border-b border-[var(--border-hairline)] space-y-2.5 shrink-0">
        <div className="relative">
          <Search className="h-3.5 w-3.5 text-[var(--text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={filterQuery}
            onChange={(e) => setFilterQuery(e.target.value)}
            placeholder="Filter members by name or role..."
            aria-label="Filter channel members"
            className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-hairline)] text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-indigo-500"
          />
        </div>

        {channel.type === "private" && (
          <div className="p-2.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] space-y-2">
            <label
              htmlFor="add-private-member-select"
              className="flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-wider font-semibold text-indigo-400"
            >
              <UserPlus className="h-3.5 w-3.5" />
              Add member
            </label>

            {addableWorkspaceMembers.length === 0 ? (
              <p className="text-xs text-[var(--text-muted)]">
                {workspaceMembersQuery.isLoading
                  ? "Loading workspace members..."
                  : "All workspace members are already in this channel."}
              </p>
            ) : (
              <div className="flex gap-2">
                <select
                  id="add-private-member-select"
                  value={selectedUserId}
                  onChange={(e) => setSelectedUserId(e.target.value)}
                  className="flex-1 min-w-0 px-2.5 py-1.5 rounded-md bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-xs text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                >
                  <option value="">Select member...</option>
                  {addableWorkspaceMembers.map((wm) => (
                    <option key={wm.id} value={wm.id}>
                      {wm.displayName}
                    </option>
                  ))}
                </select>
                <Button
                  size="sm"
                  disabled={!selectedUserId || isAdding}
                  onClick={handleAddMember}
                  className="shrink-0 h-8"
                >
                  {isAdding ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Add"}
                </Button>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-3">
        {channelMembersQuery.isLoading ? (
          <div role="status" className="text-xs text-[var(--text-muted)] p-2">
            Loading members...
          </div>
        ) : channelMembersQuery.isError ? (
          <div role="alert" className="space-y-2 p-2">
            <p className="text-xs text-danger">Failed to load channel members.</p>
            <Button size="sm" variant="outline" onClick={() => channelMembersQuery.refetch()}>
              Retry
            </Button>
          </div>
        ) : (
          <ul className="space-y-1">
            {onlineMembers.length > 0 && (
              <li
                role="presentation"
                className="px-2 pt-1 pb-1 font-mono text-[11px] uppercase tracking-wider text-emerald-400 flex items-center gap-1.5"
              >
                <span className="w-2 h-2 rounded-full bg-emerald-500" />
                <span>Online ({onlineMembers.length})</span>
              </li>
            )}
            {onlineMembers.map((m) => renderMemberRow(m, true))}

            {offlineMembers.length > 0 && (
              <li
                role="presentation"
                className="px-2 pt-3 pb-1 font-mono text-[11px] uppercase tracking-wider text-[var(--text-muted)] flex items-center gap-1.5"
              >
                <span className="w-2 h-2 rounded-full border border-slate-500" />
                <span>Offline ({offlineMembers.length})</span>
              </li>
            )}
            {offlineMembers.map((m) => renderMemberRow(m, false))}
          </ul>
        )}
      </div>

      {isGroupDm && (
        <div className="p-3 border-t border-[var(--border-hairline)] shrink-0">
          <Button
            type="button"
            variant="destructive"
            size="sm"
            disabled={isLeavingGroup}
            onClick={() => void handleLeaveGroup()}
            className="w-full gap-1.5"
          >
            {isLeavingGroup ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <LogOut className="h-3.5 w-3.5" />
            )}
            <span>Leave Group</span>
          </Button>
        </div>
      )}

      {/* Confirm Remove Member Dialog */}
      <Dialog
        open={Boolean(confirmRemoveMember)}
        onOpenChange={(open) => {
          if (!open) setConfirmRemoveMember(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remove {confirmRemoveMember?.displayName}?</DialogTitle>
            <DialogDescription>
              This member will immediately lose access to #{channel.name ?? "this channel"}.
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="ghost" onClick={() => setConfirmRemoveMember(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={Boolean(removingUserId)}
              onClick={() => {
                if (confirmRemoveMember) {
                  void handleRemoveMember(
                    confirmRemoveMember.userId,
                    confirmRemoveMember.displayName,
                  );
                }
              }}
            >
              {removingUserId && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />}
              Remove Member
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </aside>
  );
}
