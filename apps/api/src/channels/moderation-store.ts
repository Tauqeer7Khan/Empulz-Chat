import crypto from "node:crypto";
import type { Redis } from "ioredis";
import type { ValkeyDependency } from "../app.js";

export type MessageReportReason = "spam" | "harassment" | "inappropriate" | "other";
export type MessageReportStatus = "pending" | "dismissed" | "actioned";
export type MessageReportResolutionAction =
  "dismiss" | "delete_message" | "warn_user" | "delete_and_warn";

export interface MessageReportRecord {
  id: string;
  workspaceId: string;
  channelId: string;
  messageId: string;
  reporterId: string;
  reporterName: string;
  reporterEmail: string;
  targetUserId: string | null;
  targetUserName: string | null;
  messagePreview: string;
  reason: MessageReportReason;
  details: string | null;
  status: MessageReportStatus;
  resolutionAction: MessageReportResolutionAction | null;
  resolutionNote: string | null;
  resolvedBy: string | null;
  resolvedAt: string | null;
  createdAt: string;
}

const FROZEN_CHANNEL_KEY_PREFIX = "channel:frozen:";
const REPORT_KEY_PREFIX = "mod:report:";
const REPORT_LIST_PREFIX = "mod:reports:";

type ValkeyModerationClient =
  ValkeyDependency | Partial<Pick<Redis, "get" | "set" | "del" | "mget" | "lpush" | "lrange">>;

function asModerationClient(valkey: ValkeyModerationClient) {
  return valkey as Partial<Pick<Redis, "get" | "set" | "del" | "mget" | "lpush" | "lrange">>;
}

export async function isChannelFrozen(
  valkey: ValkeyModerationClient,
  channelId: string,
): Promise<boolean> {
  const client = asModerationClient(valkey);
  if (typeof client.get !== "function") return false;
  const value = await client.get(`${FROZEN_CHANNEL_KEY_PREFIX}${channelId}`);
  return value === "1";
}

export async function setChannelFrozen(
  valkey: ValkeyModerationClient,
  channelId: string,
  frozen: boolean,
): Promise<void> {
  const client = asModerationClient(valkey);
  const key = `${FROZEN_CHANNEL_KEY_PREFIX}${channelId}`;
  if (frozen) {
    if (typeof client.set === "function") {
      await client.set(key, "1");
    }
  } else if (typeof client.del === "function") {
    await client.del(key);
  }
}

export async function getFrozenChannelIds(
  valkey: ValkeyModerationClient,
  channelIds: string[],
): Promise<Set<string>> {
  const frozen = new Set<string>();
  if (channelIds.length === 0) return frozen;
  const client = asModerationClient(valkey);
  const keys = channelIds.map((id) => `${FROZEN_CHANNEL_KEY_PREFIX}${id}`);
  if (typeof client.mget === "function") {
    const values = await client.mget(...keys);
    for (let i = 0; i < channelIds.length; i++) {
      if (values[i] === "1") {
        frozen.add(channelIds[i]!);
      }
    }
    return frozen;
  }
  if (typeof client.get === "function") {
    for (const id of channelIds) {
      if ((await client.get(`${FROZEN_CHANNEL_KEY_PREFIX}${id}`)) === "1") {
        frozen.add(id);
      }
    }
  }
  return frozen;
}

export async function createMessageReport(
  valkey: ValkeyModerationClient,
  input: Omit<
    MessageReportRecord,
    | "id"
    | "status"
    | "resolutionAction"
    | "resolutionNote"
    | "resolvedBy"
    | "resolvedAt"
    | "createdAt"
  >,
): Promise<MessageReportRecord> {
  const record: MessageReportRecord = {
    ...input,
    id: crypto.randomUUID(),
    status: "pending",
    resolutionAction: null,
    resolutionNote: null,
    resolvedBy: null,
    resolvedAt: null,
    createdAt: new Date().toISOString(),
  };

  const client = asModerationClient(valkey);
  if (typeof client.set === "function") {
    await client.set(
      `${REPORT_KEY_PREFIX}${input.workspaceId}:${record.id}`,
      JSON.stringify(record),
    );
  }
  if (typeof client.lpush === "function") {
    await client.lpush(`${REPORT_LIST_PREFIX}${input.workspaceId}`, record.id);
  }
  return record;
}

export async function getMessageReport(
  valkey: ValkeyModerationClient,
  workspaceId: string,
  reportId: string,
): Promise<MessageReportRecord | null> {
  const client = asModerationClient(valkey);
  if (typeof client.get !== "function") return null;
  const raw = await client.get(`${REPORT_KEY_PREFIX}${workspaceId}:${reportId}`);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as MessageReportRecord;
  } catch {
    return null;
  }
}

export async function saveMessageReport(
  valkey: ValkeyModerationClient,
  record: MessageReportRecord,
): Promise<void> {
  const client = asModerationClient(valkey);
  if (typeof client.set === "function") {
    await client.set(
      `${REPORT_KEY_PREFIX}${record.workspaceId}:${record.id}`,
      JSON.stringify(record),
    );
  }
}

export async function listMessageReports(
  valkey: ValkeyModerationClient,
  workspaceId: string,
  statusFilter?: MessageReportStatus,
): Promise<MessageReportRecord[]> {
  const client = asModerationClient(valkey);
  if (typeof client.lrange !== "function") return [];
  const ids = await client.lrange(`${REPORT_LIST_PREFIX}${workspaceId}`, 0, 199);
  if (ids.length === 0) return [];

  let raws: (string | null)[] = [];
  if (typeof client.mget === "function") {
    raws = await client.mget(...ids.map((id) => `${REPORT_KEY_PREFIX}${workspaceId}:${id}`));
  } else if (typeof client.get === "function") {
    raws = await Promise.all(
      ids.map((id) => client.get!(`${REPORT_KEY_PREFIX}${workspaceId}:${id}`)),
    );
  }

  const reports: MessageReportRecord[] = [];
  for (const raw of raws) {
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw) as MessageReportRecord;
      if (!statusFilter || parsed.status === statusFilter) {
        reports.push(parsed);
      }
    } catch {
      // Ignore malformed report payloads
    }
  }
  return reports;
}
