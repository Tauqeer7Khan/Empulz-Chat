import React, { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ShieldCheck, X } from "lucide-react";
import {
  addAllowlistEntry,
  deleteAllowlistEntry,
  governanceKeys,
  listAllowlistEntries,
} from "../../lib/governance-api";
import { Button } from "../ui/button";
import { SETTINGS_CARD_CLASS } from "./settings-styles";

export interface InviteAllowlistCardProps {
  workspaceId: string;
}

const DOMAIN_OR_EMAIL_REGEX = /^([a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}|@?[a-z0-9.-]+\.[a-z]{2,})$/;

export function InviteAllowlistCard({ workspaceId }: InviteAllowlistCardProps) {
  const queryClient = useQueryClient();
  const [value, setValue] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const allowlistQuery = useQuery({
    queryKey: governanceKeys.allowlist(workspaceId),
    queryFn: () => listAllowlistEntries(workspaceId),
    enabled: Boolean(workspaceId),
  });

  const addMutation = useMutation({
    mutationFn: (domainOrEmail: string) => addAllowlistEntry(workspaceId, domainOrEmail),
    onSuccess: async () => {
      setValue("");
      setErrorMessage(null);
      await queryClient.invalidateQueries({ queryKey: governanceKeys.allowlist(workspaceId) });
    },
    onError: (err) => {
      setErrorMessage(err instanceof Error ? err.message : "Failed to add allowlist rule");
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (entryId: string) => deleteAllowlistEntry(workspaceId, entryId),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: governanceKeys.allowlist(workspaceId) });
    },
  });

  const entries = allowlistQuery.data ?? [];

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = value.trim().toLowerCase();
    if (!DOMAIN_OR_EMAIL_REGEX.test(cleaned)) {
      setErrorMessage("Enter a valid email (alice@acme.com) or domain (@acme.com / acme.com)");
      return;
    }
    addMutation.mutate(cleaned);
  };

  return (
    <section aria-label="Invite allowlist" className={`${SETTINGS_CARD_CLASS} space-y-4`}>
      <div className="space-y-1">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-forest" aria-hidden="true" />
          <h2 className="font-display text-[17px] font-semibold text-[var(--text-primary)]">
            Invite Allowlist
          </h2>
        </div>
        <p className="text-xs text-[var(--text-muted)]">
          When rules are present, only matching emails or domains can be invited or accept invites.
        </p>
      </div>

      <form onSubmit={handleSubmit} className="flex flex-wrap items-center gap-2.5">
        <input
          aria-label="Allowlisted email or domain"
          type="text"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="partner@acme.com or @acme.com"
          className="flex-1 min-w-[220px] px-3 py-2 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
        />
        <Button type="submit" size="sm" variant="primary" disabled={addMutation.isPending}>
          Add Rule
        </Button>
      </form>

      {errorMessage && (
        <p role="alert" className="text-xs text-danger">
          {errorMessage}
        </p>
      )}

      {entries.length === 0 ? (
        <p className="text-xs text-[var(--text-muted)]">
          No allowlist restrictions active — any email address can be invited.
        </p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {entries.map((entry) => (
            <span
              key={entry.id}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[var(--bg-canvas)] border border-[var(--border-hairline)] font-mono text-xs text-[var(--text-primary)]"
            >
              {entry.domainOrEmail}
              <button
                type="button"
                aria-label={`Remove ${entry.domainOrEmail} from allowlist`}
                disabled={deleteMutation.isPending}
                onClick={() => deleteMutation.mutate(entry.id)}
                className="text-[var(--text-muted)] hover:text-danger focus-visible:outline-none"
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
        </div>
      )}
    </section>
  );
}
