export interface SearchMatchInput {
  id: string;
  channelId: string;
  channelName: string;
  authorName: string;
  body: string;
  createdAt: Date;
}

export interface SynthesizedCitation {
  index: number;
  messageId: string;
  channelId: string;
  channelName: string;
  authorName: string;
  excerpt: string;
  createdAt: string;
}

export interface SearchSynthesisResult {
  answer: string;
  citations: SynthesizedCitation[];
  provider: "openai" | "heuristic";
}

/**
 * Synthesizes a direct answer with `[1]`, `[2]` citation tags from matched channel messages.
 */
export async function synthesizeSearchAnswer(
  query: string,
  matchedMessages: SearchMatchInput[],
  options?: { apiKey?: string; fetchImpl?: typeof fetch },
): Promise<SearchSynthesisResult> {
  const topMatches = matchedMessages.slice(0, 6);
  const citations: SynthesizedCitation[] = topMatches.map((m, idx) => ({
    index: idx + 1,
    messageId: m.id,
    channelId: m.channelId,
    channelName: m.channelName,
    authorName: m.authorName,
    excerpt: m.body.trim().slice(0, 180),
    createdAt: m.createdAt.toISOString(),
  }));

  if (citations.length === 0) {
    return {
      answer: `No accessible messages matched "${query.trim()}".`,
      citations: [],
      provider: "heuristic",
    };
  }

  const llmKey = options?.apiKey ?? process.env.OPENAI_API_KEY ?? process.env.AI_API_KEY;
  if (llmKey) {
    const fetchFn = options?.fetchImpl ?? fetch;
    try {
      const context = citations
        .map((c) => `[${c.index}] (#${c.channelName}, ${c.authorName}): ${c.excerpt}`)
        .join("\n");
      const res = await fetchFn("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${llmKey}`,
        },
        body: JSON.stringify({
          model: "gpt-4o-mini",
          messages: [
            {
              role: "system",
              content:
                "Answer the user's workspace search query concisely using ONLY the numbered message snippets provided. Include inline citation markers like [1] or [2].",
            },
            {
              role: "user",
              content: `Query: ${query}\n\nSnippets:\n${context}`,
            },
          ],
        }),
        signal: AbortSignal.timeout(8_000),
      });

      if (res.ok) {
        const json = (await res.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        const content = json.choices?.[0]?.message?.content?.trim();
        if (content) {
          return { answer: content, citations, provider: "openai" };
        }
      }
    } catch {
      // Fall back to extractive synthesis
    }
  }

  const bulletSummary = citations
    .slice(0, 4)
    .map((c) => `**${c.authorName}** in #${c.channelName} noted: "${c.excerpt}" [${c.index}]`)
    .join(" ");

  return {
    answer: `Based on ${citations.length} relevant message${citations.length === 1 ? "" : "s"}: ${bulletSummary}`,
    citations,
    provider: "heuristic",
  };
}
