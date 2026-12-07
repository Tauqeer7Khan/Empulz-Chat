import React, { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Terminal, Trash2 } from "lucide-react";
import {
  commandKeys,
  createCustomSlashCommand,
  deleteCustomSlashCommand,
  listWorkspaceCommands,
} from "../../lib/commands-api";
import { Button } from "../ui/button";

export interface SlashCommandsCardProps {
  workspaceId: string;
}

export function SlashCommandsCard({ workspaceId }: SlashCommandsCardProps) {
  const queryClient = useQueryClient();
  const [command, setCommand] = useState("");
  const [description, setDescription] = useState("");
  const [usageHint, setUsageHint] = useState("");
  const [webhookUrl, setWebhookUrl] = useState("");
  const [createdSecret, setCreatedSecret] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const commandsQuery = useQuery({
    queryKey: commandKeys.list(workspaceId),
    queryFn: () => listWorkspaceCommands(workspaceId),
    enabled: Boolean(workspaceId),
  });

  const createMutation = useMutation({
    mutationFn: () =>
      createCustomSlashCommand(workspaceId, {
        command: command.trim().toLowerCase(),
        description: description.trim(),
        usageHint: usageHint.trim() || null,
        webhookUrl: webhookUrl.trim(),
      }),
    onSuccess: async (res) => {
      setCommand("");
      setDescription("");
      setUsageHint("");
      setWebhookUrl("");
      setErrorMessage(null);
      setCreatedSecret(res.signingSecret);
      await queryClient.invalidateQueries({ queryKey: commandKeys.list(workspaceId) });
    },
    onError: (err) => {
      setErrorMessage(err instanceof Error ? err.message : "Failed to save custom slash command");
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => deleteCustomSlashCommand(workspaceId, id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: commandKeys.list(workspaceId) });
    },
  });

  const customCommands = commandsQuery.data?.custom ?? [];

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!command.trim() || !description.trim() || !webhookUrl.trim()) {
      setErrorMessage("Command, description, and webhook URL are required.");
      return;
    }
    createMutation.mutate();
  };

  return (
    <div className="bg-[var(--bg-elevated)] border border-[var(--border-hairline)] rounded-xl p-5 space-y-4 shadow-sm lg:col-span-2">
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Terminal className="h-4 w-4 text-indigo-500" aria-hidden="true" />
            <h3 className="text-[14.5px] font-semibold text-[var(--text-primary)]">
              Custom Slash Commands
            </h3>
          </div>
          <p className="text-xs text-[var(--text-muted)]">
            Register workspace slash commands that dispatch signed HMAC-SHA256 webhooks and return
            text or Block Kit cards.
          </p>
        </div>
      </div>

      <form onSubmit={handleSubmit} className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
        <div className="sm:col-span-3 space-y-1">
          <label
            htmlFor="slash-cmd-name"
            className="block text-[11px] font-mono uppercase text-[var(--text-muted)]"
          >
            Command
          </label>
          <input
            id="slash-cmd-name"
            type="text"
            value={command}
            onChange={(e) => setCommand(e.target.value)}
            placeholder="/deploy"
            className="w-full px-3 py-2 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm font-mono text-[var(--text-primary)]"
          />
        </div>

        <div className="sm:col-span-3 space-y-1">
          <label
            htmlFor="slash-cmd-desc"
            className="block text-[11px] font-mono uppercase text-[var(--text-muted)]"
          >
            Description
          </label>
          <input
            id="slash-cmd-desc"
            type="text"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Trigger production deploy"
            className="w-full px-3 py-2 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm text-[var(--text-primary)]"
          />
        </div>

        <div className="sm:col-span-2 space-y-1">
          <label
            htmlFor="slash-cmd-hint"
            className="block text-[11px] font-mono uppercase text-[var(--text-muted)]"
          >
            Usage hint
          </label>
          <input
            id="slash-cmd-hint"
            type="text"
            value={usageHint}
            onChange={(e) => setUsageHint(e.target.value)}
            placeholder="[env] [branch]"
            className="w-full px-3 py-2 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm font-mono text-[var(--text-primary)]"
          />
        </div>

        <div className="sm:col-span-4 flex items-end gap-2">
          <div className="flex-1 space-y-1">
            <label
              htmlFor="slash-cmd-url"
              className="block text-[11px] font-mono uppercase text-[var(--text-muted)]"
            >
              Webhook URL
            </label>
            <input
              id="slash-cmd-url"
              type="url"
              value={webhookUrl}
              onChange={(e) => setWebhookUrl(e.target.value)}
              placeholder="https://example.com/hook"
              className="w-full px-3 py-2 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm text-[var(--text-primary)]"
            />
          </div>
          <Button type="submit" size="sm" variant="primary" disabled={createMutation.isPending}>
            <Plus className="h-3.5 w-3.5 mr-1" aria-hidden="true" />
            Add
          </Button>
        </div>
      </form>

      {errorMessage && (
        <p role="alert" className="text-xs text-rose-500">
          {errorMessage}
        </p>
      )}

      {createdSecret && (
        <div className="p-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-xs text-emerald-700 dark:text-emerald-300 font-mono">
          Signing secret (copy once): {createdSecret}
        </div>
      )}

      {customCommands.length === 0 ? (
        <p className="text-xs text-[var(--text-muted)]">No custom slash commands registered yet.</p>
      ) : (
        <div className="divide-y divide-[var(--border-hairline)] border border-[var(--border-hairline)] rounded-lg overflow-hidden">
          {customCommands.map((cmd) => (
            <div
              key={cmd.id ?? cmd.command}
              className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 bg-[var(--bg-canvas)]"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-xs font-semibold text-[var(--text-primary)]">
                    {cmd.command}
                  </span>
                  {cmd.usageHint && (
                    <span className="font-mono text-[11px] text-[var(--text-muted)]">
                      {cmd.usageHint}
                    </span>
                  )}
                </div>
                <p className="text-xs text-[var(--text-secondary)] truncate">{cmd.description}</p>
              </div>
              {cmd.id && (
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`Delete ${cmd.command}`}
                  disabled={deleteMutation.isPending}
                  onClick={() => deleteMutation.mutate(cmd.id!)}
                >
                  <Trash2 className="h-3.5 w-3.5 text-rose-500" />
                </Button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
