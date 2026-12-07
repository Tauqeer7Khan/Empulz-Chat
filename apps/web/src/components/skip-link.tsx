export function SkipLink() {
  return (
    <a
      href="#main-content"
      className="sr-only focus:not-sr-only focus:fixed focus:top-4 focus:left-4 focus:z-50 focus:px-4 focus:py-2 focus:bg-primary focus:text-primary-foreground focus:rounded-[var(--radius-control)] focus:shadow-[var(--shadow-md)] focus:outline-none focus:ring-2 focus:ring-focus-ring"
    >
      Skip to content
    </a>
  );
}
