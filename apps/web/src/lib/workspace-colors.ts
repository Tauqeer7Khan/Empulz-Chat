export interface WorkspaceBadgeTone {
  active: string;
  inactive: string;
  indicator: string;
}

export const WORKSPACE_BADGE_PALETTE: readonly WorkspaceBadgeTone[] = [
  {
    active: "bg-indigo-600 text-white shadow-xs ring-2 ring-indigo-400/70 rounded-xl",
    inactive:
      "bg-indigo-500/20 text-indigo-200 hover:bg-indigo-500/30 hover:text-white hover:rounded-xl",
    indicator: "bg-indigo-500",
  },
  {
    active: "bg-emerald-600 text-white shadow-xs ring-2 ring-emerald-400/70 rounded-xl",
    inactive:
      "bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/30 hover:text-white hover:rounded-xl",
    indicator: "bg-emerald-500",
  },
  {
    active: "bg-amber-600 text-white shadow-xs ring-2 ring-amber-400/70 rounded-xl",
    inactive:
      "bg-amber-500/20 text-amber-200 hover:bg-amber-500/30 hover:text-white hover:rounded-xl",
    indicator: "bg-amber-500",
  },
  {
    active: "bg-rose-600 text-white shadow-xs ring-2 ring-rose-400/70 rounded-xl",
    inactive: "bg-rose-500/20 text-rose-200 hover:bg-rose-500/30 hover:text-white hover:rounded-xl",
    indicator: "bg-rose-500",
  },
  {
    active: "bg-cyan-600 text-white shadow-xs ring-2 ring-cyan-400/70 rounded-xl",
    inactive: "bg-cyan-500/20 text-cyan-200 hover:bg-cyan-500/30 hover:text-white hover:rounded-xl",
    indicator: "bg-cyan-500",
  },
  {
    active: "bg-violet-600 text-white shadow-xs ring-2 ring-violet-400/70 rounded-xl",
    inactive:
      "bg-violet-500/20 text-violet-200 hover:bg-violet-500/30 hover:text-white hover:rounded-xl",
    indicator: "bg-violet-500",
  },
  {
    active: "bg-sky-600 text-white shadow-xs ring-2 ring-sky-400/70 rounded-xl",
    inactive: "bg-sky-500/20 text-sky-200 hover:bg-sky-500/30 hover:text-white hover:rounded-xl",
    indicator: "bg-sky-500",
  },
  {
    active: "bg-orange-600 text-white shadow-xs ring-2 ring-orange-400/70 rounded-xl",
    inactive:
      "bg-orange-500/20 text-orange-200 hover:bg-orange-500/30 hover:text-white hover:rounded-xl",
    indicator: "bg-orange-500",
  },
];

/** Return a deterministic badge color tone derived from a workspace ID or name. */
export function getWorkspaceBadgeTone(seed: string): WorkspaceBadgeTone {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const index = (hash >>> 0) % WORKSPACE_BADGE_PALETTE.length;
  return WORKSPACE_BADGE_PALETTE[index]!;
}
