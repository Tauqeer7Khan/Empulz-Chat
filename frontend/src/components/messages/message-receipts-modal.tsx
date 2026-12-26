import { useEffect, useState } from "react";
import { CheckCheck, Clock, Loader2 } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../ui/dialog";
import { AvatarContent } from "../ui/avatar-content";
import {
  getMessageReceipts,
  type MessageReceiptsResponse,
  type MessageReceiptUserDto,
} from "../../lib/messages-api";

interface MessageReceiptsModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceId: string;
  channelId: string;
  messageId: string | null;
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length >= 2) {
    return `${parts[0]![0] ?? ""}${parts[parts.length - 1]![0] ?? ""}`.toUpperCase();
  }
  return name.slice(0, 2).toUpperCase();
}

function ReceiptUserRow({ user }: { user: MessageReceiptUserDto }) {
  return (
    <div className="flex items-center justify-between gap-2.5 py-1.5 px-2 rounded-md hover:bg-[var(--bg-hover)]">
      <div className="flex items-center gap-2.5 min-w-0">
        <div className="w-6 h-6 rounded-md bg-primary/15 text-primary flex items-center justify-center text-[10px] font-semibold shrink-0">
          <AvatarContent userId={user.id}>{getInitials(user.displayName)}</AvatarContent>
        </div>
        <span className="text-xs font-medium text-[var(--text-primary)] truncate">
          {user.displayName}
        </span>
      </div>
      {user.role === "superadmin" && (
        <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--accent-primary-soft)] text-primary font-semibold uppercase tracking-wide shrink-0">
          Super Admin
        </span>
      )}
    </div>
  );
}

export function MessageReceiptsModal({
  open,
  onOpenChange,
  workspaceId,
  channelId,
  messageId,
}: MessageReceiptsModalProps) {
  const [data, setData] = useState<MessageReceiptsResponse | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isError, setIsError] = useState(false);

  useEffect(() => {
    if (!open || !workspaceId || !channelId || !messageId) return;
    let cancelled = false;

    const load = async (initial: boolean) => {
      if (initial) {
        setIsLoading(true);
        setIsError(false);
      }
      try {
        const res = await getMessageReceipts(workspaceId, channelId, messageId);
        if (!cancelled) {
          setData(res);
          setIsError(false);
        }
      } catch {
        if (!cancelled && initial) {
          setIsError(true);
        }
      } finally {
        if (!cancelled && initial) {
          setIsLoading(false);
        }
      }
    };

    void load(true);
    const intervalId = setInterval(() => {
      void load(false);
    }, 5000);

    return () => {
      cancelled = true;
      clearInterval(intervalId);
    };
  }, [open, workspaceId, channelId, messageId]);

  const readBy = data?.readBy ?? [];
  const notReadBy = data?.notReadBy ?? [];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md max-h-[80vh] flex flex-col">
        <DialogHeader>
          <DialogTitle>Message info</DialogTitle>
          <DialogDescription>Read receipts for this message</DialogDescription>
        </DialogHeader>

        {isLoading && !data ? (
          <div className="py-8 flex items-center justify-center gap-2 text-xs text-[var(--text-muted)]">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>Loading read receipts...</span>
          </div>
        ) : isError && !data ? (
          <div className="py-6 text-center text-xs text-danger">
            Could not load read receipts for this message.
          </div>
        ) : (
          <div className="space-y-4 overflow-y-auto pr-1">
            <section className="space-y-1.5">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)] px-2">
                <CheckCheck className="h-3.5 w-3.5 text-primary" />
                <span>Read by ({readBy.length})</span>
              </div>
              {readBy.length === 0 ? (
                <p className="text-xs text-[var(--text-muted)] px-2 py-1">No one yet</p>
              ) : (
                <div className="space-y-0.5">
                  {readBy.map((u) => (
                    <ReceiptUserRow key={u.id} user={u} />
                  ))}
                </div>
              )}
            </section>

            <section className="space-y-1.5">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)] px-2">
                <Clock className="h-3.5 w-3.5" />
                <span>Not read yet ({notReadBy.length})</span>
              </div>
              {notReadBy.length === 0 ? (
                <p className="text-xs text-[var(--text-muted)] px-2 py-1">Everyone has read this</p>
              ) : (
                <div className="space-y-0.5">
                  {notReadBy.map((u) => (
                    <ReceiptUserRow key={u.id} user={u} />
                  ))}
                </div>
              )}
            </section>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
