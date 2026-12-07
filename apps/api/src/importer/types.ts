export type ImportSourceType = "slack" | "pumble";

export interface ParsedImportUser {
  externalId: string;
  username: string;
  displayName: string;
  email: string | null;
  isBot: boolean;
}

export interface ParsedImportReaction {
  emoji: string;
  externalUserIds: string[];
}

export interface ParsedImportMessage {
  externalId: string;
  externalUserId: string | null;
  channelName: string;
  body: string;
  createdAt: Date;
  threadExternalId: string | null;
  reactions: ParsedImportReaction[];
}

export interface ParsedImportChannel {
  externalId: string;
  name: string;
  isPrivate: boolean;
  topic: string | null;
  description: string | null;
}

export interface ParsedImportArchive {
  users: ParsedImportUser[];
  channels: ParsedImportChannel[];
  messages: ParsedImportMessage[];
}

const SLACK_EMOJI_MAP: Record<string, string> = {
  "+1": "👍",
  thumbsup: "👍",
  "-1": "👎",
  thumbsdown: "👎",
  heart: "❤️",
  rocket: "🚀",
  tada: "🎉",
  eyes: "👀",
  fire: "🔥",
  white_check_mark: "✅",
  heavy_check_mark: "✔️",
  x: "❌",
  smile: "😄",
  grinning: "😀",
  joy: "😂",
  laughing: "😆",
  thinking_face: "🤔",
  clap: "👏",
  raised_hands: "🙌",
  pray: "🙏",
  100: "💯",
  star: "⭐",
  warning: "⚠️",
  bug: "🐛",
};

/**
 * Normalizes a reaction shortcode or emoji string to fit `message_reactions` (1..32 UTF-8 bytes).
 */
export function normalizeReactionEmoji(raw: string): string {
  const cleaned = raw.trim().replace(/^:|:$/g, "");
  if (!cleaned) return "👍";
  const mapped = SLACK_EMOJI_MAP[cleaned.toLowerCase()];
  if (mapped) return mapped;

  // Truncate safely by UTF-8 byte length <= 32
  let out = cleaned;
  while (Buffer.byteLength(out, "utf8") > 32 && out.length > 1) {
    out = out.slice(0, -1);
  }
  return out || "👍";
}

/**
 * Sanitizes an imported channel name into Empulz Chat's lowercase channel naming format (max 80 chars).
 */
export function normalizeChannelName(raw: string, fallback = "imported-channel"): string {
  const normalized = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return normalized || fallback;
}
