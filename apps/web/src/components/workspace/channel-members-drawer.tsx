import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, UserMinus, UserPlus, X } from "lucide-react";
import { hasRole, type WorkspaceRole } from "@empulz/shared";
import { Button } from "../ui/button";
import {
  addChannelMember,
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

export function ChannelMembersDrawer({
  workspaceId,
  channel,
  myRole = "member",
  onClose,
}: ChannelMembersDrawerProps) {
  const queryClient = useQueryClient();
  const currentUserId = useAuthStore((s) => s.user?.id ?? "");
  const showToast = useUiStore((s) => s.showToast);
  const presenceMap = useRealtimeStore((s) => s.presenceByWorkspace[workspaceId]);

  const [selectedUserId, setSelectedUserId] = useState("");
  const [isAdding, setIsAdding] = useState(false);
  const [removingUserId, setRemovingUserId] = useState<string | null>(null);

  const channelMembersQuery = useQuery({
    queryKey: workspaceKeys.channelMembers(workspaceId, channel.id),
    queryFn: () => listChannelMembers(workspaceId, channel.id),
  });

  const workspaceMembersQuery = useQuery({
    queryKey: workspaceKeys.members(workspaceId),
    queryFn: () => listWorkspaceMembers(workspaceId),
    retry: false,
  });

  const channelMembers = channelMembersQuery.data ?? [];
  const memberIdSet = new Set(channelMembers.map((m) => m.userId));
  const workspaceMemberById = new Map((workspaceMembersQuery.data ?? []).map((wm) => [wm.id, wm]));

  const addableWorkspaceMembers =
    channel.type === "private"
      ? (workspaceMembersQuery.data ?? []).filter((wm) => !memberIdSet.has(wm.id))
      : [];

  const handleAddMember = async () => {
    if (!selectedUserId || isAdding) return;
    setIsAdding(true);
    try {
      await addChannelMember(workspaceId, channel.id, selectedUserId);
      setSelectedUserId("");
      await queryClient.invalidateQueries({
        queryKey: workspaceKeys.channelMembers(workspaceId, channel.id),
      });
      showToast("Member added to channel");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to add member", "error");
    } finally {
      setIsAdding(false);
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
      showToast(`Removed ${displayName} from channel`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to remove member", "error");
    } finally {
      setRemovingUserId(null);
    }
  };

  return (
    <aside
      aria-label="Channel members drawer"
      className="w-80 border-l border-border bg-surface/30 flex flex-col shrink-0"
    >
      <div className="h-12 border-b border-border flex items-center justify-between px-4">
        <span className="font-semibold text-sm">
          Members {channelMembersQuery.isSuccess ? `(${channelMembers.length})` : ""}
        </span>
        <Button variant="ghost" size="icon" aria-label="Close drawer" onClick={onClose}>
          <X className="h-4 w-4" />
        </Button>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-5">
        {/* Add Member Picker (Private Channels Only) */}
        {channel.type === "private" && (
          <div className="p-3 rounded-lg border border-border bg-background space-y-2.5">
            <label
              htmlFor="add-private-member-select"
              className="flex items-center gap-1.5 text-xs font-semibold text-text"
            >
              <UserPlus className="h-3.5 w-3.5 text-primary" />
              Add member
            </label>

            {addableWorkspaceMembers.length === 0 ? (
              <p className="text-xs text-muted">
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
                  className="flex-1 min-w-0 px-2.5 py-1.5 rounded-md bg-surface border border-border text-xs text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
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
                  className="shrink-0"
                >
                  {isAdding ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Add"}
                </Button>
              </div>
            )}
          </div>
        )}

        {/* Member List */}
        {channelMembersQuery.isLoading ? (
          <div role="status" className="text-xs text-muted">
            Loading members...
          </div>
        ) : channelMembersQuery.isError ? (
          <div role="alert" className="space-y-2">
            <p className="text-xs text-danger">Failed to load channel members.</p>
            <Button size="sm" variant="outline" onClick={() => channelMembersQuery.refetch()}>
              Retry
            </Button>
          </div>
        ) : (
          <ul className="space-y-2">
            {channelMembers.map((member) => {
              const wsMeta = workspaceMemberById.get(member.userId);
              const statusEmoji = member.customStatusEmoji ?? wsMeta?.customStatusEmoji ?? null;
              const statusText = member.customStatusText ?? wsMeta?.customStatusText ?? null;
              return (
                <li
                  key={member.userId}
                  className="flex items-center justify-between gap-2 p-2 rounded-lg bg-background border border-border/60"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-text truncate">
                      <PresenceDot online={Boolean(presenceMap?.[member.userId])} />
                      <span className="truncate">{member.displayName}</span>
                      {(statusEmoji || statusText) && (
                        <span
                          title={statusText ?? undefined}
                          aria-label={statusText ?? "Custom status"}
                          className="shrink-0"
                        >
                          {statusEmoji ?? "💬"}
                        </span>
                      )}
                    </div>
                    {member.email && (
                      <div className="text-[11px] text-muted truncate">{member.email}</div>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <span className="text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-surface border border-border text-muted">
                      {member.role}
                    </span>
                    {canModerateMembers && member.userId !== currentUserId && (
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={`Remove member ${member.displayName}`}
                        disabled={removingUserId === member.userId}
                        onClick={() => void handleRemoveMember(member.userId, member.displayName)}
                        className="h-6 w-6 text-muted hover:text-danger"
                      >
                        <UserMinus className="h-3.5 w-3.5" />
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </aside>
  );
}
