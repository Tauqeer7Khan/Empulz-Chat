import React from "react";
import { Navigate, Outlet, useLocation, useSearchParams } from "react-router";
import { BRAND_NAME } from "@empulz/shared";
import { useAuthStore } from "../stores/auth";

export function sanitizeNext(next: string | null | undefined): string {
  if (!next) return "/";
  // Accept ONLY internal paths (starts with single '/', not '//', no scheme/colon)
  if (next.startsWith("/") && !next.startsWith("//") && !next.includes(":")) {
    return next;
  }
  return "/";
}

export function SplashScreen() {
  return (
    <div
      role="status"
      aria-label="Loading application"
      className="flex flex-col items-center justify-center min-h-screen bg-background text-text p-4"
    >
      <div className="flex flex-col items-center gap-4 animate-pulse">
        <div className="h-12 w-12 rounded-xl bg-primary text-primary-foreground flex items-center justify-center text-xl font-black shadow-lg">
          E
        </div>
        <div className="text-sm font-semibold tracking-wide text-muted">{BRAND_NAME}</div>
      </div>
      <span className="sr-only">Loading application state...</span>
    </div>
  );
}

export function ProtectedRoute({ children }: { children?: React.ReactNode }) {
  const status = useAuthStore((s) => s.status);
  const location = useLocation();

  if (status === "bootstrapping") {
    return <SplashScreen />;
  }

  if (status === "guest") {
    const currentPath = location.pathname + location.search;
    const safeNext = sanitizeNext(currentPath);
    const target = safeNext === "/" ? "/login" : `/login?next=${encodeURIComponent(safeNext)}`;
    return <Navigate to={target} replace />;
  }

  return children ? <>{children}</> : <Outlet />;
}

export function GuestRoute({ children }: { children?: React.ReactNode }) {
  const status = useAuthStore((s) => s.status);
  const [searchParams] = useSearchParams();

  if (status === "bootstrapping") {
    return <SplashScreen />;
  }

  if (status === "authed") {
    const target = sanitizeNext(searchParams.get("next"));
    return <Navigate to={target} replace />;
  }

  return children ? <>{children}</> : <Outlet />;
}
