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
    normalized === "owner" || normalized === "admin"
      ? "bg-[var(--accent-primary-soft)] text-primary border-primary/35"
      : normalized === "moderator"
        ? "bg-[var(--status-info-soft)] text-info border-info/30"
        : normalized === "guest"
          ? "bg-[var(--status-warning-soft)] text-warning border-[var(--status-warning)]/30"
          : "bg-[var(--bg-hover)] text-[var(--text-secondary)] border-[var(--border-hairline)]";

  return <span className={`${baseClass} ${tone}`}>{role}</span>;
}
