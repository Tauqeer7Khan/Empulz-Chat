import { useState, type ReactNode } from "react";
import { HEALTH_BASE_URL } from "../../lib/env";
import { useAvatarStore } from "../../stores/avatars";

/** Goes inside an avatar circle: the person's picture, or their initials when there is none. */
export function AvatarContent({ userId, children }: { userId: string; children: ReactNode }) {
  const url = useAvatarStore((s) => s.urls[userId]);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  if (!url || url === failedUrl) return children;
  return (
    <img
      src={url.startsWith("/api/v1/") && HEALTH_BASE_URL !== "/api" ? HEALTH_BASE_URL + url : url}
      alt=""
      draggable={false}
      onError={() => setFailedUrl(url)}
      className="h-full w-full rounded-[inherit] object-cover"
    />
  );
}
