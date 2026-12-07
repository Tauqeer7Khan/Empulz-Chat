import React, { useEffect, useState } from "react";
import { Check, Copy, Download, Loader2, ShieldCheck, ShieldOff } from "lucide-react";
import { apiClient } from "../../lib/api-client";
import { formatAuthErrorMessage, type FormattedAuthError } from "../../lib/error-formatter";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../ui/dialog";
import { AuthAlertBanner, AUTH_LABEL_CLASS, authInputClass } from "./auth-shell";

interface MfaStatusResponse {
  totpEnabled: boolean;
  recoveryCodesRemaining: number;
}

interface MfaSetupResponse {
  secret: string;
  otpauthUrl: string;
  qrCodeDataUrl: string;
}

interface MfaEnableResponse {
  enabled: true;
  recoveryCodes: string[];
}

export function TwoFactorCard() {
  const [status, setStatus] = useState<MfaStatusResponse | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [setupOpen, setSetupOpen] = useState(false);
  const [setupData, setSetupData] = useState<MfaSetupResponse | null>(null);
  const [verifyCode, setVerifyCode] = useState("");
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [copiedSecret, setCopiedSecret] = useState(false);
  const [copiedCodes, setCopiedCodes] = useState(false);

  const [disableOpen, setDisableOpen] = useState(false);
  const [disablePassword, setDisablePassword] = useState("");
  const [disableCode, setDisableCode] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<FormattedAuthError | null>(null);

  useEffect(() => {
    let active = true;
    apiClient<MfaStatusResponse>("/auth/mfa/status")
      .then((res) => {
        if (active) setStatus(res);
      })
      .catch(() => {
        if (active) setStatus({ totpEnabled: false, recoveryCodesRemaining: 0 });
      })
      .finally(() => {
        if (active) setLoadingStatus(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const startSetup = async () => {
    setError(null);
    setRecoveryCodes(null);
    setVerifyCode("");
    setSubmitting(true);
    try {
      const data = await apiClient<MfaSetupResponse>("/auth/mfa/totp/setup", { method: "POST" });
      setSetupData(data);
      setSetupOpen(true);
    } catch (err) {
      setError(formatAuthErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleEnable = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);
    setSubmitting(true);
    try {
      const res = await apiClient<MfaEnableResponse>("/auth/mfa/totp/enable", {
        method: "POST",
        body: JSON.stringify({ code: verifyCode.trim() }),
      });
      setRecoveryCodes(res.recoveryCodes);
      setStatus({ totpEnabled: true, recoveryCodesRemaining: res.recoveryCodes.length });
    } catch (err) {
      setError(formatAuthErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleDisable = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);
    setSubmitting(true);
    try {
      await apiClient<{ ok: boolean }>("/auth/mfa/totp/disable", {
        method: "POST",
        body: JSON.stringify({
          password: disablePassword,
          code: disableCode.trim(),
        }),
      });
      setStatus({ totpEnabled: false, recoveryCodesRemaining: 0 });
      setDisableOpen(false);
      setDisablePassword("");
      setDisableCode("");
    } catch (err) {
      setError(formatAuthErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopySecret = async () => {
    if (!setupData?.secret) return;
    await navigator.clipboard?.writeText(setupData.secret);
    setCopiedSecret(true);
    window.setTimeout(() => setCopiedSecret(false), 1500);
  };

  const handleCopyRecoveryCodes = async () => {
    if (!recoveryCodes) return;
    await navigator.clipboard?.writeText(recoveryCodes.join("\n"));
    setCopiedCodes(true);
    window.setTimeout(() => setCopiedCodes(false), 1500);
  };

  const handleDownloadRecoveryCodes = () => {
    if (!recoveryCodes) return;
    const blob = new Blob([recoveryCodes.join("\n") + "\n"], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "empulz-recovery-codes.txt";
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <section
      aria-labelledby="two-factor-heading"
      className="bg-surface border border-[var(--border-hairline)] rounded-[var(--radius-card)] p-4 sm:p-6 shadow-sm space-y-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-primary" />
            <h2
              id="two-factor-heading"
              className="font-display text-[17px] font-semibold text-[var(--text-primary)]"
            >
              Two-Factor Authentication
            </h2>
          </div>
          <p className="text-xs text-[var(--text-muted)]">
            Protect your account with an authenticator app (TOTP) and one-time recovery codes.
          </p>
        </div>
        <span
          className={`px-2 py-0.5 rounded-full font-mono text-[11px] font-semibold ${
            status?.totpEnabled
              ? "bg-forest-soft text-forest border border-forest/30"
              : "bg-[var(--bg-elevated)] text-[var(--text-muted)] border border-[var(--border-hairline)]"
          }`}
        >
          {loadingStatus ? "Checking..." : status?.totpEnabled ? "Enabled" : "Disabled"}
        </span>
      </div>

      {error && !setupOpen && !disableOpen && (
        <AuthAlertBanner message={error.message} requestId={error.requestId} />
      )}

      {status?.totpEnabled && (
        <div className="text-xs text-[var(--text-secondary)]">
          Unused recovery codes remaining:{" "}
          <span className="font-mono font-semibold text-[var(--text-primary)]">
            {status.recoveryCodesRemaining}
          </span>
        </div>
      )}

      <div className="flex items-center gap-2">
        {status?.totpEnabled ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              setError(null);
              setDisableOpen(true);
            }}
            className="gap-1.5 text-danger border-danger/30 hover:bg-[var(--status-danger-soft)]"
          >
            <ShieldOff className="h-3.5 w-3.5" />
            Disable 2FA
          </Button>
        ) : (
          <Button
            type="button"
            size="sm"
            disabled={loadingStatus || submitting}
            onClick={() => void startSetup()}
            className="gap-1.5"
          >
            {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Enable 2FA
          </Button>
        )}
      </div>

      {/* Setup Modal */}
      <Dialog
        open={setupOpen}
        onOpenChange={(open) => {
          setSetupOpen(open);
          if (!open) setError(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {recoveryCodes ? "Save Your Recovery Codes" : "Set Up Two-Factor Authentication"}
            </DialogTitle>
            <DialogDescription>
              {recoveryCodes
                ? "Store these one-time recovery codes in a safe place. They will not be shown again."
                : "Scan the QR code with your authenticator app, then enter the 6-digit code."}
            </DialogDescription>
          </DialogHeader>

          {error && <AuthAlertBanner message={error.message} requestId={error.requestId} />}

          {recoveryCodes ? (
            <div className="space-y-4">
              <div
                data-testid="recovery-codes-grid"
                className="grid grid-cols-2 gap-2 p-3 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] font-mono text-xs text-[var(--text-primary)]"
              >
                {recoveryCodes.map((code) => (
                  <div key={code} className="px-2 py-1 rounded bg-[var(--bg-elevated)] text-center">
                    {code}
                  </div>
                ))}
              </div>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void handleCopyRecoveryCodes()}
                  className="gap-1.5"
                >
                  {copiedCodes ? (
                    <Check className="h-3.5 w-3.5" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  {copiedCodes ? "Copied" : "Copy codes"}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={handleDownloadRecoveryCodes}
                  className="gap-1.5"
                >
                  <Download className="h-3.5 w-3.5" />
                  Download .txt
                </Button>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => setSetupOpen(false)}
                  className="ml-auto"
                >
                  Done
                </Button>
              </div>
            </div>
          ) : setupData ? (
            <form onSubmit={handleEnable} className="space-y-4">
              <div className="flex justify-center">
                <img
                  src={setupData.qrCodeDataUrl}
                  alt="TOTP QR Code"
                  className="h-40 w-40 rounded-lg border border-[var(--border-hairline)] bg-white p-2"
                />
              </div>
              <div className="space-y-1">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  Manual Setup Key
                </span>
                <div className="flex items-center gap-2">
                  <code className="flex-1 px-2.5 py-1.5 rounded bg-[var(--bg-canvas)] border border-[var(--border-hairline)] font-mono text-xs break-all">
                    {setupData.secret}
                  </code>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    aria-label="Copy secret"
                    onClick={() => void handleCopySecret()}
                  >
                    {copiedSecret ? (
                      <Check className="h-3.5 w-3.5" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                  </Button>
                </div>
              </div>
              <div className="space-y-1.5">
                <label htmlFor="mfa-enable-code" className={AUTH_LABEL_CLASS}>
                  6-Digit Verification Code
                </label>
                <input
                  id="mfa-enable-code"
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  required
                  value={verifyCode}
                  onChange={(e) => setVerifyCode(e.target.value)}
                  className={authInputClass(false)}
                  placeholder="123456"
                />
              </div>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" onClick={() => setSetupOpen(false)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={submitting}>
                  {submitting ? "Verifying..." : "Verify & Enable"}
                </Button>
              </div>
            </form>
          ) : null}
        </DialogContent>
      </Dialog>

      {/* Disable Modal */}
      <Dialog
        open={disableOpen}
        onOpenChange={(open) => {
          setDisableOpen(open);
          if (!open) setError(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Disable Two-Factor Authentication</DialogTitle>
            <DialogDescription>
              Confirm your password and a 6-digit TOTP or recovery code to disable 2FA.
            </DialogDescription>
          </DialogHeader>
          {error && <AuthAlertBanner message={error.message} requestId={error.requestId} />}
          <form onSubmit={handleDisable} className="space-y-4">
            <div className="space-y-1.5">
              <label htmlFor="mfa-disable-password" className={AUTH_LABEL_CLASS}>
                Current Password
              </label>
              <input
                id="mfa-disable-password"
                type="password"
                required
                value={disablePassword}
                onChange={(e) => setDisablePassword(e.target.value)}
                className={authInputClass(false)}
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="mfa-disable-code" className={AUTH_LABEL_CLASS}>
                Authenticator or Recovery Code
              </label>
              <input
                id="mfa-disable-code"
                type="text"
                required
                value={disableCode}
                onChange={(e) => setDisableCode(e.target.value)}
                className={authInputClass(false)}
                placeholder="123456"
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setDisableOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" variant="danger" disabled={submitting}>
                {submitting ? "Disabling..." : "Confirm Disable"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </section>
  );
}
