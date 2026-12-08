import React, { useState } from "react";
import type { BlockElement, ButtonElement, MessageBlock } from "@empulz/shared";
import { Loader2 } from "lucide-react";
import { dispatchInteractiveAction } from "../../../lib/commands-api";
import { useUiStore } from "../../../stores/ui";

export interface BlockKitRendererProps {
  blocks: MessageBlock[];
  workspaceId: string;
  channelId: string;
  messageId: string;
}

export function BlockKitRenderer({
  blocks,
  workspaceId,
  channelId,
  messageId,
}: BlockKitRendererProps) {
  const showToast = useUiStore((s) => s.showToast);
  const [pendingActionKey, setPendingActionKey] = useState<string | null>(null);

  if (!Array.isArray(blocks) || blocks.length === 0) {
    return null;
  }

  const handleButtonClick = async (btn: ButtonElement, key: string) => {
    if (pendingActionKey) return;
    setPendingActionKey(key);
    try {
      await dispatchInteractiveAction(workspaceId, {
        actionId: btn.action_id,
        value: btn.value,
        messageId,
        channelId,
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Interactive action failed");
    } finally {
      setPendingActionKey(null);
    }
  };

  const renderElement = (el: BlockElement, key: string) => {
    if (el.type === "button") {
      const isPending = pendingActionKey === key;
      const variantClass =
        el.style === "primary"
          ? "bg-primary hover:bg-primary-hover text-primary-foreground border-primary"
          : el.style === "danger"
            ? "bg-danger hover:opacity-90 text-danger-foreground border-danger"
            : "bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] border-[var(--border-hairline)]";
      return (
        <button
          key={key}
          type="button"
          disabled={Boolean(pendingActionKey)}
          onClick={() => void handleButtonClick(el, key)}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors disabled:opacity-60 ${variantClass}`}
        >
          {isPending && <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />}
          {el.text.text}
        </button>
      );
    }

    return (
      <select
        key={key}
        aria-label={el.placeholder?.text ?? el.action_id}
        defaultValue=""
        disabled={Boolean(pendingActionKey)}
        onChange={async (e) => {
          const val = e.target.value;
          if (!val) return;
          setPendingActionKey(key);
          try {
            await dispatchInteractiveAction(workspaceId, {
              actionId: el.action_id,
              value: val,
              messageId,
              channelId,
            });
          } catch (err) {
            showToast(err instanceof Error ? err.message : "Interactive action failed");
          } finally {
            setPendingActionKey(null);
          }
        }}
        className="px-2.5 py-1.5 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-xs text-[var(--text-primary)]"
      >
        <option value="" disabled>
          {el.placeholder?.text ?? "Select an option"}
        </option>
        {el.options.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {opt.text.text}
          </option>
        ))}
      </select>
    );
  };

  return (
    <div
      data-testid="block-kit-card"
      className="mt-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3.5 space-y-2.5 max-w-2xl"
    >
      {blocks.map((block, idx) => {
        if (block.type === "header") {
          return (
            <h4 key={idx} className="text-[15px] font-bold text-[var(--text-primary)] leading-snug">
              {block.text.text}
            </h4>
          );
        }

        if (block.type === "divider") {
          return <hr key={idx} className="border-t border-[var(--border-hairline)] my-1" />;
        }

        if (block.type === "section") {
          return (
            <div key={idx} className="flex items-start justify-between gap-3">
              <div className="flex-1 min-w-0 space-y-2">
                {block.text && (
                  <p className="text-[13px] text-[var(--text-primary)] whitespace-pre-wrap">
                    {block.text.text}
                  </p>
                )}
                {block.fields && block.fields.length > 0 && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {block.fields.map((f, fIdx) => (
                      <div
                        key={fIdx}
                        className="text-xs text-[var(--text-secondary)] whitespace-pre-wrap"
                      >
                        {f.text}
                      </div>
                    ))}
                  </div>
                )}
              </div>
              {block.accessory && (
                <div className="shrink-0">{renderElement(block.accessory, `${idx}-acc`)}</div>
              )}
            </div>
          );
        }

        if (block.type === "actions") {
          return (
            <div key={idx} className="flex flex-wrap items-center gap-2 pt-0.5">
              {block.elements.map((el, elIdx) => renderElement(el, `${idx}-${elIdx}`))}
            </div>
          );
        }

        return (
          <div
            key={idx}
            className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--text-muted)]"
          >
            {block.elements.map((el, elIdx) =>
              el.type === "image" && el.image_url ? (
                <img
                  key={elIdx}
                  src={el.image_url}
                  alt={el.alt_text ?? ""}
                  className="w-4 h-4 rounded object-cover"
                />
              ) : (
                <span key={elIdx}>{el.text}</span>
              ),
            )}
          </div>
        );
      })}
    </div>
  );
}
