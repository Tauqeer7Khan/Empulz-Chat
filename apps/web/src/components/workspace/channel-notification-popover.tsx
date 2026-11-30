import React, { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, BellOff, Check } from "lucide-react";
import { Button } from "../ui/button";
import {
  getChannelNotificationPreference,
  updateChannelNotificationPreference,
  workspaceKeys,
  type ChannelNotificationLevel,
  type ChannelNotificationPreferenceDto,
} from "../../lib/workspace-api";
import { useUiStore } from "../../stores/ui";

interface ChannelNotificationPopoverProps {
  workspaceId: string;
  channelId: string;
}

export function ChannelNotificationPopover({
  workspaceId,
  channelId,
}: ChannelNotificationPopoverProps) {
  const queryClient = useQueryClient();
  const showToast = useUiStore((s) => s.showToast);
  const setChannelMuted = useUiStore((s) => s.setChannelMuted);
  const [open, setOpen] = useState(false);

  const prefQuery = useQuery({
    queryKey: workspaceKeys.channelNotificationPreference(workspaceId, channelId),
    queryFn: async () => {
      try {
        return await getChannelNotificationPreference(workspaceId, channelId);
      } catch {
        return { level: "all" as const, mutedUntil: null };
      }
    },
    enabled: Boolean(workspaceId && channelId),
    retry: false,
  });

  const pref: ChannelNotificationPreferenceDto = prefQuery.data ?? {
    level: "all",
    mutedUntil: null,
  };
  const isMuted = pref.level === "muted" || pref.level === "nothing";

  useEffect(() => {
    setChannelMuted(channelId, isMuted);
  }, [channelId, isMuted, setChannelMuted]);

  const mutation = useMutation({
    mutationFn: (input: {
      level: ChannelNotificationLevel;
      mutedUntil?: string | null;
      label: string;
    }) =>
      updateChannelNotificationPreference(workspaceId, channelId, {
        level: input.level,
        mutedUntil: input.mutedUntil,
      }),
    onMutate: async (input) => {
      const key = workspaceKeys.channelNotificationPreference(workspaceId, channelId);
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<ChannelNotificationPreferenceDto>(key);
      queryClient.setQueryData<ChannelNotificationPreferenceDto>(key, {
        level: input.level,
        mutedUntil: input.mutedUntil ?? null,
      });
      setChannelMuted(channelId, input.level === "muted" || input.level === "nothing");
      return { previous };
    },
    onError: (err, _input, context) => {
      if (context?.previous) {
        queryClient.setQueryData(
          workspaceKeys.channelNotificationPreference(workspaceId, channelId),
          context.previous,
        );
        setChannelMuted(
          channelId,
          context.previous.level === "muted" || context.previous.level === "nothing",
        );
      }
      showToast(
        err instanceof Error ? err.message : "Failed to update notification preference",
        "error",
      );
    },
    onSuccess: (updated, input) => {
      queryClient.setQueryData(
        workspaceKeys.channelNotificationPreference(workspaceId, channelId),
        updated,
      );
      setChannelMuted(channelId, updated.level === "muted" || updated.level === "nothing");
      showToast(`Notifications updated: ${input.label}`);
      setOpen(false);
    },
  });

  const selectLevel = (level: ChannelNotificationLevel, label: string, muteMinutes?: number) => {
    const mutedUntil =
      level === "muted" && muteMinutes
        ? new Date(Date.now() + muteMinutes * 60 * 1000).toISOString()
        : null;
    mutation.mutate({ level, mutedUntil, label });
  };

  return (
    <div className="relative">
      <Button
        variant={open ? "primary" : "outline"}
        size="sm"
        type="button"
        data-testid="channel-notification-bell"
        onClick={() => setOpen((v) => !v)}
        aria-label={isMuted ? "Channel notifications muted" : "Channel notification preferences"}
        aria-expanded={open}
        className="relative gap-1.5 text-xs"
      >
        {isMuted ? (
          <BellOff className="h-3.5 w-3.5 text-[var(--text-muted)]" />
        ) : (
          <Bell className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
        )}
        {pref.level !== "all" && (
          <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-indigo-400" />
        )}
      </Button>

      {open && (
        <div
          role="menu"
          aria-label="Channel notification preferences"
          className="absolute right-0 top-full mt-1.5 z-40 w-72 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-2 shadow-2xl text-xs"
        >
          <div className="px-2 py-1 text-[11px] font-mono font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            Notification Level
          </div>

          <button
            type="button"
            role="menuitemradio"
            aria-checked={pref.level === "all"}
            onClick={() => selectLevel("all", "All Messages")}
            className="w-full flex items-start justify-between gap-2 px-2.5 py-2 rounded-lg hover:bg-[var(--bg-hover)] text-left cursor-pointer"
          >
            <div>
              <div className="font-medium text-[var(--text-primary)]">All Messages</div>
              <div className="text-[11px] text-[var(--text-muted)]">
                Get notifications for all messages
              </div>
            </div>
            {pref.level === "all" && (
              <Check className="h-3.5 w-3.5 text-indigo-400 shrink-0 mt-0.5" />
            )}
          </button>

          <button
            type="button"
            role="menuitemradio"
            aria-checked={pref.level === "mentions_only"}
            onClick={() => selectLevel("mentions_only", "@Mentions Only")}
            className="w-full flex items-start justify-between gap-2 px-2.5 py-2 rounded-lg hover:bg-[var(--bg-hover)] text-left cursor-pointer"
          >
            <div>
              <div className="font-medium text-[var(--text-primary)]">@Mentions Only</div>
              <div className="text-[11px] text-[var(--text-muted)]">
                Only @mentions, @roles, and @everyone
              </div>
            </div>
            {pref.level === "mentions_only" && (
              <Check className="h-3.5 w-3.5 text-indigo-400 shrink-0 mt-0.5" />
            )}
          </button>

          <button
            type="button"
            role="menuitemradio"
            aria-checked={pref.level === "nothing"}
            onClick={() => selectLevel("nothing", "Nothing")}
            className="w-full flex items-start justify-between gap-2 px-2.5 py-2 rounded-lg hover:bg-[var(--bg-hover)] text-left cursor-pointer"
          >
            <div>
              <div className="font-medium text-[var(--text-primary)]">Nothing</div>
              <div className="text-[11px] text-[var(--text-muted)]">
                Turn off all notifications for this channel
              </div>
            </div>
            {pref.level === "nothing" && (
              <Check className="h-3.5 w-3.5 text-indigo-400 shrink-0 mt-0.5" />
            )}
          </button>

          <div className="my-1.5 border-t border-[var(--border-hairline)]" />

          <div className="px-2 py-1 text-[11px] font-mono font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            Mute Channel
          </div>
          <button
            type="button"
            role="menuitem"
            onClick={() => selectLevel("muted", "Muted for 30 minutes", 30)}
            className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-[var(--text-primary)] cursor-pointer"
          >
            For 30 minutes
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => selectLevel("muted", "Muted for 1 hour", 60)}
            className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-[var(--text-primary)] cursor-pointer"
          >
            For 1 hour
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => selectLevel("muted", "Muted for 8 hours", 8 * 60)}
            className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-[var(--text-primary)] cursor-pointer"
          >
            For 8 hours
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => selectLevel("muted", "Muted until turned back on")}
            className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-[var(--text-primary)] cursor-pointer"
          >
            Until I turn it back on
          </button>
        </div>
      )}
    </div>
  );
}
