import AdmZip from "adm-zip";
import {
  normalizeChannelName,
  normalizeReactionEmoji,
  type ParsedImportArchive,
  type ParsedImportChannel,
  type ParsedImportMessage,
  type ParsedImportReaction,
  type ParsedImportUser,
} from "./types.js";

interface SlackRawUser {
  id?: string;
  name?: string;
  real_name?: string;
  email?: string;
  is_bot?: boolean;
  deleted?: boolean;
  profile?: {
    email?: string;
    display_name?: string;
    real_name?: string;
  };
}

interface SlackRawChannel {
  id?: string;
  name?: string;
  is_private?: boolean;
  topic?: { value?: string } | string;
  purpose?: { value?: string } | string;
}

interface SlackRawReaction {
  name?: string;
  users?: string[];
}

interface SlackRawFile {
  name?: string;
  title?: string;
  url_private?: string;
}

interface SlackRawMessage {
  type?: string;
  subtype?: string;
  user?: string;
  bot_id?: string;
  text?: string;
  ts?: string;
  thread_ts?: string;
  reactions?: SlackRawReaction[];
  files?: SlackRawFile[];
}

/**
 * Converts a Slack timestamp string (e.g. `"1700000000.000100"`) into a JS `Date`.
 */
export function parseSlackTimestamp(ts: string | undefined): Date {
  if (!ts) return new Date();
  const seconds = Number.parseFloat(ts);
  if (!Number.isFinite(seconds) || seconds <= 0) return new Date();
  return new Date(Math.round(seconds * 1000));
}

/**
 * Replaces Slack `<@U123456>` or `<@U123456|label>` mentions with `@username`.
 */
export function formatSlackMentions(text: string, userMap: Map<string, ParsedImportUser>): string {
  let formatted = text.replace(
    /<@([A-Z0-9]+)(?:\|([^>]+))?>/gi,
    (_match, uid: string, label?: string) => {
      const user = userMap.get(uid);
      if (user) return `@${user.username}`;
      if (label) return `@${label}`;
      return `@${uid}`;
    },
  );
  formatted = formatted
    .replace(/<!here(?:\|[^>]+)?>/gi, "@here")
    .replace(/<!channel(?:\|[^>]+)?>/gi, "@channel")
    .replace(/<!everyone(?:\|[^>]+)?>/gi, "@channel")
    .replace(/<#([A-Z0-9]+)\|([^>]+)>/gi, "#$2")
    .replace(/<(https?:\/\/[^|>]+)\|([^>]+)>/gi, "[$2]($1)")
    .replace(/<(https?:\/\/[^>]+)>/gi, "$1");
  return formatted;
}

function readJsonEntry<T>(zip: AdmZip, entryName: string): T | null {
  const entry = zip.getEntries().find((e) => !e.isDirectory && e.entryName === entryName);
  if (!entry) return null;
  try {
    return JSON.parse(entry.getData().toString("utf8")) as T;
  } catch {
    return null;
  }
}

function extractTextValue(val: { value?: string } | string | undefined): string | null {
  if (!val) return null;
  const raw = typeof val === "string" ? val : val.value;
  const trimmed = raw?.trim();
  return trimmed ? trimmed : null;
}

/**
 * Parses a Slack workspace export `.zip` buffer into normalized users, channels, and messages.
 */
export function parseSlackArchive(zipBuffer: Buffer): ParsedImportArchive {
  const zip = new AdmZip(zipBuffer);
  const entries = zip.getEntries();

  const rawUsers = readJsonEntry<SlackRawUser[]>(zip, "users.json") ?? [];
  const users: ParsedImportUser[] = [];
  const userMap = new Map<string, ParsedImportUser>();

  for (const raw of rawUsers) {
    if (!raw.id) continue;
    const username = (raw.name ?? raw.profile?.display_name ?? raw.id).trim().toLowerCase();
    const displayName =
      (raw.real_name ?? raw.profile?.real_name ?? raw.profile?.display_name ?? username).trim() ||
      username;
    const email = (raw.email ?? raw.profile?.email ?? null)?.trim().toLowerCase() ?? null;
    const parsedUser: ParsedImportUser = {
      externalId: raw.id,
      username,
      displayName: displayName.slice(0, 128),
      email,
      isBot: Boolean(raw.is_bot),
    };
    users.push(parsedUser);
    userMap.set(parsedUser.externalId, parsedUser);
  }

  const rawPublicChannels = readJsonEntry<SlackRawChannel[]>(zip, "channels.json") ?? [];
  const rawPrivateChannels = readJsonEntry<SlackRawChannel[]>(zip, "groups.json") ?? [];
  const channels: ParsedImportChannel[] = [];
  const dirToChannelName = new Map<string, string>();

  for (const raw of [...rawPublicChannels, ...rawPrivateChannels]) {
    const rawName = raw.name?.trim();
    if (!rawName) continue;
    const normalizedName = normalizeChannelName(rawName);
    dirToChannelName.set(rawName, normalizedName);
    channels.push({
      externalId: raw.id ?? normalizedName,
      name: normalizedName,
      isPrivate: Boolean(raw.is_private || rawPrivateChannels.includes(raw)),
      topic: extractTextValue(raw.topic)?.slice(0, 250) ?? null,
      description: extractTextValue(raw.purpose)?.slice(0, 1000) ?? null,
    });
  }

  const messages: ParsedImportMessage[] = [];
  const dailyFileRegex = /^([^/]+)\/(\d{4}-\d{2}-\d{2})\.json$/;

  for (const entry of entries) {
    if (entry.isDirectory) continue;
    const match = dailyFileRegex.exec(entry.entryName);
    if (!match) continue;
    const dirName = match[1]!;
    const channelName = dirToChannelName.get(dirName) ?? normalizeChannelName(dirName);

    // Ensure channel exists even if channels.json omitted it
    if (!channels.some((c) => c.name === channelName)) {
      channels.push({
        externalId: channelName,
        name: channelName,
        isPrivate: false,
        topic: null,
        description: null,
      });
    }

    let rawMessages: SlackRawMessage[];
    try {
      const parsed = JSON.parse(entry.getData().toString("utf8"));
      rawMessages = Array.isArray(parsed) ? (parsed as SlackRawMessage[]) : [];
    } catch {
      continue;
    }

    for (const msg of rawMessages) {
      if (msg.type && msg.type !== "message") continue;
      if (!msg.ts) continue;

      let body = formatSlackMentions(msg.text ?? "", userMap).trim();
      if (Array.isArray(msg.files) && msg.files.length > 0) {
        const fileNotes = msg.files
          .map((f) => {
            const label = f.title ?? f.name ?? "attachment";
            return f.url_private ? `[${label}](${f.url_private})` : `[Attachment: ${label}]`;
          })
          .join("\n");
        body = body ? `${body}\n${fileNotes}` : fileNotes;
      }
      if (!body) continue;

      const reactions: ParsedImportReaction[] = (msg.reactions ?? [])
        .filter((r) => r.name && Array.isArray(r.users) && r.users.length > 0)
        .map((r) => ({
          emoji: normalizeReactionEmoji(r.name!),
          externalUserIds: r.users!,
        }));

      const threadExternalId = msg.thread_ts && msg.thread_ts !== msg.ts ? msg.thread_ts : null;

      messages.push({
        externalId: msg.ts,
        externalUserId: msg.user ?? msg.bot_id ?? null,
        channelName,
        body,
        createdAt: parseSlackTimestamp(msg.ts),
        threadExternalId,
        reactions,
      });
    }
  }

  messages.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  return { users, channels, messages };
}
