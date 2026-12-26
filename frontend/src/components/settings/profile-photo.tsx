import { useRef, useState, type ReactNode } from "react";
import { Camera, Loader2 } from "lucide-react";
import { MAX_ATTACHMENT_SIZE_BYTES } from "@empulz/shared";
import { apiClient } from "../../lib/api-client";
import { useAuthStore, type AuthUser } from "../../stores/auth";
import { AvatarContent } from "../ui/avatar-content";

const TEXT_BUTTON =
  "cursor-pointer rounded text-xs font-semibold hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:cursor-wait disabled:opacity-60";

/** Own profile picture with its upload and remove buttons. Children: shown while there is none. */
export function ProfilePhoto({ children }: { children: ReactNode }) {
  const user = useAuthStore((s) => s.user);
  const inputRef = useRef<HTMLInputElement>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async (request: () => Promise<{ avatarUrl: string | null }>) => {
    setIsBusy(true);
    setError(null);
    try {
      const { avatarUrl } = await request();
      const { user: current, setUser } = useAuthStore.getState();
      if (current) setUser({ ...current, avatarUrl });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the picture");
    } finally {
      setIsBusy(false);
    }
  };

  const upload = (file: File) => {
    if (file.size > MAX_ATTACHMENT_SIZE_BYTES) {
      setError("Please choose a picture smaller than 10 MB");
      return;
    }
    void save(() =>
      apiClient("/me/avatar", {
        method: "POST",
        headers: { "Content-Type": file.type },
        body: file,
      }),
    );
  };

  const remove = () =>
    void save(async () => {
      const data = await apiClient<{ user: AuthUser }>("/me", {
        method: "PATCH",
        body: JSON.stringify({ avatarUrl: null }),
      });
      return data.user;
    });

  return (
    <div className="flex shrink-0 flex-col items-center gap-2">
      <button
        type="button"
        onClick={() => inputRef.current?.click()}
        disabled={isBusy}
        aria-label="Upload profile picture"
        title="Upload profile picture"
        className="relative h-24 w-24 cursor-pointer rounded-full brand-fill flex items-center justify-center text-2xl font-bold shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:cursor-wait"
      >
        <AvatarContent userId={user?.id ?? ""}>{children}</AvatarContent>
        <span className="absolute right-0 bottom-0 grid h-8 w-8 place-items-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-text">
          {isBusy ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <Camera className="h-3.5 w-3.5" aria-hidden="true" />
          )}
        </span>
      </button>
      <input
        ref={inputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        aria-label="Profile picture file"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          // Lets the same file be chosen again
          e.target.value = "";
          if (file) upload(file);
        }}
      />
      <div className="flex gap-3">
        <button
          type="button"
          disabled={isBusy}
          onClick={() => inputRef.current?.click()}
          className={`${TEXT_BUTTON} text-primary`}
        >
          {user?.avatarUrl ? "Change photo" : "Add photo"}
        </button>
        {user?.avatarUrl && (
          <button
            type="button"
            disabled={isBusy}
            onClick={remove}
            className={`${TEXT_BUTTON} text-[var(--text-muted)]`}
          >
            Remove
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className="max-w-40 text-center text-xs font-medium text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
