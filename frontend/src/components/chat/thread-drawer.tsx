import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, MessageSquare, RefreshCw } from "lucide-react";
import { Button } from "../ui/button";
import { DrawerShell } from "../ui/drawer-shell";
import { ApiError } from "../../lib/api-client";
import type { MentionTarget } from "../../lib/markdown-lite";
import {
  addOptimisticMessage,
  discardOptimisticMessage,
  markOptimisticFailed,
  messageKeys,
  resolveOptimisticMessage,
  threadKeys,
  type AttachmentDto,
  type CachedMessage,
  type ChannelMessageCache,
  type ThreadCache,
} from "../../lib/message-cache";
import { fetchThreadMessages, postMessage } from "../../lib/messages-api";
import { getAvatarTone } from "../../lib/avatar-colors";
import type { ChannelDto, WorkspaceMemberDto } from "../../lib/workspace-api";
import { useAuthStore } from "../../stores/auth";
import { FormattedBody } from "../messages/formatted-body";
import { AvatarContent } from "../ui/avatar-content";
import { formatShortTime } from "../messages/message-list";
import { MessageComposer } from "../messages/message-composer";

interface ThreadDrawerProps {
  workspaceId: string;
  channel: ChannelDto;
  parentId: string;
  currentUserId: string;
  members: WorkspaceMemberDto[];
  onClose: () => void;
}

function formatTimestamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function formatThreadReplyCount(count: number): string {
  return count === 1 ? "1 reply" : `${count} replies`;
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length >= 2) {
    return `${parts[0]![0] ?? ""}${parts[1]![0] ?? ""}`.toUpperCase();
  }
  return name.trim().slice(0, 2).toUpperCase() || "U";
}

function isGroupedReply(prev: CachedMessage | undefined, curr: CachedMessage): boolean {
  if (!prev || prev.authorId !== curr.authorId) return false;
  const prevMs = new Date(prev.createdAt).getTime();
  const currMs = new Date(curr.createdAt).getTime();
  if (Number.isNaN(prevMs) || Number.isNaN(currMs)) return false;
  return currMs - prevMs <= 5 * 60 * 1000;
}

export function ThreadDrawer({
  workspaceId,
  channel,
  parentId,
  currentUserId,
  members,
  onClose,
}: ThreadDrawerProps) {
  const queryClient = useQueryClient();
  const currentUserDisplayName = useAuthStore((s) => s.user?.displayName ?? "You");
  const [isLoadingMore, setIsLoadingMore] = useState(false);

  const cacheKey = threadKeys.detail(workspaceId, channel.id, parentId);
  const channelMsgKey = messageKeys.channel(workspaceId, channel.id);

  const isDm = channel.type === "dm";
  const isArchived = !isDm && Boolean(channel.archivedAt);
  const channelName = isDm ? (channel.otherUser?.displayName ?? "Direct Message") : channel.name;

  const mentionTargets = useMemo<MentionTarget[]>(
    () => members.map((m) => ({ userId: m.id, displayName: m.displayName })),
    [members],
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const threadQuery = useQuery<ThreadCache>({
    queryKey: cacheKey,
    queryFn: async () => {
      const res = await fetchThreadMessages(workspaceId, channel.id, parentId);
      return {
        parentMessage: res.parentMessage,
        replies: res.replies,
        nextCursor: res.nextCursor,
      };
    },
    retry: false,
  });

  const handleLoadMore = async () => {
    const nextCursor = threadQuery.data?.nextCursor;
    if (!nextCursor || isLoadingMore) return;
    setIsLoadingMore(true);
    try {
      const page = await fetchThreadMessages(workspaceId, channel.id, parentId, {
        cursor: nextCursor,
      });
      queryClient.setQueryData<ThreadCache>(cacheKey, (prev) => {
        if (!prev) {
          return {
            parentMessage: page.parentMessage,
            replies: page.replies,
            nextCursor: page.nextCursor,
          };
        }
        const existingIds = new Set(prev.replies.map((r) => r.id));
        const mergedReplies = [
          ...prev.replies,
          ...page.replies.filter((r) => !existingIds.has(r.id)),
        ];
        return {
          parentMessage: page.parentMessage,
          replies: mergedReplies,
          nextCursor: page.nextCursor,
        };
      });
    } finally {
      setIsLoadingMore(false);
    }
  };

  const dispatchReplyPost = async (
    clientMsgId: string,
    body: string,
    mentions: string[],
    attachmentIds?: string[],
  ) => {
    try {
      const serverReply = await postMessage(workspaceId, channel.id, {
        clientMsgId,
        body,
        parentId,
        mentions,
        attachmentIds,
      });

      queryClient.setQueryData<ThreadCache>(cacheKey, (prev) => {
        if (!prev) return prev;
        const resolved = resolveOptimisticMessage(
          { messages: prev.replies, hasMore: Boolean(prev.nextCursor) },
          clientMsgId,
          serverReply,
        );
        const replyCount = Math.max(
          prev.parentMessage.replyCount ?? 0,
          resolved.messages.filter((m) => !m.optimisticStatus).length,
        );
        return {
          ...prev,
          parentMessage: {
            ...prev.parentMessage,
            replyCount,
            lastReplyAt: serverReply.createdAt,
          },
          replies: resolved.messages,
        };
      });

      queryClient.setQueryData<ChannelMessageCache>(channelMsgKey, (prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          messages: prev.messages.map((m) =>
            m.id === parentId
              ? {
                  ...m,
                  replyCount: Math.max((m.replyCount ?? 0) + 1, 1),
                  lastReplyAt: serverReply.createdAt,
                }
              : m,
          ),
        };
      });
    } catch (err) {
      let errorMessage = "Failed to send reply";
      let retryAfterSeconds: number | undefined;
      if (err instanceof ApiError && err.statusCode === 429) {
        retryAfterSeconds = err.retryAfter;
        errorMessage = err.retryAfter ? `Slow down — retry in ${err.retryAfter}s` : "Slow down";
      } else if (err instanceof Error && err.message) {
        errorMessage = err.message;
      }

      queryClient.setQueryData<ThreadCache>(cacheKey, (prev) => {
        if (!prev) return prev;
        const updated = markOptimisticFailed(
          { messages: prev.replies, hasMore: Boolean(prev.nextCursor) },
          clientMsgId,
          { errorMessage, retryAfterSeconds },
        );
        return { ...prev, replies: updated.messages };
      });
    }
  };

  const handleSendReply = (
    body: string,
    mentions: string[],
    attachmentIds?: string[],
    attachments?: AttachmentDto[],
  ) => {
    const clientMsgId = crypto.randomUUID();
    queryClient.setQueryData<ThreadCache>(cacheKey, (prev) => {
      if (!prev) return prev;
      const updated = addOptimisticMessage(
        { messages: prev.replies, hasMore: Boolean(prev.nextCursor) },
        {
          clientMsgId,
          channelId: channel.id,
          authorId: currentUserId,
          authorDisplayName: currentUserDisplayName,
          body,
          mentions,
          attachmentIds,
          attachments,
        },
      );
      return {
        ...prev,
        replies: updated.messages.map((m) => ({ ...m, parentId })),
      };
    });
    void dispatchReplyPost(clientMsgId, body, mentions, attachmentIds);
  };

  const handleRetryReply = (reply: CachedMessage) => {
    if (!reply.clientMsgId || reply.body === null) return;
    const clientMsgId = reply.clientMsgId;
    const body = reply.body;
    const mentions = reply.optimisticMentions ?? reply.mentions ?? [];
    const attachmentIds = reply.optimisticAttachmentIds ?? reply.attachments?.map((att) => att.id);

    queryClient.setQueryData<ThreadCache>(cacheKey, (prev) => {
      if (!prev) return prev;
      const updated = addOptimisticMessage(
        { messages: prev.replies, hasMore: Boolean(prev.nextCursor) },
        {
          clientMsgId,
          channelId: channel.id,
          authorId: currentUserId,
          authorDisplayName: currentUserDisplayName,
          body,
          mentions,
          attachmentIds,
          attachments: reply.attachments,
          createdAt: reply.createdAt,
        },
      );
      return {
        ...prev,
        replies: updated.messages.map((m) => ({ ...m, parentId })),
      };
    });
    void dispatchReplyPost(clientMsgId, body, mentions, attachmentIds);
  };

  const handleDiscardReply = (clientMsgId: string) => {
    queryClient.setQueryData<ThreadCache>(cacheKey, (prev) => {
      if (!prev) return prev;
      const updated = discardOptimisticMessage(
        { messages: prev.replies, hasMore: Boolean(prev.nextCursor) },
        clientMsgId,
      );
      return { ...prev, replies: updated.messages };
    });
  };

  const parentMessage = threadQuery.data?.parentMessage;
  const replies = threadQuery.data?.replies ?? [];
  const replyCount = parentMessage?.replyCount ?? replies.filter((r) => !r.optimisticStatus).length;

  return (
    <DrawerShell
      ariaLabel="Thread drawer"
      testId="thread-drawer"
      icon={<MessageSquare className="h-4 w-4 text-primary shrink-0" />}
      title="Thread"
      subtitle={!isDm ? `#${channel.name}` : undefined}
      closeAriaLabel="Close thread"
      onClose={onClose}
      scrollable={false}
    >
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {threadQuery.isLoading ? (
          <div role="status" className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
            Loading thread...
          </div>
        ) : threadQuery.isError || !parentMessage ? (
          <div role="alert" className="space-y-2">
            <p className="text-xs text-danger">Failed to load thread.</p>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void threadQuery.refetch()}
              className="gap-1.5"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Retry
            </Button>
          </div>
        ) : (
          <>
            {/* Pinned Root Parent Message Card */}
            <div
              data-testid="thread-parent-message"
              className="p-3 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-hairline)] space-y-1.5"
            >
              <div className="flex items-start gap-2.5">
                <div
                  className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-semibold shrink-0 ${getAvatarTone(parentMessage.authorId)}`}
                >
                  <AvatarContent userId={parentMessage.authorId}>
                    {getInitials(parentMessage.author.displayName)}
                  </AvatarContent>
                </div>
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-baseline gap-2 flex-wrap">
                    <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                      {parentMessage.author.displayName}
                    </span>
                    <span className=" text-[11px] text-[var(--text-muted)] tabular-nums">
                      {formatTimestamp(parentMessage.createdAt)}
                    </span>
                  </div>
                  {parentMessage.deletedAt ? (
                    <p className="text-sm italic text-[var(--text-muted)]">
                      This message was deleted
                    </p>
                  ) : (
                    <FormattedBody
                      body={parentMessage.body ?? ""}
                      mentionTargets={mentionTargets}
                      currentUserId={currentUserId}
                    />
                  )}
                </div>
              </div>
            </div>

            {/* Divider */}
            <div className="flex items-center gap-2 text-[11px] uppercase tracking-wider text-[var(--text-muted)]">
              <span>{formatThreadReplyCount(replyCount)}</span>
              <div className="flex-1 h-px bg-[var(--border-hairline)]" />
            </div>

            {/* Thread Replies */}
            <div className="space-y-1" data-testid="thread-replies-list">
              {replies.length === 0 ? (
                <p className="text-xs text-[var(--text-muted)] py-2">
                  No replies yet. Start the thread below.
                </p>
              ) : (
                replies.map((reply, idx) => {
                  const prevReply = idx > 0 ? replies[idx - 1] : undefined;
                  const grouped = isGroupedReply(prevReply, reply);
                  const isDeleted = Boolean(reply.deletedAt);
                  const isPending = reply.optimisticStatus === "pending";
                  const isFailed = reply.optimisticStatus === "failed";
                  return (
                    <div
                      key={reply.id}
                      data-testid={`thread-reply-${reply.id}`}
                      className={`group flex items-start gap-2.5 px-2 rounded-lg hover:bg-[var(--bg-hover)] transition-colors ${
                        grouped ? "py-0.5" : "py-1.5 mt-1"
                      } ${isPending ? "opacity-60" : ""}`}
                    >
                      {grouped ? (
                        <div className="w-7 shrink-0 pt-0.5 text-center select-none">
                          <span
                            title={formatTimestamp(reply.createdAt)}
                            className="text-[10px] text-[var(--text-muted)] tabular-nums whitespace-nowrap"
                          >
                            {formatShortTime(reply.createdAt)}
                          </span>
                        </div>
                      ) : (
                        <div
                          className={`w-7 h-7 rounded-full flex items-center justify-center text-[11px] font-semibold shrink-0 mt-0.5 ${getAvatarTone(reply.authorId)}`}
                        >
                          <AvatarContent userId={reply.authorId}>
                            {getInitials(reply.author.displayName)}
                          </AvatarContent>
                        </div>
                      )}

                      <div className="min-w-0 flex-1 space-y-0.5">
                        {!grouped && (
                          <div className="flex items-baseline gap-2 flex-wrap">
                            <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                              {reply.author.displayName}
                            </span>
                            <span className=" text-[11px] text-[var(--text-muted)] tabular-nums">
                              {formatTimestamp(reply.createdAt)}
                            </span>
                            {isPending && (
                              <span className=" text-[11px] text-primary">Sending...</span>
                            )}
                          </div>
                        )}
                        {isDeleted ? (
                          <p className="text-sm italic text-[var(--text-muted)]">
                            This message was deleted
                          </p>
                        ) : (
                          <FormattedBody
                            body={reply.body ?? ""}
                            mentionTargets={mentionTargets}
                            currentUserId={currentUserId}
                          />
                        )}
                        {grouped && isPending && (
                          <div className=" text-[11px] text-primary">Sending...</div>
                        )}
                        {isFailed && reply.clientMsgId && (
                          <div className="flex items-center gap-2 text-xs text-danger pt-0.5">
                            <span>{reply.errorMessage ?? "Failed to send"}</span>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => handleRetryReply(reply)}
                              className="h-6 px-2 text-xs"
                            >
                              Retry
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              onClick={() => handleDiscardReply(reply.clientMsgId!)}
                              className="h-6 px-2 text-xs text-[var(--text-muted)]"
                            >
                              Discard
                            </Button>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })
              )}

              {threadQuery.data?.nextCursor && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={isLoadingMore}
                  onClick={() => void handleLoadMore()}
                  className="w-full text-xs mt-2"
                >
                  {isLoadingMore ? "Loading more..." : "Load more replies"}
                </Button>
              )}
            </div>
          </>
        )}
      </div>

      {/* Dedicated Thread Reply Composer */}
      <MessageComposer
        key={`thread-composer-${parentId}`}
        workspaceId={workspaceId}
        channelName={channelName}
        placeholder="Reply in thread..."
        ariaLabel="Reply in thread"
        isArchived={isArchived}
        isMember={channel.isMember}
        isJoining={false}
        members={members}
        typingNames={[]}
        onJoinChannel={async () => {}}
        onSendMessage={handleSendReply}
      />
    </DrawerShell>
  );
}
