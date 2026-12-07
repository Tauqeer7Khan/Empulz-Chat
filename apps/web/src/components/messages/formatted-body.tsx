import React, { useMemo, useState } from "react";
import { Check, Copy, Terminal } from "lucide-react";
import {
  parseMarkdownLite,
  type BlockNode,
  type InlineNode,
  type MentionTarget,
} from "../../lib/markdown-lite";

export interface HighlightKeyword {
  keyword: string;
  isCaseSensitive?: boolean;
}

interface FormattedBodyProps {
  body: string;
  mentionTargets?: MentionTarget[];
  currentUserId?: string;
  onMentionClick?: (userId: string) => void;
  highlightKeywords?: HighlightKeyword[];
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function renderTextWithHighlights(
  text: string,
  highlightKeywords: HighlightKeyword[] | undefined,
  keyPrefix: string,
): React.ReactNode {
  if (!highlightKeywords || highlightKeywords.length === 0 || !text) {
    return text;
  }

  const valid = highlightKeywords.filter((k) => k.keyword.trim().length > 0);
  if (valid.length === 0) return text;

  const patternParts = valid.map((k) => {
    const trimmed = k.keyword.trim();
    const escaped = escapeRegExp(trimmed);
    const startBoundary = /^\w/.test(trimmed) ? "\\b" : "";
    const endBoundary = /\w$/.test(trimmed) ? "\\b" : "";
    return `${startBoundary}${escaped}${endBoundary}`;
  });

  const combined = new RegExp(`(${patternParts.join("|")})`, "gi");
  const segments = text.split(combined);
  if (segments.length <= 1) return text;

  return segments.map((seg, i) => {
    if (!seg) return null;
    const matched = valid.some((k) => {
      const kw = k.keyword.trim();
      return k.isCaseSensitive ? seg === kw : seg.toLowerCase() === kw.toLowerCase();
    });
    if (!matched) {
      return <React.Fragment key={`${keyPrefix}-t-${i}`}>{seg}</React.Fragment>;
    }
    return (
      <mark
        key={`${keyPrefix}-kw-${i}`}
        data-testid="keyword-highlight-mark"
        className="px-1 py-0.2 rounded bg-[var(--status-warning-soft)] text-warning border border-[var(--status-warning)]/40 font-medium"
      >
        {seg}
      </mark>
    );
  });
}

function FencedCodeBlock({ language, code }: { language?: string; code: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    void navigator.clipboard?.writeText(code);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div className="my-1.5 rounded-[var(--radius-control)] overflow-hidden border border-[var(--border-hairline)] bg-[var(--code-bg)] text-[var(--text-primary)] font-mono text-xs">
      <div className="flex items-center justify-between px-3 py-1.5 bg-[var(--bg-hover)] border-b border-[var(--border-hairline)] text-[11px] text-[var(--text-secondary)]">
        <span className="flex items-center gap-1.5 uppercase tracking-wider font-semibold">
          <Terminal className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
          <span>{language || "code"}</span>
        </span>
        <button
          type="button"
          onClick={handleCopy}
          aria-label="Copy code snippet"
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
        >
          {copied ? (
            <>
              <Check className="h-3 w-3 text-[var(--accent-secondary)]" />
              <span className="text-[var(--accent-secondary)]">Copied</span>
            </>
          ) : (
            <>
              <Copy className="h-3 w-3" />
              <span>Copy Code</span>
            </>
          )}
        </button>
      </div>
      <pre className="p-3 scrollable-code-block leading-[1.55] text-[var(--text-primary)]">
        <code>{code}</code>
      </pre>
    </div>
  );
}

function renderInline(
  nodes: InlineNode[],
  currentUserId: string | undefined,
  keyPrefix: string,
  onMentionClick?: (userId: string) => void,
  highlightKeywords?: HighlightKeyword[],
): React.ReactNode[] {
  return nodes.map((node, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (node.type) {
      case "text":
        return (
          <React.Fragment key={key}>
            {renderTextWithHighlights(node.value, highlightKeywords, key)}
          </React.Fragment>
        );
      case "inline_code":
        return (
          <code
            key={key}
            className="px-1.5 py-0.5 mx-0.5 rounded bg-[var(--code-bg)] border border-[var(--border-hairline)] font-mono text-xs text-primary"
          >
            {node.value}
          </code>
        );
      case "bold":
        return (
          <strong key={key} className="font-semibold text-[var(--text-primary)]">
            {renderInline(node.children, currentUserId, key, onMentionClick, highlightKeywords)}
          </strong>
        );
      case "italic":
        return (
          <em key={key} className="italic opacity-90">
            {renderInline(node.children, currentUserId, key, onMentionClick, highlightKeywords)}
          </em>
        );
      case "strike":
        return (
          <del key={key} className="line-through opacity-75">
            {renderInline(node.children, currentUserId, key, onMentionClick, highlightKeywords)}
          </del>
        );
      case "link":
        return (
          <a
            key={key}
            href={node.href}
            target="_blank"
            rel="noopener noreferrer"
            className="text-primary underline underline-offset-2 hover:text-primary-hover break-all"
          >
            {node.label}
          </a>
        );
      case "broadcast_mention":
        return (
          <span
            key={key}
            data-testid="broadcast-mention-pill"
            className="inline-flex items-center px-1.5 py-0.2 mx-0.5 rounded bg-[var(--status-warning-soft)] border border-[var(--status-warning)]/35 text-warning font-semibold text-[12.5px]"
          >
            @{node.handle}
          </span>
        );
      case "mention": {
        const isCurrentUser = Boolean(currentUserId && node.userId === currentUserId);
        const mentionClassName = isCurrentUser
          ? "inline-flex items-center px-1.5 py-0.2 mx-0.5 rounded bg-mention text-mention-text border border-warning/35 font-semibold text-[12.5px]"
          : "inline-flex items-center px-1.5 py-0.2 mx-0.5 rounded bg-[var(--accent-primary-soft)] hover:bg-[var(--bg-active)] text-primary border border-primary/25 font-medium text-[12.5px]";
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
  highlightKeywords?: HighlightKeyword[],
): React.ReactNode {
  switch (block.type) {
    case "paragraph":
      return (
        <p
          key={keyPrefix}
          className="text-[14px] leading-[1.48] text-[var(--text-primary)] whitespace-pre-wrap break-words"
        >
          {renderInline(block.inlines, currentUserId, keyPrefix, onMentionClick, highlightKeywords)}
        </p>
      );
    case "code_block":
      return <FencedCodeBlock key={keyPrefix} language={block.language} code={block.code} />;
    case "blockquote":
      return (
        <blockquote
          key={keyPrefix}
          className="pl-3 py-1 my-1 border-l-2 border-primary/70 bg-[var(--accent-primary-soft)] rounded-r text-[var(--text-secondary)] space-y-1"
        >
          {block.blocks.map((inner, idx) =>
            renderBlock(
              inner,
              currentUserId,
              `${keyPrefix}-bq-${idx}`,
              onMentionClick,
              highlightKeywords,
            ),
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
  highlightKeywords,
}: FormattedBodyProps) {
  const blocks = useMemo(() => parseMarkdownLite(body, { mentionTargets }), [body, mentionTargets]);

  if (blocks.length === 0) {
    return null;
  }

  return (
    <div className="space-y-1">
      {blocks.map((block, idx) =>
        renderBlock(block, currentUserId, `blk-${idx}`, onMentionClick, highlightKeywords),
      )}
    </div>
  );
}
