import React, { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Globe, Plus, Trash2 } from "lucide-react";
import {
  deleteDomainRule,
  governanceKeys,
  listDomainRules,
  upsertDomainRule,
} from "../../lib/governance-api";
import { listRoles, workspaceKeys } from "../../lib/workspace-api";
import { Button } from "../ui/button";

export interface DomainRulesCardProps {
  workspaceId: string;
}

export function DomainRulesCard({ workspaceId }: DomainRulesCardProps) {
  const queryClient = useQueryClient();
  const [domainInput, setDomainInput] = useState("");
  const [autoJoinEnabled, setAutoJoinEnabled] = useState(true);
  const [defaultRoleId, setDefaultRoleId] = useState<string>("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const rulesQuery = useQuery({
    queryKey: governanceKeys.domainRules(workspaceId),
    queryFn: () => listDomainRules(workspaceId),
    enabled: Boolean(workspaceId),
  });

  const rolesQuery = useQuery({
    queryKey: workspaceKeys.roles(workspaceId),
    queryFn: () => listRoles(workspaceId),
    enabled: Boolean(workspaceId),
  });

  const upsertMutation = useMutation({
    mutationFn: () =>
      upsertDomainRule(workspaceId, {
        domain: domainInput.trim().toLowerCase().replace(/^@+/, ""),
        autoJoinEnabled,
        defaultRoleId: defaultRoleId || null,
      }),
    onSuccess: async () => {
      setDomainInput("");
      setAutoJoinEnabled(true);
      setDefaultRoleId("");
      setErrorMessage(null);
      await queryClient.invalidateQueries({ queryKey: governanceKeys.domainRules(workspaceId) });
    },
    onError: (err) => {
      setErrorMessage(err instanceof Error ? err.message : "Failed to save domain rule");
    },
  });

  const toggleMutation = useMutation({
    mutationFn: (rule: {
      domain: string;
      autoJoinEnabled: boolean;
      defaultRoleId: string | null;
    }) => upsertDomainRule(workspaceId, rule),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: governanceKeys.domainRules(workspaceId) });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (ruleId: string) => deleteDomainRule(workspaceId, ruleId),
    onSuccess: async () => {
      setConfirmDeleteId(null);
      await queryClient.invalidateQueries({ queryKey: governanceKeys.domainRules(workspaceId) });
    },
  });

  const rules = rulesQuery.data ?? [];
  const roles = rolesQuery.data ?? [];
  const roleNameById = new Map(roles.map((r) => [r.id, r.name] as const));

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = domainInput.trim().toLowerCase().replace(/^@+/, "");
    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(cleaned)) {
      setErrorMessage("Enter a valid domain (e.g. mycompany.com)");
      return;
    }
    upsertMutation.mutate();
  };

  return (
    <section
      aria-label="Email domain auto-join rules"
      className="bg-[var(--bg-elevated)] border border-[var(--border-hairline)] rounded-xl p-5 space-y-4 shadow-sm"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Globe className="h-4 w-4 text-indigo-500" aria-hidden="true" />
            <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
              Email Domain Auto-Join
            </h2>
          </div>
          <p className="text-xs text-[var(--text-muted)]">
            Users who verify an email on these domains automatically join this workspace.
          </p>
        </div>
      </div>

      <form onSubmit={handleSubmit} className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
        <div className="sm:col-span-5 space-y-1">
          <label
            htmlFor="domain-rule-input"
            className="block text-[11px] font-mono uppercase text-[var(--text-muted)]"
          >
            Domain
          </label>
          <input
            id="domain-rule-input"
            type="text"
            value={domainInput}
            onChange={(e) => setDomainInput(e.target.value)}
            placeholder="mycompany.com"
            className="w-full px-3 py-2 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
          />
        </div>

        <div className="sm:col-span-4 space-y-1">
          <label
            htmlFor="domain-rule-role"
            className="block text-[11px] font-mono uppercase text-[var(--text-muted)]"
          >
            Default role
          </label>
          <select
            id="domain-rule-role"
            value={defaultRoleId}
            onChange={(e) => setDefaultRoleId(e.target.value)}
            className="w-full px-3 py-2 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
          >
            <option value="">Standard member</option>
            {roles.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        </div>

        <div className="sm:col-span-3 flex items-center justify-between gap-2">
          <label className="flex items-center gap-1.5 text-xs text-[var(--text-secondary)] cursor-pointer select-none">
            <input
              type="checkbox"
              checked={autoJoinEnabled}
              onChange={(e) => setAutoJoinEnabled(e.target.checked)}
              className="rounded border-[var(--border-hairline)]"
            />
            Auto-join
          </label>
          <Button
            type="submit"
            size="sm"
            variant="primary"
            disabled={upsertMutation.isPending}
            className="gap-1 shrink-0"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            Add
          </Button>
        </div>
      </form>

      {errorMessage && (
        <p role="alert" className="text-xs text-rose-500">
          {errorMessage}
        </p>
      )}

      {rules.length === 0 ? (
        <p className="text-xs text-[var(--text-muted)] py-2">
          No domain auto-join rules configured yet.
        </p>
      ) : (
        <div className="divide-y divide-[var(--border-hairline)] border border-[var(--border-hairline)] rounded-lg overflow-hidden">
          {rules.map((rule) => (
            <div
              key={rule.id}
              className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 bg-[var(--bg-canvas)]"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-sm font-medium text-[var(--text-primary)]">
                    @{rule.domain}
                  </span>
                  <span className="text-[11px] px-2 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-hairline)] text-[var(--text-secondary)]">
                    {rule.defaultRoleId
                      ? (roleNameById.get(rule.defaultRoleId) ?? "Custom role")
                      : "Standard member"}
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    toggleMutation.mutate({
                      domain: rule.domain,
                      autoJoinEnabled: !rule.autoJoinEnabled,
                      defaultRoleId: rule.defaultRoleId,
                    })
                  }
                  className={`px-2.5 py-1 rounded-md text-xs font-medium border transition-colors ${
                    rule.autoJoinEnabled
                      ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30"
                      : "bg-[var(--bg-elevated)] text-[var(--text-muted)] border-[var(--border-hairline)]"
                  }`}
                >
                  {rule.autoJoinEnabled ? "Enabled" : "Paused"}
                </button>

                {confirmDeleteId === rule.id ? (
                  <div className="flex items-center gap-1.5">
                    <Button
                      size="sm"
                      variant="danger"
                      disabled={deleteMutation.isPending}
                      onClick={() => deleteMutation.mutate(rule.id)}
                    >
                      Confirm
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setConfirmDeleteId(null)}>
                      Cancel
                    </Button>
                  </div>
                ) : (
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`Delete domain rule ${rule.domain}`}
                    onClick={() => setConfirmDeleteId(rule.id)}
                  >
                    <Trash2 className="h-3.5 w-3.5 text-rose-500" />
                  </Button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
