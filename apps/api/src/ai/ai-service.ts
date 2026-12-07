import type { Pool, PoolClient } from "pg";
import { canAccessChannel } from "../authz/index.js";
import type { AiSummaryActionItem } from "../db/schema/ai-summaries.js";
import { withTenantContext } from "../security/rls-context.js";

export type SummarySinceRange = "24h" | "unread" | "all";

export interface ChannelSummaryDto {
  id: string;
  workspaceId: string;
  channelId: string;
  userId: string;
  messageCount: number;
  fromMessageId: string | null;
  toMessageId: string | null;
  summaryMarkdown: string;
  keyDecisions: string[];
  actionItems: AiSummaryActionItem[];
  createdAt: string;
  provider: "openai" | "heuristic" | "cache";
}

interface TranscriptMessageRow {
  id: string;
  author_id: string;
  author_name: string;
  body: string;
  created_at: Date;
}

interface AiSummaryRow {
  id: string;
  workspace_id: string;
  channel_id: string;
  user_id: string;
  message_count: number;
  from_message_id: string | null;
  to_message_id: string | null;
  summary_markdown: string;
  key_decisions: string[];
  action_items: AiSummaryActionItem[];
  created_at: Date;
}

const DECISION_REGEX =
  /\b(let's go with|decided|decision:|agreed|approved|finalized|we will use|confirmed)\b/i;
const ACTION_ITEM_REGEX =
  /\b(i will|i'll|can you|could you|please|todo:|action item:|need to|follow up|deploy|review|open a pr)\b/i;
const URL_REGEX = /https?:\/\/[^\s<>()]+/gi;

function toSummaryDto(
  row: AiSummaryRow,
  provider: ChannelSummaryDto["provider"],
): ChannelSummaryDto {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    channelId: row.channel_id,
    userId: row.user_id,
    messageCount: row.message_count,
    fromMessageId: row.from_message_id,
    toMessageId: row.to_message_id,
    summaryMarkdown: row.summary_markdown,
    keyDecisions: Array.isArray(row.key_decisions) ? row.key_decisions : [],
    actionItems: Array.isArray(row.action_items) ? row.action_items : [],
    createdAt: row.created_at.toISOString(),
    provider,
  };
}

/**
 * Zero-cost extractive heuristic NLP fallback when no LLM API key is configured.
 */
export function runHeuristicSummary(
  channelName: string,
  messages: TranscriptMessageRow[],
): {
  summaryMarkdown: string;
  keyDecisions: string[];
  actionItems: AiSummaryActionItem[];
} {
  const participants = Array.from(new Set(messages.map((m) => m.author_name)));
  const keyDecisions: string[] = [];
  const actionItems: AiSummaryActionItem[] = [];
  const questions: string[] = [];
  const links = new Set<string>();

  for (const m of messages) {
    const clean = m.body.trim().replace(/\s+/g, " ");
    if (!clean) continue;

    if (DECISION_REGEX.test(clean) && keyDecisions.length < 6) {
      keyDecisions.push(`${m.author_name}: ${clean.slice(0, 180)}`);
    }

    if (ACTION_ITEM_REGEX.test(clean) && actionItems.length < 8) {
      const mentionMatch = /@([a-zA-Z0-9._-]+)/.exec(clean);
      actionItems.push({
        task: clean.slice(0, 180),
        assignee: mentionMatch?.[1] ?? m.author_name,
        messageId: m.id,
      });
    }

    if (clean.includes("?") && questions.length < 4) {
      questions.push(`${m.author_name}: ${clean.slice(0, 140)}`);
    }

    const foundUrls = clean.match(URL_REGEX);
    if (foundUrls) {
      for (const u of foundUrls) {
        if (links.size < 5) links.add(u);
      }
    }
  }

  const lines: string[] = [
    `### Catch-Up Summary — #${channelName}`,
    `Summarized **${messages.length}** message${messages.length === 1 ? "" : "s"} from **${participants.length}** participant${participants.length === 1 ? "" : "s"} (${participants.slice(0, 6).join(", ")}${participants.length > 6 ? ", ..." : ""}).`,
  ];

  if (keyDecisions.length > 0) {
    lines.push("", "**Key Decisions:**", ...keyDecisions.map((d) => `- ${d}`));
  }

  if (actionItems.length > 0) {
    lines.push(
      "",
      "**Action Items:**",
      ...actionItems.map((a) => `- ${a.task}${a.assignee ? ` _(${a.assignee})_` : ""}`),
    );
  }

  if (questions.length > 0) {
    lines.push("", "**Open Questions:**", ...questions.map((q) => `- ${q}`));
  }

  if (links.size > 0) {
    lines.push("", "**Referenced Links:**", ...Array.from(links).map((l) => `- ${l}`));
  }

  if (keyDecisions.length === 0 && actionItems.length === 0 && questions.length === 0) {
    const highlights = messages
      .slice(-3)
      .map((m) => `- **${m.author_name}:** ${m.body.slice(0, 140)}`);
    lines.push("", "**Recent Highlights:**", ...highlights);
  }

  return {
    summaryMarkdown: lines.join("\n"),
    keyDecisions,
    actionItems,
  };
}

async function callOpenAiSummary(params: {
  apiKey: string;
  channelName: string;
  messages: TranscriptMessageRow[];
  fetchImpl?: typeof fetch;
}): Promise<{
  summaryMarkdown: string;
  keyDecisions: string[];
  actionItems: AiSummaryActionItem[];
} | null> {
  const transcript = params.messages
    .map(
      (m) => `[${m.created_at.toISOString()}] (${m.id}) ${m.author_name}: ${m.body.slice(0, 500)}`,
    )
    .join("\n");

  const fetchFn = params.fetchImpl ?? fetch;
  try {
    const res = await fetchFn("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${params.apiKey}`,
      },
      body: JSON.stringify({
        model: "gpt-4o-mini",
        response_format: { type: "json_object" },
        messages: [
          {
            role: "system",
            content:
              'You summarize team chat transcripts. Return JSON with keys: "summaryMarkdown" (string), "keyDecisions" (string[]), and "actionItems" (array of { "task": string, "assignee"?: string, "messageId"?: string }).',
          },
          {
            role: "user",
            content: `Summarize channel #${params.channelName}:\n\n${transcript}`,
          },
        ],
      }),
      signal: AbortSignal.timeout(8_000),
    });

    if (!res.ok) return null;
    const json = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = json.choices?.[0]?.message?.content;
    if (!content) return null;
    const parsed = JSON.parse(content) as {
      summaryMarkdown?: string;
      keyDecisions?: unknown;
      actionItems?: unknown;
    };
    if (typeof parsed.summaryMarkdown !== "string" || !parsed.summaryMarkdown.trim()) {
      return null;
    }

    const keyDecisions = Array.isArray(parsed.keyDecisions)
      ? parsed.keyDecisions.filter((d): d is string => typeof d === "string")
      : [];
    const actionItems: AiSummaryActionItem[] = Array.isArray(parsed.actionItems)
      ? parsed.actionItems
          .filter(
            (a): a is AiSummaryActionItem =>
              Boolean(a) &&
              typeof a === "object" &&
              typeof (a as AiSummaryActionItem).task === "string",
          )
          .map((a) => ({
            task: a.task,
            ...(typeof a.assignee === "string" ? { assignee: a.assignee } : {}),
            ...(typeof a.messageId === "string" ? { messageId: a.messageId } : {}),
          }))
      : [];

    return {
      summaryMarkdown: parsed.summaryMarkdown.trim(),
      keyDecisions,
      actionItems,
    };
  } catch {
    return null;
  }
}

async function fetchEligibleMessages(
  client: PoolClient,
  params: {
    workspaceId: string;
    channelId: string;
    userId: string;
    since: SummarySinceRange;
    limit: number;
  },
): Promise<TranscriptMessageRow[]> {
  let unreadAfterId: string | null = null;
  if (params.since === "unread") {
    const readRes = await client.query<{ last_read_message_id: string | null }>(
      `SELECT last_read_message_id FROM channel_members WHERE channel_id = $1 AND user_id = $2 LIMIT 1`,
      [params.channelId, params.userId],
    );
    unreadAfterId = readRes.rows[0]?.last_read_message_id ?? null;
  }

  const conditions = [
    "m.workspace_id = $1",
    "m.channel_id = $2",
    "m.deleted_at IS NULL",
    "m.ephemeral_expires_at IS NULL",
    "m.is_one_time_view = false",
    "m.encrypted_secret_payload IS NULL",
    "m.kind = 'user'",
  ];
  const queryParams: unknown[] = [params.workspaceId, params.channelId];

  if (params.since === "unread" && unreadAfterId) {
    queryParams.push(unreadAfterId);
    conditions.push(`m.id > $${queryParams.length}::uuid`);
  } else if (params.since === "24h" || params.since === "unread") {
    conditions.push("m.created_at >= now() - interval '24 hours'");
  }

  queryParams.push(params.limit);

  const res = await client.query<TranscriptMessageRow>(
    `SELECT m.id, m.author_id, u.display_name AS author_name, m.body, m.created_at
     FROM messages m
     JOIN users u ON u.id = m.author_id
     WHERE ${conditions.join(" AND ")}
     ORDER BY m.created_at DESC
     LIMIT $${queryParams.length}`,
    queryParams,
  );

  return res.rows.reverse();
}

/**
 * Generates (or returns a fresh cached) Catch-Me-Up summary for a channel.
 */
export async function generateChannelSummary(
  pool: Pool,
  params: {
    workspaceId: string;
    channelId: string;
    userId: string;
    workspaceRole: "owner" | "admin" | "member";
    since?: SummarySinceRange;
    limit?: number;
    apiKey?: string;
    fetchImpl?: typeof fetch;
  },
): Promise<
  | { ok: true; summary: ChannelSummaryDto }
  | { ok: false; status: number; code: string; message: string }
> {
  const since = params.since ?? "24h";
  const safeLimit = Math.max(1, Math.min(100, Math.floor(params.limit ?? 100)));

  const prep = await withTenantContext(
    pool,
    { workspaceId: params.workspaceId, userId: params.userId },
    async (_tx, client) => {
      const access = await canAccessChannel(
        client,
        { userId: params.userId, workspaceRole: params.workspaceRole },
        params.channelId,
        "read",
      );
      if (!access.allowed) {
        return { errorStatus: 403, errorCode: "FORBIDDEN", errorMessage: "Cannot access channel" };
      }

      const chRes = await client.query<{ name: string | null }>(
        `SELECT name FROM channels WHERE id = $1 AND workspace_id = $2`,
        [params.channelId, params.workspaceId],
      );
      const channelName = chRes.rows[0]?.name ?? "channel";

      const messages = await fetchEligibleMessages(client, {
        workspaceId: params.workspaceId,
        channelId: params.channelId,
        userId: params.userId,
        since,
        limit: safeLimit,
      });

      const latestMsgId = messages.length > 0 ? messages[messages.length - 1]!.id : null;

      if (latestMsgId) {
        const cacheRes = await client.query<AiSummaryRow>(
          `SELECT * FROM ai_summaries
           WHERE workspace_id = $1
             AND channel_id = $2
             AND to_message_id = $3
             AND created_at >= now() - interval '5 minutes'
           ORDER BY created_at DESC
           LIMIT 1`,
          [params.workspaceId, params.channelId, latestMsgId],
        );
        if (cacheRes.rows[0]) {
          return { cached: toSummaryDto(cacheRes.rows[0], "cache") };
        }
      }

      return { channelName, messages };
    },
  );

  if ("errorStatus" in prep) {
    return {
      ok: false,
      status: prep.errorStatus ?? 403,
      code: prep.errorCode ?? "FORBIDDEN",
      message: prep.errorMessage ?? "Forbidden",
    };
  }

  if ("cached" in prep && prep.cached) {
    return { ok: true, summary: prep.cached };
  }

  const { channelName, messages } = prep;
  if (messages.length === 0) {
    return {
      ok: true,
      summary: {
        id: "empty-summary",
        workspaceId: params.workspaceId,
        channelId: params.channelId,
        userId: params.userId,
        messageCount: 0,
        fromMessageId: null,
        toMessageId: null,
        summaryMarkdown: `### Catch-Up Summary — #${channelName}\nNo eligible messages found in this range.`,
        keyDecisions: [],
        actionItems: [],
        createdAt: new Date().toISOString(),
        provider: "heuristic",
      },
    };
  }

  const llmKey = params.apiKey ?? process.env.OPENAI_API_KEY ?? process.env.AI_API_KEY;
  let provider: "openai" | "heuristic" = "heuristic";
  let generated: {
    summaryMarkdown: string;
    keyDecisions: string[];
    actionItems: AiSummaryActionItem[];
  } | null = null;

  if (llmKey) {
    generated = await callOpenAiSummary({
      apiKey: llmKey,
      channelName,
      messages,
      fetchImpl: params.fetchImpl,
    });
    if (generated) {
      provider = "openai";
    }
  }

  if (!generated) {
    generated = runHeuristicSummary(channelName, messages);
    provider = "heuristic";
  }

  const fromMessageId = messages[0]!.id;
  const toMessageId = messages[messages.length - 1]!.id;

  const saved = await withTenantContext(
    pool,
    { workspaceId: params.workspaceId, userId: params.userId },
    async (_tx, client) => {
      const res = await client.query<AiSummaryRow>(
        `INSERT INTO ai_summaries (
           workspace_id, channel_id, user_id, message_count, from_message_id, to_message_id,
           summary_markdown, key_decisions, action_items
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb)
         RETURNING *`,
        [
          params.workspaceId,
          params.channelId,
          params.userId,
          messages.length,
          fromMessageId,
          toMessageId,
          generated.summaryMarkdown,
          JSON.stringify(generated.keyDecisions),
          JSON.stringify(generated.actionItems),
        ],
      );
      return res.rows[0]!;
    },
  );

  return { ok: true, summary: toSummaryDto(saved, provider) };
}
