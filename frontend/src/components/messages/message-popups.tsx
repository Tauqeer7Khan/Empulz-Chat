import { useEffect } from "react";
import { X } from "lucide-react";
import { useNavigate } from "react-router";
import { getAvatarTone } from "../../lib/avatar-colors";
import { AvatarContent } from "../ui/avatar-content";
import { useUiStore, type MessagePopup } from "../../stores/ui";

const POPUP_VISIBLE_MS = 6000;

function getInitials(name: string): string {
  return name
    .split(" ")
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
}

function MessagePopupCard({ popup }: { popup: MessagePopup }) {
  const navigate = useNavigate();
  const dismiss = useUiStore((s) => s.dismissMessagePopup);

  // The countdown only runs while the tab is visible, so a popup is not missed in the background.
  useEffect(() => {
    let timer: number | undefined;
    const update = () => {
      window.clearTimeout(timer);
      if (document.visibilityState !== "hidden") {
        timer = window.setTimeout(() => dismiss(popup.id), POPUP_VISIBLE_MS);
      }
    };
    update();
    document.addEventListener("visibilitychange", update);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", update);
    };
  }, [popup.id, dismiss]);

  return (
    <div className="pointer-events-auto flex items-start gap-1 rounded-2xl border border-[var(--border-subtle)] bg-surface p-1.5 shadow-lg">
      <button
        type="button"
        onClick={() => {
          dismiss(popup.id);
          navigate(`/w/${popup.workspaceId}/c/${popup.channelId}`);
        }}
        className="flex min-w-0 flex-1 items-start gap-2.5 rounded-xl p-1.5 text-left cursor-pointer hover:bg-[var(--bg-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
      >
        <span
          aria-hidden="true"
          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${getAvatarTone(popup.authorId)}`}
        >
          <AvatarContent userId={popup.authorId}>{getInitials(popup.authorName)}</AvatarContent>
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-semibold text-text">
            {popup.authorName}
            {popup.channelLabel && (
              <span className="font-normal text-muted"> in {popup.channelLabel}</span>
            )}
          </span>
          <span className="line-clamp-2 break-words text-xs text-[var(--text-secondary)]">
            {popup.preview}
          </span>
        </span>
      </button>
      <button
        type="button"
        onClick={() => dismiss(popup.id)}
        aria-label={`Dismiss message from ${popup.authorName}`}
        className="shrink-0 rounded-full p-1 text-muted hover:text-text cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

export function MessagePopups() {
  const popups = useUiStore((s) => s.messagePopups);
  return (
    <div
      role="status"
      aria-label="New messages"
      className="pointer-events-none fixed right-4 top-20 z-50 flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2"
    >
      {popups.map((popup) => (
        <MessagePopupCard key={popup.id} popup={popup} />
      ))}
    </div>
  );
}
