import type { CSSProperties } from "react";

export interface RolePillProps {
  role: string;
  color?: string;
}

function buildCustomRoleStyle(color: string): CSSProperties {
  if (/^#[0-9a-fA-F]{6}$/.test(color)) {
    return {
      color,
      borderColor: `${color}59`,
      backgroundColor: `${color}26`,
    };
  }
  return {
    color,
    borderColor: color,
  };
}

/** Compact uppercase badge used in both the members drawer and message headers. */
export function RolePill({ role, color }: RolePillProps) {
  const baseClass =
    "px-1.5 py-0.5 rounded font-mono text-[10px] uppercase tracking-wider font-semibold border leading-none";

  if (color) {
    return (
      <span className={baseClass} style={buildCustomRoleStyle(color)}>
        {role}
      </span>
    );
  }

  const normalized = role.toLowerCase();
  const tone =
    normalized === "owner"
      ? "bg-indigo-500/20 text-indigo-300 border-indigo-500/35"
      : normalized === "admin"
        ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
        : "bg-white/[0.04] text-[var(--text-secondary)] border-[var(--border-hairline)]";

  return <span className={`${baseClass} ${tone}`}>{role}</span>;
}
