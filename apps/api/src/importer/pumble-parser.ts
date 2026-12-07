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

interface PumbleRawUser {
  id?: string;
  username?: string;
  name?: string;
  displayName?: string;
  email?: string;
  isBot?: boolean;
}

interface PumbleRawChannel {
  id?: string;
  name?: string;
  isPrivate?: boolean;
  type?: string;
  topic?: string;
  description?: string;
}

interface PumbleRawReaction {
  emoji?: string;
  code?: string;
  name?: string;
  users?: string[];
  userIds?: string[];
}

interface PumbleRawMessage {
  id?: string;
  userId?: string;
  senderId?: string;
  user?: string;
  text?: string;
  body?: string;
  createdAt?: string | number;
  timestamp?: string | number;
  ts?: string | number;
  threadId?: string;
  parentId?: string;
  reactions?: PumbleRawReaction[];
}

function parsePumbleDate(raw: string | number | undefined): Date {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    // Handle both epoch ms and epoch seconds
    return new Date(raw > 1e12 ? raw : raw * 1000);
  }
  if (typeof raw === "string" && raw.trim()) {
    const asNum = Number(raw);
    if (Number.isFinite(asNum) && asNum > 0) {
      return new Date(asNum > 1e12 ? asNum : asNum * 1000);
    }
    const parsed = new Date(raw);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return new Date();
}

function unwrapArray<T>(parsed: unknown, key: string): T[] {
  if (Array.isArray(parsed)) return parsed as T[];
  if (
    parsed &&
    typeof parsed === "object" &&
    Array.isArray((parsed as Record<string, unknown>)[key])
  ) {
    return (parsed as Record<string, unknown>)[key] as T[];
  }
  return [];
}

/**
 * Parses a Pumble workspace export `.zip` buffer into normalized users, channels, and messages.
 */
export function parsePumbleArchive(zipBuffer: Buffer): ParsedImportArchive {
  const zip = new AdmZip(zipBuffer);
  const entries = zip.getEntries();

  const usersEntry = entries.find(
    (e) => !e.isDirectory && /(?:^|\/)users\.json$/i.test(e.entryName),
  );
  const rawUsers = usersEntry
    ? unwrapArray<PumbleRawUser>(JSON.parse(usersEntry.getData().toString("utf8")), "users")
    : [];

  const users: ParsedImportUser[] = [];
  for (const raw of rawUsers) {
    if (!raw.id) continue;
    const username = (raw.username ?? raw.name ?? raw.id).trim().toLowerCase();
    const displayName = (raw.displayName ?? raw.name ?? username).trim() || username;
    users.push({
      externalId: raw.id,
      username,
      displayName: displayName.slice(0, 128),
      email: raw.email?.trim().toLowerCase() ?? null,
      isBot: Boolean(raw.isBot),
    });
  }

  const channelsEntry = entries.find(
    (e) => !e.isDirectory && /(?:^|\/)channels\.json$/i.test(e.entryName),
  );
  const rawChannels = channelsEntry
    ? unwrapArray<PumbleRawChannel>(
        JSON.parse(channelsEntry.getData().toString("utf8")),
        "channels",
      )
    : [];

  const channels: ParsedImportChannel[] = [];
  const channelIdToName = new Map<string, string>();

  for (const raw of rawChannels) {
    const rawName = raw.name?.trim();
    if (!rawName) continue;
    const normalized = normalizeChannelName(rawName);
    if (raw.id) channelIdToName.set(raw.id, normalized);
    channelIdToName.set(rawName, normalized);
    channels.push({
      externalId: raw.id ?? normalized,
      name: normalized,
      isPrivate: Boolean(raw.isPrivate || raw.type?.toLowerCase() === "private"),
      topic: raw.topic?.trim().slice(0, 250) ?? null,
      description: raw.description?.trim().slice(0, 1000) ?? null,
    });
  }

  const messages: ParsedImportMessage[] = [];
  for (const entry of entries) {
    if (entry.isDirectory) continue;
    if (!entry.entryName.endsWith(".json")) continue;
    if (/(?:^|\/)(?:users|channels|workspace)\.json$/i.test(entry.entryName)) continue;

    // Infer channel name from path: e.g. `messages/general.json` or `channels/general/messages.json` or `general/2026-01-01.json`
    const parts = entry.entryName.split("/").filter(Boolean);
    let inferredName = "imported-channel";
    if (parts.length >= 2) {
      if (parts[0] === "messages" && parts[1]) {
        inferredName = parts[1].replace(/\.json$/i, "");
      } else if (parts[0] === "channels" && parts[1]) {
        inferredName = parts[1];
      } else {
        inferredName = parts[0]!;
      }
    } else if (parts[0]) {
      inferredName = parts[0].replace(/\.json$/i, "");
    }
    const channelName = channelIdToName.get(inferredName) ?? normalizeChannelName(inferredName);

    if (!channels.some((c) => c.name === channelName)) {
      channels.push({
        externalId: channelName,
        name: channelName,
        isPrivate: false,
        topic: null,
        description: null,
      });
    }

    let rawMessages: PumbleRawMessage[];
    try {
      const parsed = JSON.parse(entry.getData().toString("utf8"));
      rawMessages = unwrapArray<PumbleRawMessage>(parsed, "messages");
    } catch {
      continue;
    }

    for (let idx = 0; idx < rawMessages.length; idx++) {
      const msg = rawMessages[idx]!;
      const body = (msg.text ?? msg.body ?? "").trim();
      if (!body) continue;

      const createdAt = parsePumbleDate(msg.createdAt ?? msg.timestamp ?? msg.ts);
      const externalId = msg.id ?? `${channelName}:${createdAt.getTime()}:${idx}`;
      const threadExternalId =
        msg.threadId && msg.threadId !== externalId
          ? msg.threadId
          : msg.parentId && msg.parentId !== externalId
            ? msg.parentId
            : null;

      const reactions: ParsedImportReaction[] = (msg.reactions ?? [])
        .map((r) => ({
          emoji: normalizeReactionEmoji(r.emoji ?? r.code ?? r.name ?? "👍"),
          externalUserIds: r.users ?? r.userIds ?? [],
        }))
        .filter((r) => r.externalUserIds.length > 0);

      messages.push({
        externalId,
        externalUserId: msg.userId ?? msg.senderId ?? msg.user ?? null,
        channelName,
        body,
        createdAt,
        threadExternalId,
        reactions,
      });
    }
  }

  messages.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  return { users, channels, messages };
}
