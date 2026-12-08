const AVATAR_TONE_CLASSES = [
  "bg-[var(--avatar-1)] text-white",
  "bg-[var(--avatar-2)] text-white",
  "bg-[var(--avatar-3)] text-white",
  "bg-[var(--avatar-4)] text-white",
  "bg-[var(--avatar-5)] text-white",
  "bg-[var(--avatar-6)] text-white",
  "bg-[var(--avatar-7)] text-white",
  "bg-[var(--avatar-8)] text-white",
] as const;

/** Return a deterministic warm muted avatar background + white text class for a user/DM ID. */
export function getAvatarTone(seed: string): string {
  const input = seed || "user";
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const index = (hash >>> 0) % AVATAR_TONE_CLASSES.length;
  return AVATAR_TONE_CLASSES[index]!;
}
