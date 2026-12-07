import { useEffect, useState } from "react";
import { startRegistration } from "@simplewebauthn/browser";
import { Fingerprint, Loader2, Plus, Trash2 } from "lucide-react";
import { apiClient } from "../../lib/api-client";
import { formatAuthErrorMessage, type FormattedAuthError } from "../../lib/error-formatter";
import { Button } from "../ui/button";
import { AuthAlertBanner } from "./auth-shell";

export interface PasskeySummary {
  id: string;
  credentialId: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
}

export function PasskeysCard() {
  const [passkeys, setPasskeys] = useState<PasskeySummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [error, setError] = useState<FormattedAuthError | null>(null);

  useEffect(() => {
    let active = true;
    apiClient<{ passkeys: PasskeySummary[] }>("/auth/passkeys")
      .then((res) => {
        if (active) setPasskeys(res.passkeys ?? []);
      })
      .catch(() => {
        if (active) setPasskeys([]);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleAddPasskey = async () => {
    if (adding) return;
    setError(null);
    setAdding(true);
    try {
      const options = await apiClient<Parameters<typeof startRegistration>[0]["optionsJSON"]>(
        "/auth/passkeys/register-options",
        { method: "POST" },
      );
      const regResponse = await startRegistration({ optionsJSON: options });
      const verified = await apiClient<{ ok: true; passkey: PasskeySummary }>(
        "/auth/passkeys/register-verify",
        {
          method: "POST",
          body: JSON.stringify({ response: regResponse }),
        },
      );
      setPasskeys((prev) => [verified.passkey, ...prev]);
    } catch (err) {
      setError(formatAuthErrorMessage(err));
    } finally {
      setAdding(false);
    }
  };

  const handleDeletePasskey = async (id: string) => {
    if (deletingId) return;
    setError(null);
    setDeletingId(id);
    try {
      await apiClient<{ ok: boolean }>(`/auth/passkeys/${id}`, { method: "DELETE" });
      setPasskeys((prev) => prev.filter((p) => p.id !== id));
    } catch (err) {
      setError(formatAuthErrorMessage(err));
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <section
      aria-labelledby="passkeys-heading"
      className="bg-surface border border-[var(--border-hairline)] rounded-[var(--radius-card)] p-4 sm:p-6 shadow-sm space-y-4"
    >
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Fingerprint className="h-4 w-4 text-primary" />
            <h2
              id="passkeys-heading"
              className="font-display text-[17px] font-semibold text-[var(--text-primary)]"
            >
              Passkeys / Biometrics
            </h2>
          </div>
          <p className="text-xs text-[var(--text-muted)]">
            Sign in faster and more securely using Touch ID, Face ID, or a hardware security key.
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          disabled={adding || loading}
          onClick={() => void handleAddPasskey()}
          className="gap-1.5 shrink-0 w-full sm:w-auto min-h-[40px] sm:min-h-0"
        >
          {adding ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Plus className="h-3.5 w-3.5" />
          )}
          Add Passkey
        </Button>
      </div>

      {error && <AuthAlertBanner message={error.message} requestId={error.requestId} />}

      {loading ? (
        <div className="text-xs text-[var(--text-muted)] flex items-center gap-2">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          Loading passkeys...
        </div>
      ) : passkeys.length === 0 ? (
        <div className="p-4 rounded-lg border border-dashed border-[var(--border-hairline)] text-xs text-[var(--text-muted)] text-center">
          No passkeys registered yet.
        </div>
      ) : (
        <ul className="space-y-2">
          {passkeys.map((pk) => (
            <li
              key={pk.id}
              className="flex items-center justify-between gap-3 px-3 py-2.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-hairline)]"
            >
              <div className="min-w-0">
                <div className="text-xs font-semibold text-[var(--text-primary)] truncate">
                  {pk.name}
                </div>
                <div className="font-mono text-[11px] text-[var(--text-muted)]">
                  Added {new Date(pk.createdAt).toLocaleDateString()}
                  {pk.lastUsedAt
                    ? ` • Last used ${new Date(pk.lastUsedAt).toLocaleDateString()}`
                    : ""}
                </div>
              </div>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                aria-label={`Delete ${pk.name}`}
                disabled={deletingId === pk.id}
                onClick={() => void handleDeletePasskey(pk.id)}
                className="text-danger hover:bg-[var(--status-danger-soft)] h-7 px-2"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
