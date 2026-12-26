import { create } from "zustand";

type WithAvatar = { id: string; avatarUrl: string | null };

/** Profile pictures by user id, so every place that shows a person can show their picture. */
export const useAvatarStore = create<{ urls: Record<string, string | null> }>(() => ({
  urls: {},
}));

export function rememberAvatars(people: WithAvatar[]): void {
  useAvatarStore.setState((s) => ({
    urls: { ...s.urls, ...Object.fromEntries(people.map((p) => [p.id, p.avatarUrl])) },
  }));
}
