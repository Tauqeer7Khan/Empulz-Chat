import React, { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { Crown, Loader2, Shield, ShieldCheck, User } from "lucide-react";
import { AuthAlertBanner } from "../components/auth/auth-shell";
import { sanitizeNext } from "../components/route-guards";
import { ApiError } from "../lib/api-client";
import { useAuthStore } from "../stores/auth";
import {
  fetchLoginDemoStatus,
  loginWithDemoRole,
  type LoginDemoRoleKey,
  type LoginDemoRoleSummary,
} from "./api";

const ROLE_ICON: Record<LoginDemoRoleKey, typeof Crown> = {
  owner: Crown,
  admin: ShieldCheck,
  moderator: Shield,
  member: User,
};

const ROLE_ACCENT: Record<LoginDemoRoleKey, string> = {
  owner: "text-indigo-400",
  admin: "text-emerald-400",
  moderator: "text-amber-400",
  member: "text-sky-400",
};

function formatLoginDemoError(err: unknown): { message: string; requestId?: string } {
  if (err instanceof ApiError) {
    if (err.code === "LOGIN_DEMO_NOT_SEEDED") {
      return {
        message: "Login Demo is not seeded yet. Run pnpm login-demo:seed.",
        requestId: err.requestId,
      };
    }
    if (err.statusCode === 429) {
      return {
        message: "Too many attempts, try again shortly.",
        requestId: err.requestId,
      };
    }
    return {
      message: "Unable to sign in with Login Demo. Please try again.",
      requestId: err.requestId,
    };
  }
  return {
    message: "Unable to sign in with Login Demo. Please try again.",
  };
}

export function LoginDemoPanel() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const setAuth = useAuthStore((s) => s.setAuth);

  const [roles, setRoles] = useState<LoginDemoRoleSummary[] | null>(null);
  const [pendingRole, setPendingRole] = useState<LoginDemoRoleKey | null>(null);
  const [demoError, setDemoError] = useState<{ message: string; requestId?: string } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    void fetchLoginDemoStatus(controller.signal).then((status) => {
      if (!active || !status?.enabled) return;
      setRoles(status.roles);
    });

    return () => {
      active = false;
      controller.abort();
    };
  }, []);

  if (!roles || roles.length === 0) {
    return null;
  }

  const nextParam = searchParams.get("next");

  const handleRoleLogin = async (roleKey: LoginDemoRoleKey) => {
    if (pendingRole !== null) return;

    setDemoError(null);
    setPendingRole(roleKey);
    try {
      const data = await loginWithDemoRole(roleKey);
      setAuth(data.accessToken, data.user);
      navigate(sanitizeNext(nextParam), { replace: true });
    } catch (err) {
      setDemoError(formatLoginDemoError(err));
    } finally {
      setPendingRole(null);
    }
  };

  return (
    <section aria-label="Login Demo" className="space-y-3 pt-1">
      <div className="flex items-center gap-3 select-none">
        <div className="flex-1 h-px bg-[var(--border-hairline)]" />
        <span className="font-mono text-[10.5px] font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)]">
          OR 1-CLICK ROLE DEMO
        </span>
        <div className="flex-1 h-px bg-[var(--border-hairline)]" />
      </div>

      {demoError && <AuthAlertBanner message={demoError.message} requestId={demoError.requestId} />}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        {roles.map((role) => {
          const Icon = ROLE_ICON[role.key] ?? User;
          const iconClass = ROLE_ACCENT[role.key] ?? "text-indigo-400";
          const isThisPending = pendingRole === role.key;

          return (
            <button
              key={role.key}
              type="button"
              disabled={pendingRole !== null}
              aria-busy={isThisPending}
              aria-label={`Sign in as ${role.label}`}
              onClick={() => void handleRoleLogin(role.key)}
              className="flex flex-col items-start gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)] hover:border-indigo-500/40 px-3 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
            >
              <div className="flex items-center justify-between w-full gap-1.5">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                  {isThisPending ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-400" />
                  ) : (
                    <Icon className={`h-3.5 w-3.5 ${iconClass}`} aria-hidden="true" />
                  )}
                  <span>{role.label}</span>
                </span>
              </div>
              <span className="text-[11px] text-[var(--text-muted)] line-clamp-1">
                {isThisPending ? "Signing in..." : role.description}
              </span>
            </button>
          );
        })}
      </div>

      <p className="text-center text-[11px] text-[var(--text-muted)] pt-1">
        Concept project built by Tauqeer Khan for Empulz
      </p>
    </section>
  );
}
