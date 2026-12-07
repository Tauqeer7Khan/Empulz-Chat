import type { ReactNode } from "react";
import { X } from "lucide-react";
import { Button } from "./button";

export interface DrawerShellProps {
  ariaLabel: string;
  testId?: string;
  icon?: ReactNode;
  title: ReactNode;
  titleBadge?: ReactNode;
  subtitle?: ReactNode;
  headerActions?: ReactNode;
  closeAriaLabel: string;
  onClose: () => void;
  scrollable?: boolean;
  bodyClassName?: string;
  children: ReactNode;
}

export function DrawerShell({
  ariaLabel,
  testId,
  icon,
  title,
  titleBadge,
  subtitle,
  headerActions,
  closeAriaLabel,
  onClose,
  scrollable = true,
  bodyClassName = "flex-1 overflow-y-auto p-4 space-y-3",
  children,
}: DrawerShellProps) {
  return (
    <aside
      aria-label={ariaLabel}
      data-testid={testId}
      className="w-full sm:w-[396px] shrink-0 h-full border-l border-[var(--border-hairline)] bg-surface flex flex-col min-h-0 overflow-hidden"
    >
      <div className="h-[52px] border-b border-[var(--border-hairline)] flex items-center justify-between gap-2 px-4 shrink-0 sticky top-0 z-10 bg-surface">
        <div className="flex items-center gap-2 min-w-0">
          {icon}
          <div className="min-w-0">
            <div className="flex items-center gap-2 min-w-0">
              <h2 className="font-display font-semibold text-[15px] text-[var(--text-primary)] leading-tight truncate">
                {title}
              </h2>
              {titleBadge}
            </div>
            {subtitle && (
              <p className="font-mono text-[11px] text-[var(--text-muted)] truncate">{subtitle}</p>
            )}
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {headerActions}
          <Button variant="ghost" size="icon" aria-label={closeAriaLabel} onClick={onClose}>
            <X className="h-4 w-4" />
          </Button>
        </div>
      </div>

      {scrollable ? <div className={bodyClassName}>{children}</div> : children}
    </aside>
  );
}
