import { Outlet, Link, useLocation } from "react-router";
import { Activity, MessageSquare } from "lucide-react";
import { BRAND_NAME } from "@empulz/shared";
import { ThemeToggle } from "./components/theme-toggle";
import { SkipLink } from "./components/skip-link";

export function RootLayout() {
  const location = useLocation();

  return (
    <div className="flex flex-col h-screen overflow-hidden bg-background text-text">
      <SkipLink />
      {/* Top Application Bar */}
      <header className="h-12 border-b border-border bg-surface px-4 flex items-center justify-between shrink-0">
        <div className="flex items-center gap-4">
          <Link
            to="/"
            className="flex items-center gap-2 font-bold text-sm tracking-tight text-text hover:text-primary transition-colors focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:outline-none rounded"
          >
            <div className="h-6 w-6 rounded bg-primary text-primary-foreground flex items-center justify-center text-xs font-black">
              E
            </div>
            <span>{BRAND_NAME}</span>
          </Link>
          <nav aria-label="Main Navigation" className="flex items-center gap-1 text-xs">
            <Link
              to="/"
              className={`px-2.5 py-1.5 rounded-md font-medium transition-colors focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:outline-none ${
                location.pathname === "/"
                  ? "bg-surface/80 text-primary font-semibold"
                  : "text-muted hover:text-text hover:bg-surface/40"
              }`}
            >
              <span className="flex items-center gap-1.5">
                <MessageSquare className="h-3.5 w-3.5" />
                Chat Shell
              </span>
            </Link>
            <Link
              to="/status"
              className={`px-2.5 py-1.5 rounded-md font-medium transition-colors focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:outline-none ${
                location.pathname === "/status"
                  ? "bg-surface/80 text-primary font-semibold"
                  : "text-muted hover:text-text hover:bg-surface/40"
              }`}
            >
              <span className="flex items-center gap-1.5">
                <Activity className="h-3.5 w-3.5" />
                System Status
              </span>
            </Link>
          </nav>
        </div>

        <div className="flex items-center gap-2">
          <ThemeToggle />
        </div>
      </header>

      {/* Main Outlet */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        <Outlet />
      </div>
    </div>
  );
}
