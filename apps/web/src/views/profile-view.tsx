import React, { useState, useRef } from "react";
import { Link } from "react-router";
import { ArrowLeft, CheckCircle2, Loader2, User } from "lucide-react";
import { displayNameSchema } from "@empulz/shared";
import { useAuthStore, type AuthUser } from "../stores/auth";
import { apiClient } from "../lib/api-client";
import { formatAuthErrorMessage, type FormattedAuthError } from "../lib/error-formatter";
import { ActiveSessionsCard } from "../components/auth/active-sessions-card";
import { ChangePasswordCard } from "../components/auth/change-password-card";
import { PushNotificationsCard } from "../components/auth/push-notifications-card";

interface UpdateUserResponse {
  user: AuthUser;
}

export function ProfileView() {
  const user = useAuthStore((s) => s.user);
  const setUser = useAuthStore((s) => s.setUser);

  const [displayName, setDisplayName] = useState(user?.displayName || "");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [formError, setFormError] = useState<FormattedAuthError | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const displayNameRef = useRef<HTMLInputElement>(null);

  const isUnchanged = displayName.trim() === (user?.displayName || "").trim();

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (isSubmitting || isUnchanged) return;

    setFieldError(null);
    setFormError(null);
    setSuccessMessage(null);

    const result = displayNameSchema.safeParse(displayName);
    if (!result.success) {
      setFieldError(result.error.issues[0]?.message || "Invalid display name");
      displayNameRef.current?.focus();
      return;
    }

    setIsSubmitting(true);
    try {
      const data = await apiClient<UpdateUserResponse>("/me", {
        method: "PATCH",
        body: JSON.stringify({ displayName: result.data }),
      });

      setUser(data.user);
      setSuccessMessage("Profile updated successfully");
    } catch (err) {
      setFormError(formatAuthErrorMessage(err));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto bg-background p-6">
      <div className="max-w-xl mx-auto space-y-6">
        {/* Navigation / Header */}
        <div className="flex items-center gap-3 border-b border-border pb-4">
          <Link
            to="/"
            className="p-1.5 rounded-lg text-muted hover:text-text hover:bg-surface border border-transparent hover:border-border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
            aria-label="Back to chat"
          >
            <ArrowLeft className="h-4 w-4" />
          </Link>
          <div>
            <h1 className="text-xl font-bold tracking-tight text-text">Profile Settings</h1>
            <p className="text-xs text-muted">Manage your personal account profile details</p>
          </div>
        </div>

        {/* Feedback Messages */}
        {successMessage && (
          <div
            role="status"
            className="p-3.5 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-600 dark:text-emerald-400 text-sm flex items-center gap-2"
          >
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{successMessage}</span>
          </div>
        )}

        {formError && (
          <div
            role="alert"
            className="p-3.5 rounded-lg bg-danger/10 border border-danger/30 text-danger text-sm flex flex-col gap-1"
          >
            <span>{formError.message}</span>
            {formError.requestId && (
              <span className="text-xs text-muted font-mono">
                Request ID: {formError.requestId}
              </span>
            )}
          </div>
        )}

        {/* Profile Card */}
        <div className="bg-surface border border-border rounded-xl p-6 space-y-6 shadow-sm">
          {/* Avatar representation */}
          <div className="flex items-center gap-4">
            <div className="h-16 w-16 rounded-full bg-primary/10 border border-primary/20 text-primary flex items-center justify-center text-xl font-bold">
              {user?.displayName ? (
                user.displayName
                  .split(" ")
                  .map((n) => n[0])
                  .join("")
                  .slice(0, 2)
                  .toUpperCase()
              ) : (
                <User className="h-8 w-8 text-primary" />
              )}
            </div>
            <div>
              <p className="text-sm font-semibold text-text">{user?.displayName || "User"}</p>
              <p className="text-xs text-muted font-mono">{user?.email || "No email"}</p>
            </div>
          </div>

          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            {/* Email Field (Read-only) */}
            <div className="space-y-1.5">
              <label htmlFor="email" className="block text-xs font-semibold text-text">
                Email Address
              </label>
              <input
                id="email"
                type="email"
                disabled
                value={user?.email || ""}
                className="w-full px-3 py-2 rounded-lg bg-background/50 border border-border text-sm text-muted cursor-not-allowed select-none"
              />
              <p className="text-xs text-muted">Email address cannot be changed.</p>
            </div>

            {/* Display Name Field (Editable) */}
            <div className="space-y-1.5">
              <label htmlFor="displayName" className="block text-xs font-semibold text-text">
                Display Name
              </label>
              <input
                ref={displayNameRef}
                id="displayName"
                name="displayName"
                type="text"
                required
                aria-invalid={!!fieldError}
                aria-describedby={fieldError ? "displayName-error" : undefined}
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                className={`w-full px-3 py-2 rounded-lg bg-surface border text-sm text-text placeholder-muted transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
                  fieldError ? "border-danger focus-visible:ring-danger" : "border-border"
                }`}
                placeholder="Your display name"
              />
              {fieldError && (
                <p
                  id="displayName-error"
                  role="alert"
                  className="text-xs text-danger font-medium mt-1"
                >
                  {fieldError}
                </p>
              )}
            </div>

            {/* Save Button */}
            <div className="pt-2">
              <button
                type="submit"
                disabled={isSubmitting || isUnchanged}
                aria-busy={isSubmitting}
                className="py-2.5 px-5 rounded-lg bg-primary hover:bg-primary/90 text-primary-foreground font-semibold text-sm transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 cursor-pointer"
              >
                {isSubmitting ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>Saving...</span>
                  </>
                ) : (
                  <span>Save Changes</span>
                )}
              </button>
            </div>
          </form>
        </div>

        {/* Notifications / Security & Password / Active Sessions */}
        <PushNotificationsCard />
        <ChangePasswordCard />
        <ActiveSessionsCard />
      </div>
    </div>
  );
}
