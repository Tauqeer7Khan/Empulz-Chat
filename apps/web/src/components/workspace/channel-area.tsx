import React, { useState } from "react";
import { useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import {
  Archive,
  ArchiveRestore,
  Check,
  Hash,
  Loader2,
  Lock,
  LogOut,
  MessageSquare,
  Pencil,
  Users,
  X,
} from "lucide-react";
import { hasRole, type WorkspaceRole } from "@empulz/shared";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../ui/dialog";
import {
  archiveChannel,
  leaveChannel,
  unarchiveChannel,
  updateChannel,
  workspaceKeys,
  type ChannelDto,
} from "../../lib/workspace-api";
import { useUiStore } from "../../stores/ui";

interface ChannelAreaProps {
  workspaceId: string;
  myRole: WorkspaceRole;
  currentUserId: string;
  channel: ChannelDto;
}

export function ChannelArea({ workspaceId, myRole, currentUserId, channel }: ChannelAreaProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const drawerOpen = useUiStore((s) => s.drawerOpen);
  const toggleDrawer = useUiStore((s) => s.toggleDrawer);
  const showToast = useUiStore((s) => s.showToast);

  const [editingTopic, setEditingTopic] = useState(false);
  const [topicDraft, setTopicDraft] = useState("");
  const [isSavingTopic, setIsSavingTopic] = useState(false);

  const [archiveConfirmOpen, setArchiveConfirmOpen] = useState(false);
  const [isArchiving, setIsArchiving] = useState(false);
  const [isLeaving, setIsLeaving] = useState(false);

  const isDm = channel.type === "dm";
  const isGeneral = !isDm && channel.name === "general";
  const isArchived = !isDm && Boolean(channel.archivedAt);
  const canManage = !isDm && (hasRole(myRole, "admin") || channel.createdBy === currentUserId);

  const displayName = isDm ? (channel.otherUser?.displayName ?? "Direct Message") : channel.name;

  const startEditingTopic = () => {
    if (isDm) return;
    setTopicDraft(channel.topic ?? "");
    setEditingTopic(true);
  };

  const handleSaveTopic = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isDm || isSavingTopic) return;
    setIsSavingTopic(true);
    try {
      await updateChannel(workspaceId, channel.id, {
        topic: topicDraft.trim() === "" ? null : topicDraft.trim(),
      });
      await queryClient.invalidateQueries({ queryKey: workspaceKeys.channels(workspaceId) });
      await queryClient.invalidateQueries({
        queryKey: workspaceKeys.channelDetail(workspaceId, channel.id),
      });
      setEditingTopic(false);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to update topic", "error");
    } finally {
      setIsSavingTopic(false);
    }
  };

  const handleLeaveChannel = async () => {
    if (isDm || isGeneral || isLeaving) return;
    setIsLeaving(true);
    try {
      await leaveChannel(workspaceId, channel.id);
      await queryClient.invalidateQueries({ queryKey: workspaceKeys.channels(workspaceId) });
      showToast(`Left #${channel.name}`);
      navigate(`/w/${workspaceId}`, { replace: true });
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to leave channel", "error");
    } finally {
      setIsLeaving(false);
    }
  };

  const handleArchiveToggle = async () => {
    if (isDm || isGeneral || isArchiving) return;
    setIsArchiving(true);
    try {
      if (isArchived) {
        await unarchiveChannel(workspaceId, channel.id);
        showToast(`Unarchived #${channel.name}`);
      } else {
        await archiveChannel(workspaceId, channel.id);
        showToast(`Archived #${channel.name}`);
      }
      await queryClient.invalidateQueries({ queryKey: workspaceKeys.channels(workspaceId) });
      await queryClient.invalidateQueries({
        queryKey: workspaceKeys.channelDetail(workspaceId, channel.id),
      });
      setArchiveConfirmOpen(false);
      if (!isArchived) {
        navigate(`/w/${workspaceId}`, { replace: true });
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Action failed", "error");
    } finally {
      setIsArchiving(false);
    }
  };

  return (
    <main id="main-content" className="flex-1 flex flex-col min-w-0 bg-background">
      {/* Channel Header */}
      <header className="min-h-12 border-b border-border flex flex-wrap items-center justify-between gap-2 px-4 py-2 shrink-0 bg-surface/10">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          {isDm ? (
            <MessageSquare className="h-4 w-4 text-primary shrink-0" />
          ) : channel.type === "private" ? (
            <Lock className="h-4 w-4 text-primary shrink-0" aria-label="Private channel" />
          ) : (
            <Hash className="h-4 w-4 text-primary shrink-0" />
          )}

          <h1 className="font-semibold text-sm truncate">{displayName}</h1>

          {isArchived && (
            <span className="text-[11px] font-medium px-2 py-0.5 rounded bg-danger/10 text-danger border border-danger/20">
              Archived
            </span>
          )}

          {/* Topic (inline editable for managers on non-DM channels) */}
          {!isDm && (
            <div className="flex items-center gap-1.5 min-w-0 ml-2">
              <span className="text-muted text-xs">|</span>
              {editingTopic ? (
                <form onSubmit={handleSaveTopic} className="flex items-center gap-1">
                  <input
                    type="text"
                    aria-label="Channel topic"
                    value={topicDraft}
                    onChange={(e) => setTopicDraft(e.target.value)}
                    maxLength={250}
                    placeholder="Add a topic"
                    className="px-2 py-0.5 rounded border border-border bg-surface text-xs text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                  />
                  <Button
                    type="submit"
                    size="icon"
                    variant="ghost"
                    aria-label="Save topic"
                    disabled={isSavingTopic}
                    className="h-6 w-6"
                  >
                    <Check className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    aria-label="Cancel topic edit"
                    onClick={() => setEditingTopic(false)}
                    className="h-6 w-6"
                  >
                    <X className="h-3.5 w-3.5" />
                  </Button>
                </form>
              ) : (
                <div className="flex items-center gap-1 min-w-0">
                  <span className="text-xs text-muted truncate">
                    {channel.topic || (canManage ? "Add a topic" : "No topic set")}
                  </span>
                  {canManage && (
                    <button
                      type="button"
                      onClick={startEditingTopic}
                      aria-label="Edit topic"
                      title="Edit topic"
                      className="p-1 rounded text-muted hover:text-text hover:bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring cursor-pointer"
                    >
                      <Pencil className="h-3 w-3" />
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Header Actions */}
        <div className="flex items-center gap-2 shrink-0">
          {!isDm && !isGeneral && (
            <Button
              variant="outline"
              size="sm"
              onClick={handleLeaveChannel}
              disabled={isLeaving}
              className="gap-1.5 text-xs"
            >
              <LogOut className="h-3.5 w-3.5" />
              Leave channel
            </Button>
          )}

          {canManage && !isGeneral && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => setArchiveConfirmOpen(true)}
              className="gap-1.5 text-xs"
            >
              {isArchived ? (
                <>
                  <ArchiveRestore className="h-3.5 w-3.5" />
                  Unarchive
                </>
              ) : (
                <>
                  <Archive className="h-3.5 w-3.5" />
                  Archive
                </>
              )}
            </Button>
          )}

          <Button
            variant={drawerOpen ? "default" : "outline"}
            size="sm"
            onClick={toggleDrawer}
            className="gap-1.5 text-xs"
            aria-label={drawerOpen ? "Close members drawer" : "Open members drawer"}
          >
            <Users className="h-3.5 w-3.5" />
            Members
          </Button>
        </div>
      </header>

      {/* Main Message Feed Placeholder (Messages UI arrives in DC-3) */}
      <div className="flex-1 overflow-y-auto p-6 flex flex-col justify-center items-center text-center">
        <div className="h-12 w-12 rounded-full bg-surface border border-border flex items-center justify-center text-primary mb-3">
          <MessageSquare className="h-6 w-6" />
        </div>
        <h2 className="text-lg font-medium text-text mb-1">
          {isDm ? `Conversation with ${displayName}` : `#${displayName}`}
        </h2>
        <p className="text-sm text-muted max-w-sm">Messages arrive in DC-3</p>
      </div>

      {/* Archive / Unarchive Confirm Dialog */}
      <Dialog open={archiveConfirmOpen} onOpenChange={setArchiveConfirmOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {isArchived ? `Unarchive #${displayName}?` : `Archive #${displayName}?`}
            </DialogTitle>
            <DialogDescription>
              {isArchived
                ? "Unarchiving restores this channel to active sidebar lists."
                : "Archiving hides this channel from active lists and blocks new messages."}
            </DialogDescription>
          </DialogHeader>

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="ghost" onClick={() => setArchiveConfirmOpen(false)}>
              Cancel
            </Button>
            <Button
              variant={isArchived ? "default" : "danger"}
              onClick={handleArchiveToggle}
              disabled={isArchiving}
              className="gap-1.5"
            >
              {isArchiving && <Loader2 className="h-4 w-4 animate-spin" />}
              {isArchived ? "Confirm unarchive" : "Confirm archive"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </main>
  );
}
