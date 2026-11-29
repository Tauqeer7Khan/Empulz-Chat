export interface MentionTarget {
  userId: string;
  displayName: string;
}

export type InlineNode =
  | { type: "text"; value: string }
  | { type: "bold"; children: InlineNode[] }
  | { type: "italic"; children: InlineNode[] }
  | { type: "strike"; children: InlineNode[] }
  | { type: "inline_code"; value: string }
  | { type: "link"; href: string; label: string }
  | { type: "mention"; displayName: string; userId?: string }
  | { type: "broadcast_mention"; handle: "channel" | "here" | "everyone" };

export type BlockNode =
  | { type: "paragraph"; inlines: InlineNode[] }
  | { type: "code_block"; language?: string; code: string }
  | { type: "blockquote"; blocks: BlockNode[] };

export interface ParseMarkdownOptions {
  mentionTargets?: MentionTarget[];
}

/**
 * Validates that a candidate URL string parses cleanly with `http:` or `https:` protocol.
 * Rejects `javascript:`, `data:`, `vbscript:`, relative URLs, etc.
 */
export function toSafeHttpUrl(raw: string): string | null {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

function stripTrailingPunctuation(raw: string): { url: string; trailing: string } {
  let end = raw.length;
  while (end > 0) {
    const ch = raw[end - 1]!;
    if (ch === "." || ch === "," || ch === "!" || ch === "?" || ch === ";" || ch === ":") {
      end -= 1;
      continue;
    }
    if (ch === ")") {
      const slice = raw.slice(0, end);
      const opens = (slice.match(/\(/g) ?? []).length;
      const closes = (slice.match(/\)/g) ?? []).length;
      if (closes > opens) {
        end -= 1;
        continue;
      }
    }
    break;
  }
  return {
    url: raw.slice(0, end),
    trailing: raw.slice(end),
  };
}

function pushText(out: InlineNode[], value: string): void {
  if (!value) return;
  const last = out[out.length - 1];
  if (last && last.type === "text") {
    last.value += value;
  } else {
    out.push({ type: "text", value });
  }
}

function isWordChar(ch: string | undefined): boolean {
  return Boolean(ch && /[a-zA-Z0-9_]/.test(ch));
}

export function parseInlineNodes(input: string, options?: ParseMarkdownOptions): InlineNode[] {
  const nodes: InlineNode[] = [];
  const targets = [...(options?.mentionTargets ?? [])]
    .filter((t) => t.displayName.trim().length > 0)
    .sort((a, b) => b.displayName.length - a.displayName.length);

  let i = 0;
  while (i < input.length) {
    // 1. Inline code `...`
    if (input[i] === "`") {
      const closeIdx = input.indexOf("`", i + 1);
      if (closeIdx > i + 1 && !input.slice(i + 1, closeIdx).includes("\n")) {
        nodes.push({ type: "inline_code", value: input.slice(i + 1, closeIdx) });
        i = closeIdx + 1;
        continue;
      }
    }

    // 2. Bold **...**
    if (input.startsWith("**", i)) {
      const closeIdx = input.indexOf("**", i + 2);
      if (closeIdx > i + 2 && !input.slice(i + 2, closeIdx).includes("\n")) {
        nodes.push({
          type: "bold",
          children: parseInlineNodes(input.slice(i + 2, closeIdx), options),
        });
        i = closeIdx + 2;
        continue;
      }
    }

    // 3. Strikethrough ~~...~~
    if (input.startsWith("~~", i)) {
      const closeIdx = input.indexOf("~~", i + 2);
      if (closeIdx > i + 2 && !input.slice(i + 2, closeIdx).includes("\n")) {
        nodes.push({
          type: "strike",
          children: parseInlineNodes(input.slice(i + 2, closeIdx), options),
        });
        i = closeIdx + 2;
        continue;
      }
    }

    // 4. Italic *...* (require non-space immediately after opening and before closing)
    if (input[i] === "*" && !input.startsWith("**", i)) {
      const closeIdx = findClosingSingleStar(input, i + 1);
      if (closeIdx > i + 1) {
        const inner = input.slice(i + 1, closeIdx);
        if (!/^\s/.test(inner) && !/\s$/.test(inner) && !inner.includes("\n")) {
          nodes.push({
            type: "italic",
            children: parseInlineNodes(inner, options),
          });
          i = closeIdx + 1;
          continue;
        }
      }
    }

    // 5. Markdown link [label](url) -> ONLY safe http/https URL becomes a link node
    if (input[i] === "[") {
      const mdLinkMatch = /^\[([^\]\n]+)\]\(([^)\s]+)\)/.exec(input.slice(i));
      if (mdLinkMatch) {
        const [full, label, rawHref] = mdLinkMatch;
        const safeHref = toSafeHttpUrl(rawHref!);
        if (safeHref) {
          nodes.push({ type: "link", href: safeHref, label: label! });
          i += full.length;
          continue;
        }
        // Unsafe URL scheme (e.g. javascript:, data:, vbscript:) -> keep literal text
        pushText(nodes, full);
        i += full.length;
        continue;
      }
    }

    // 6. Auto-link bare http:// or https:// URLs (schemes like javascript: / data: / vbscript: stay plain text)
    if (
      (input.startsWith("https://", i) || input.startsWith("http://", i)) &&
      (i === 0 || !isWordChar(input[i - 1]))
    ) {
      const rawMatch = /^https?:\/\/[^\s<>]+/.exec(input.slice(i));
      if (rawMatch) {
        const { url, trailing } = stripTrailingPunctuation(rawMatch[0]);
        const safeHref = toSafeHttpUrl(url);
        if (safeHref) {
          nodes.push({ type: "link", href: safeHref, label: url });
          pushText(nodes, trailing);
          i += rawMatch[0].length;
          continue;
        }
      }
    }

    // 7. Mentions (@channel/@here/@everyone broadcast mentions and @DisplayName user mentions)
    if (input[i] === "@" && (i === 0 || !isWordChar(input[i - 1]))) {
      const rest = input.slice(i + 1);
      const broadcastHandle = (["channel", "here", "everyone"] as const).find((handle) => {
        if (!rest.startsWith(handle)) return false;
        const nextChar = rest[handle.length];
        if (!nextChar) return true;
        if (!/[\s.,!?;:)\]]/.test(nextChar)) return false;
        if (nextChar === "." && rest[handle.length + 1] && isWordChar(rest[handle.length + 1])) {
          return false;
        }
        return true;
      });
      if (broadcastHandle) {
        nodes.push({
          type: "broadcast_mention",
          handle: broadcastHandle,
        });
        i += 1 + broadcastHandle.length;
        continue;
      }

      const matchedTarget = targets.find((target) => {
        if (!rest.startsWith(target.displayName)) return false;
        const nextChar = rest[target.displayName.length];
        return !nextChar || /[\s.,!?;:)\]]/.test(nextChar);
      });
      if (matchedTarget) {
        nodes.push({
          type: "mention",
          displayName: matchedTarget.displayName,
          userId: matchedTarget.userId,
        });
        i += 1 + matchedTarget.displayName.length;
        continue;
      }
    }

    pushText(nodes, input[i]!);
    i += 1;
  }

  return nodes;
}

function findClosingSingleStar(input: string, fromIdx: number): number {
  let idx = fromIdx;
  while (idx < input.length) {
    if (input[idx] === "\n") return -1;
    if (input[idx] === "*") {
      if (input[idx + 1] === "*") {
        idx += 2;
        continue;
      }
      return idx;
    }
    idx += 1;
  }
  return -1;
}

/**
 * Parses message text into a validated Markdown-lite AST (no raw HTML injection).
 */
export function parseMarkdownLite(input: string, options?: ParseMarkdownOptions): BlockNode[] {
  const normalized = input.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const blocks: BlockNode[] = [];
  let paragraphLines: string[] = [];

  const flushParagraph = () => {
    if (paragraphLines.length === 0) return;
    blocks.push({
      type: "paragraph",
      inlines: parseInlineNodes(paragraphLines.join("\n"), options),
    });
    paragraphLines = [];
  };

  let idx = 0;
  while (idx < lines.length) {
    const line = lines[idx]!;

    // Fenced code block ```[lang]
    if (line.startsWith("```")) {
      let endIdx = -1;
      for (let j = idx + 1; j < lines.length; j += 1) {
        if (lines[j]!.trimEnd() === "```") {
          endIdx = j;
          break;
        }
      }
      if (endIdx !== -1) {
        flushParagraph();
        const lang = line.slice(3).trim() || undefined;
        const code = lines.slice(idx + 1, endIdx).join("\n");
        blocks.push({ type: "code_block", language: lang, code });
        idx = endIdx + 1;
        continue;
      }
    }

    // Blockquote lines starting with "> " or lone ">"
    if (line.startsWith("> ") || line === ">") {
      flushParagraph();
      const quoteLines: string[] = [];
      while (idx < lines.length && (lines[idx]!.startsWith("> ") || lines[idx] === ">")) {
        const qLine = lines[idx]!;
        quoteLines.push(qLine.startsWith("> ") ? qLine.slice(2) : "");
        idx += 1;
      }
      blocks.push({
        type: "blockquote",
        blocks: parseMarkdownLite(quoteLines.join("\n"), options),
      });
      continue;
    }

    // Blank line splits paragraphs cleanly
    if (line.trim() === "") {
      flushParagraph();
      idx += 1;
      continue;
    }

    paragraphLines.push(line);
    idx += 1;
  }

  flushParagraph();
  return blocks;
}
