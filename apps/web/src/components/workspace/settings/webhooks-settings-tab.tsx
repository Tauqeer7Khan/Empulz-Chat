import React, { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, Loader2, Plus, Trash2, Webhook } from "lucide-react";
import type { WebhookDto } from "@empulz/shared";
import { Button } from "../../ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../../ui/dialog";
import {
  createWebhook,
  deleteWebhook,
  listWebhooks,
  updateWebhook,
  workspaceKeys,
} from "../../../lib/workspace-api";
import { useUiStore } from "../../../stores/ui";

interface WebhooksSettingsTabProps {
  workspaceId: string;
  channels: Array<{ id: string; name: string | null; type: string }>;
}

export function WebhooksSettingsTab({ workspaceId, channels }: WebhooksSettingsTabProps) {
  const queryClient = useQueryClient();
  const showToast = useUiStore((s) => s.showToast);

  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState("");
  const [channelId, setChannelId] = useState(channels[0]?.id ?? "");
  const [avatarUrl, setAvatarUrl] = useState("");
  const [createdTokenModal, setCreatedTokenModal] = useState<{
    name: string;
    webhookUrl: string;
    token: string;
  } | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);

  const webhooksQuery = useQuery({
    queryKey: workspaceKeys.webhooks(workspaceId),
    queryFn: () => listWebhooks(workspaceId),
  });

  const createMutation = useMutation({
    mutationFn: () =>
      createWebhook(workspaceId, {
        name: name.trim(),
        channelId: channelId || channels[0]?.id || "",
        avatarUrl: avatarUrl.trim() || undefined,
      }),
    onSuccess: async (created) => {
      await queryClient.invalidateQueries({ queryKey: workspaceKeys.webhooks(workspaceId) });
      setCreateOpen(false);
      setName("");
      setAvatarUrl("");
      setCopiedUrl(false);
      setCreatedTokenModal({
        name: created.name,
        webhookUrl: created.webhookUrl,
        token: created.token,
      });
    },
    onError: (err) => {
      showToast(err instanceof Error ? err.message : "Failed to create webhook", "error");
    },
  });

  const toggleMutation = useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) =>
      updateWebhook(workspaceId, id, { isActive }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: workspaceKeys.webhooks(workspaceId) });
    },
    onError: (err) => {
      showToast(err instanceof Error ? err.message : "Failed to update webhook", "error");
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => deleteWebhook(workspaceId, id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: workspaceKeys.webhooks(workspaceId) });
      showToast("Webhook deleted");
    },
    onError: (err) => {
      showToast(err instanceof Error ? err.message : "Failed to delete webhook", "error");
    },
  });

  const webhooks: WebhookDto[] = webhooksQuery.data ?? [];
  const channelNameById = new Map<string, string>();
  for (const ch of channels) {
    channelNameById.set(ch.id, ch.name ?? "channel");
  }
  const selectableChannels = channels.filter((c) => c.type === "public" || c.type === "private");

  const handleCopy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedUrl(true);
      showToast("Webhook URL copied");
      window.setTimeout(() => setCopiedUrl(false), 2000);
    } catch {
      showToast("Could not copy to clipboard", "error");
    }
  };

  return (
    <section aria-label="Incoming Webhooks" className="space-y-4">
      <div className="p-5 rounded-[var(--radius-card)] bg-surface border border-[var(--border-hairline)] shadow-sm flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="h-9 w-9 rounded-lg bg-[var(--accent-primary-soft)] border border-primary/25 flex items-center justify-center text-primary shrink-0">
            <Webhook className="h-4 w-4" />
          </div>
          <div>
            <h2 className="font-display text-[17px] font-semibold text-[var(--text-primary)]">
              Incoming Webhooks ({webhooks.length})
            </h2>
            <p className="text-xs text-[var(--text-secondary)]">
              Post automated updates from CI/CD pipelines, GitHub Actions, or monitoring tools into
              workspace channels.
            </p>
          </div>
        </div>

        <Button
          type="button"
          size="sm"
          onClick={() => {
            setChannelId(selectableChannels[0]?.id ?? "");
            setCreateOpen(true);
          }}
          className="gap-1.5"
        >
          <Plus className="h-3.5 w-3.5" />
          <span>Create Webhook</span>
        </Button>
      </div>

      <div className="rounded-[var(--radius-card)] bg-surface border border-[var(--border-hairline)] overflow-hidden shadow-sm">
        {webhooksQuery.isLoading ? (
          <div className="p-8 text-center text-sm text-[var(--text-muted)]">
            Loading webhooks...
          </div>
        ) : webhooks.length === 0 ? (
          <div className="p-8 text-center text-sm text-[var(--text-muted)]">
            No incoming webhooks created yet.
          </div>
        ) : (
          <div className="divide-y divide-[var(--border-hairline)]">
            {webhooks.map((wh) => (
              <div
                key={wh.id}
                data-testid={`webhook-row-${wh.id}`}
                className="p-4 flex flex-wrap items-center justify-between gap-4"
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm font-semibold text-[var(--text-primary)]">
                      {wh.name}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-[var(--accent-primary-soft)] border border-primary/20 font-mono text-[11px] text-primary">
                      #{channelNameById.get(wh.channelId) ?? "channel"}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-[var(--bg-canvas)] border border-[var(--border-hairline)] font-mono text-[11px] text-[var(--text-muted)]">
                      {wh.tokenPrefix}…
                    </span>
                  </div>
                  <div className="text-[11px] font-mono text-[var(--text-muted)]">
                    {wh.lastUsedAt
                      ? `Last used ${new Date(wh.lastUsedAt).toLocaleString()}`
                      : "Never used"}
                  </div>
                </div>

                <div className="flex items-center gap-3 shrink-0">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={wh.isActive}
                    aria-label={`Toggle ${wh.name}`}
                    onClick={() => toggleMutation.mutate({ id: wh.id, isActive: !wh.isActive })}
                    className={`px-2.5 py-1 rounded-full text-[11px] font-mono font-semibold border cursor-pointer transition-colors ${
                      wh.isActive
                        ? "bg-forest-soft border-forest/30 text-forest"
                        : "bg-[var(--bg-canvas)] border-[var(--border-hairline)] text-[var(--text-muted)]"
                    }`}
                  >
                    {wh.isActive ? "Active" : "Paused"}
                  </button>

                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    aria-label={`Delete ${wh.name}`}
                    disabled={deleteMutation.isPending}
                    onClick={() => deleteMutation.mutate(wh.id)}
                    className="text-danger hover:opacity-80 hover:bg-[var(--status-danger-soft)] h-8 px-2"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Create Webhook Modal */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Create Incoming Webhook</DialogTitle>
            <DialogDescription>
              Generate a scoped webhook URL to post automated messages into a channel.
            </DialogDescription>
          </DialogHeader>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!name.trim() || createMutation.isPending) return;
              createMutation.mutate();
            }}
            className="space-y-4"
          >
            <div className="space-y-1.5">
              <label
                htmlFor="webhook-name-input"
                className="block text-xs font-semibold text-[var(--text-primary)]"
              >
                Webhook Name
              </label>
              <input
                id="webhook-name-input"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="GitHub Actions CI"
                maxLength={64}
                required
                className="w-full px-3 py-2 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm text-[var(--text-primary)]"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="webhook-channel-select"
                className="block text-xs font-semibold text-[var(--text-primary)]"
              >
                Target Channel
              </label>
              <select
                id="webhook-channel-select"
                value={channelId}
                onChange={(e) => setChannelId(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm text-[var(--text-primary)]"
              >
                {selectableChannels.map((ch) => (
                  <option key={ch.id} value={ch.id}>
                    #{ch.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="webhook-avatar-input"
                className="block text-xs font-semibold text-[var(--text-primary)]"
              >
                Avatar URL (optional)
              </label>
              <input
                id="webhook-avatar-input"
                type="url"
                value={avatarUrl}
                onChange={(e) => setAvatarUrl(e.target.value)}
                placeholder="https://example.com/bot.png"
                className="w-full px-3 py-2 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm text-[var(--text-primary)]"
              />
            </div>

            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => setCreateOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={!name.trim() || createMutation.isPending}>
                {createMutation.isPending && <Loader2 className="h-4 w-4 animate-spin mr-1.5" />}
                Generate Webhook
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* One-Time Token Modal */}
      <Dialog
        open={Boolean(createdTokenModal)}
        onOpenChange={(open) => {
          if (!open) setCreatedTokenModal(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Webhook Created: {createdTokenModal?.name}</DialogTitle>
            <DialogDescription>
              Copy this webhook URL now. You won&apos;t be able to see it again!
            </DialogDescription>
          </DialogHeader>

          {createdTokenModal && (
            <div className="space-y-4">
              <div className="p-3 rounded-lg bg-[var(--status-warning-soft)] border border-warning/30 text-xs text-warning font-medium">
                Copy this webhook URL now. You won&apos;t be able to see it again!
              </div>

              <div className="flex items-center gap-2">
                <input
                  type="text"
                  readOnly
                  value={createdTokenModal.webhookUrl}
                  aria-label="Webhook URL"
                  className="flex-1 px-3 py-2 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] font-mono text-xs text-[var(--text-primary)]"
                />
                <Button
                  type="button"
                  size="sm"
                  onClick={() => void handleCopy(createdTokenModal.webhookUrl)}
                  className="gap-1.5 shrink-0"
                >
                  {copiedUrl ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  <span>{copiedUrl ? "Copied" : "Copy"}</span>
                </Button>
              </div>

              <pre className="p-3 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] font-mono text-[11px] text-[var(--text-secondary)] overflow-x-auto">
                {`curl -X POST "${createdTokenModal.webhookUrl}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"text": "Hello from CI/CD pipeline! :rocket:"}'`}
              </pre>

              <div className="flex justify-end">
                <Button type="button" onClick={() => setCreatedTokenModal(null)}>
                  Done
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}
