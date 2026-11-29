import React, { useMemo } from "react";
import {
  parseMarkdownLite,
  type BlockNode,
  type InlineNode,
  type MentionTarget,
} from "../../lib/markdown-lite";

interface FormattedBodyProps {
  body: string;
  mentionTargets?: MentionTarget[];
  currentUserId?: string;
  onMentionClick?: (userId: string) => void;
}

function renderInline(
  nodes: InlineNode[],
  currentUserId: string | undefined,
  keyPrefix: string,
  onMentionClick?: (userId: string) => void,
): React.ReactNode[] {
  return nodes.map((node, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (node.type) {
      case "text":
        return <React.Fragment key={key}>{node.value}</React.Fragment>;
      case "inline_code":
        return (
          <code
            key={key}
            className="px-1 py-0.5 rounded bg-surface border border-border/70 font-mono text-[13px]"
          >
            {node.value}
          </code>
        );
      case "bold":
        return (
          <strong key={key} className="font-semibold">
            {renderInline(node.children, currentUserId, key)}
          </strong>
        );
      case "italic":
        return (
          <em key={key} className="italic">
            {renderInline(node.children, currentUserId, key)}
          </em>
        );
      case "strike":
        return (
          <del key={key} className="line-through opacity-80">
            {renderInline(node.children, currentUserId, key)}
          </del>
        );
      case "link":
        return (
          <a
            key={key}
            href={node.href}
            target="_blank"
            rel="noopener noreferrer"
            className="text-primary underline underline-offset-2 hover:opacity-80 break-all"
          >
            {node.label}
          </a>
        );
      case "broadcast_mention":
        return (
          <span
            key={key}
            data-testid="broadcast-mention-pill"
            className="inline-block px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-500/40 text-amber-600 dark:text-amber-400 font-semibold"
          >
            @{node.handle}
          </span>
        );
      case "mention": {
        const isCurrentUser = Boolean(currentUserId && node.userId === currentUserId);
        const mentionClassName = isCurrentUser
          ? "inline-block px-1.5 py-0.5 rounded bg-primary/20 text-primary border border-primary/40 font-semibold"
          : "inline-block px-1 py-0.2 rounded font-medium bg-surface border border-border text-text hover:bg-surface/80";
        if (node.userId && onMentionClick) {
          return (
            <button
              key={key}
              type="button"
              onClick={() => onMentionClick(node.userId!)}
              className={`${mentionClassName} cursor-pointer transition-colors`}
            >
              @{node.displayName}
            </button>
          );
        }
        return (
          <span key={key} className={mentionClassName}>
            @{node.displayName}
          </span>
        );
      }
    }
  });
}

function renderBlock(
  block: BlockNode,
  currentUserId: string | undefined,
  keyPrefix: string,
  onMentionClick?: (userId: string) => void,
): React.ReactNode {
  switch (block.type) {
    case "paragraph":
      return (
        <p key={keyPrefix} className="text-sm text-text whitespace-pre-wrap break-words">
          {renderInline(block.inlines, currentUserId, keyPrefix, onMentionClick)}
        </p>
      );
    case "code_block":
      return (
        <pre
          key={keyPrefix}
          className="my-1 rounded-md border border-border bg-surface p-2.5 overflow-x-auto text-xs font-mono text-text"
        >
          <code>{block.code}</code>
        </pre>
      );
    case "blockquote":
      return (
        <blockquote
          key={keyPrefix}
          className="my-1 border-l-2 border-primary/50 pl-3 text-muted space-y-1"
        >
          {block.blocks.map((inner, idx) =>
            renderBlock(inner, currentUserId, `${keyPrefix}-bq-${idx}`, onMentionClick),
          )}
        </blockquote>
      );
  }
}

export function FormattedBody({
  body,
  mentionTargets,
  currentUserId,
  onMentionClick,
}: FormattedBodyProps) {
  const blocks = useMemo(() => parseMarkdownLite(body, { mentionTargets }), [body, mentionTargets]);

  if (blocks.length === 0) {
    return null;
  }

  return (
    <div className="space-y-1">
      {blocks.map((block, idx) => renderBlock(block, currentUserId, `blk-${idx}`, onMentionClick))}
    </div>
  );
}
