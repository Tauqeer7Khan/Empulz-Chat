import React, { useEffect } from "react";
import {
  Outlet,
  Link,
  Navigate,
  useLocation,
  useNavigate,
  useNavigationType,
  Routes,
  Route,
} from "react-router";
import { LogOut, X } from "lucide-react";
import { BRAND_NAME } from "@empulz/shared";
import { ThemeToggle } from "./components/theme-toggle";
import { MessagePopups } from "./components/messages/message-popups";
import { SkipLink } from "./components/skip-link";
import {
  ProtectedRoute,
  GuestRoute,
  SplashScreen,
  useGuestPageWaiting,
} from "./components/route-guards";
import { useAuthStore } from "./stores/auth";
import { useUiStore } from "./stores/ui";
import { signOut } from "./lib/sign-out";
import { StatusView } from "./views/status-view";
import { NotFoundView } from "./views/not-found-view";
import { LandingView } from "./views/landing-view";
import { LoginView } from "./views/login-view";
import { SignupView } from "./views/signup-view";
import { ForgotPasswordView } from "./views/forgot-password-view";
import { ResetPasswordView } from "./views/reset-password-view";
import { ProfileView } from "./views/profile-view";
import { RootRedirectView } from "./views/root-redirect-view";
import { OnboardingView } from "./views/onboarding-view";
import { InviteView } from "./views/invite-view";
import { AcceptInviteView } from "./views/accept-invite-view";
import { VerifyEmailView } from "./views/verify-email-view";
import { WorkspaceShell } from "./views/workspace-shell";
import { WorkspaceSettingsView } from "./views/workspace-settings-view";
import { TermsView } from "./views/terms-view";
import { AvatarContent } from "./components/ui/avatar-content";
import { PrivacyView } from "./views/privacy-view";

function SettingsRedirect() {
  const location = useLocation();
  return <Navigate to={`/settings/profile${location.search}`} replace />;
}

/**
 * "/" is the public landing page. Opening it (typed address, bookmark, reload, back button)
 * signs the user out. Links and redirects inside the app also use "/" to mean "my workspace",
 * so those still go to the chat.
 */
function RootEntryView() {
  const status = useAuthStore((s) => s.status);
  const isWaiting = useGuestPageWaiting();
  const wasOpened = useNavigationType() === "POP";
  const mustSignOut = wasOpened && status === "authed";

  useEffect(() => {
    if (mustSignOut) void signOut();
  }, [mustSignOut]);

  if (wasOpened) {
    return <LandingView />;
  }
  if (isWaiting) {
    return <SplashScreen />;
  }
  if (status === "authed") {
    return <RootRedirectView />;
  }
  return <LandingView />;
}

export function RootLayout() {
  const location = useLocation();
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const status = useAuthStore((s) => s.status);
  const toast = useUiStore((s) => s.toast);
  const dismissToast = useUiStore((s) => s.dismissToast);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => {
      dismissToast();
    }, 6000);
    return () => window.clearTimeout(timer);
  }, [toast, dismissToast]);

  const handleLogout = async () => {
    await signOut();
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

  const isWorkspaceRoute = location.pathname.startsWith("/w/");

  return (
    <div className="flex flex-col h-dvh overflow-hidden overflow-x-hidden text-text safe-area-shell">
      <SkipLink />
      {/* Top Application Bar (hidden on workspace routes so the 3-pane shell fills the viewport) */}
      {!isWorkspaceRoute && (
        <header className="min-h-12 border-b border-[var(--glass-edge)] bg-[var(--bg-sidebar)] px-2.5 sm:px-4 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 sm:gap-4 min-w-0">
            <Link
              to="/"
              className="flex items-center gap-2 font-bold text-sm tracking-tight text-text hover:text-primary transition-colors focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:outline-none rounded shrink-0"
            >
              <div className="brand-fill h-6 w-6 rounded-lg flex items-center justify-center text-xs font-black">
                E
              </div>
              <span className="hidden sm:inline">{BRAND_NAME}</span>
            </Link>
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
                    <AvatarContent userId={user.id}>{userInitials}</AvatarContent>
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
      )}

      <MessagePopups />

      {/* Global Toast Banner */}
      {toast ? (
        <div
          role={toast.variant === "error" ? "alert" : "status"}
          className={`fixed bottom-4 right-4 z-50 flex items-center gap-3 rounded-lg border px-4 py-2.5 text-sm shadow-lg ${
            toast.variant === "error"
              ? "border-danger/30 bg-surface text-danger"
              : "border-border bg-surface text-text"
          }`}
        >
          <span>{toast.message}</span>
          {toast.actionLabel && toast.onAction ? (
            <button
              type="button"
              onClick={() => {
                toast.onAction?.();
                dismissToast();
              }}
              className="rounded px-2 py-0.5 text-xs font-semibold text-primary hover:bg-[var(--accent-primary-soft)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring cursor-pointer"
            >
              {toast.actionLabel}
            </button>
          ) : null}
          <button
            type="button"
            onClick={dismissToast}
            aria-label="Dismiss notification"
            className="rounded p-0.5 text-muted hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : null}

      {/* Main Outlet */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        <Outlet />
      </div>
    </div>
  );
}

export function AppRoutes() {
  return (
    <Routes>
      {/* Public marketing landing page */}
      <Route path="/welcome" element={<LandingView />} />
      <Route path="/" element={<RootEntryView />} />

      {/* Guest-only routes: /login, /signup */}
      <Route element={<GuestRoute />}>
        <Route path="/login" element={<LoginView />} />
        <Route path="/signup" element={<SignupView />} />
      </Route>
      <Route path="/forgot-password" element={<ForgotPasswordView />} />
      <Route path="/reset-password" element={<ResetPasswordView />} />
      <Route path="/termsofconditions" element={<TermsView />} />
      <Route path="/privacypolicy" element={<PrivacyView />} />

      {/* Root layout routes */}
      <Route element={<RootLayout />}>
        {/* Invite link handler strips URL fragment token before auth redirect */}
        <Route path="/invite" element={<InviteView />} />
        <Route path="/invite/:token" element={<AcceptInviteView />} />

        {/* Protected routes */}
        <Route element={<ProtectedRoute />}>
          <Route path="/onboarding" element={<OnboardingView />} />
          <Route path="/w/:workspaceId" element={<WorkspaceShell />} />
          <Route path="/w/:workspaceId/c/:channelId" element={<WorkspaceShell />} />
          <Route path="/w/:workspaceId/settings" element={<WorkspaceSettingsView />} />
          <Route path="/settings" element={<SettingsRedirect />} />
          <Route path="/settings/profile" element={<ProfileView />} />
        </Route>

        {/* Public routes */}
        <Route path="/verify-email" element={<VerifyEmailView />} />
        <Route path="/status" element={<StatusView />} />
        <Route path="*" element={<NotFoundView />} />
      </Route>
    </Routes>
  );
}
