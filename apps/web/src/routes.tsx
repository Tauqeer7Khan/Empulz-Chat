import React from "react";
import { Outlet, Link, useLocation, useNavigate } from "react-router";
import { Activity, LogOut, MessageSquare } from "lucide-react";
import { BRAND_NAME } from "@empulz/shared";
import { ThemeToggle } from "./components/theme-toggle";
import { SkipLink } from "./components/skip-link";
import { useAuthStore } from "./stores/auth";
import { queryClient } from "./lib/query-client";

export function RootLayout() {
  const location = useLocation();
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const status = useAuthStore((s) => s.status);
  const logout = useAuthStore((s) => s.logout);

  const handleLogout = async () => {
    await logout();
    queryClient.clear();
    navigate("/login");
  };

  const userInitials = user?.displayName
    ? user.displayName
        .split(" ")
        .map((n) => n[0])
        .join("")
        .slice(0, 2)
        .toUpperCase()
    : "U";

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

        <div className="flex items-center gap-3">
          <ThemeToggle />

          {/* User Menu / Auth Controls */}
          {status === "authed" && user ? (
            <div className="flex items-center gap-2 pl-2 border-l border-border">
              <Link
                to="/settings/profile"
                className="flex items-center gap-2 py-1 px-2 rounded-lg hover:bg-surface border border-transparent hover:border-border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring text-xs text-text font-medium"
                aria-label={`Profile settings for ${user.displayName}`}
              >
                <div className="h-6 w-6 rounded-full bg-primary/10 border border-primary/20 text-primary flex items-center justify-center text-xs font-bold shrink-0">
                  {userInitials}
                </div>
                <span className="hidden sm:inline-block max-w-[120px] truncate">
                  {user.displayName}
                </span>
              </Link>
              <button
                type="button"
                onClick={handleLogout}
                className="p-1.5 rounded-lg text-muted hover:text-danger hover:bg-danger/10 border border-transparent hover:border-danger/20 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring cursor-pointer"
                aria-label="Log out"
                title="Log out"
              >
                <LogOut className="h-4 w-4" />
              </button>
            </div>
          ) : status === "guest" ? (
            <div className="flex items-center gap-2 pl-2 border-l border-border">
              <Link
                to="/login"
                className="text-xs font-semibold px-2.5 py-1.5 rounded-lg bg-primary hover:bg-primary/90 text-primary-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
              >
                Sign In
              </Link>
            </div>
          ) : null}
        </div>
      </header>

      {/* Main Outlet */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        <Outlet />
      </div>
    </div>
  );
}
