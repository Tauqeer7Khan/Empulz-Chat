import type { ValkeyDependency } from "../app.js";

export type WorkspaceEventType =
  "message.created" | "message.updated" | "message.deleted" | "reaction.added" | "reaction.removed";

export interface WorkspaceEvent<T = unknown> {
  v: 1;
  type: WorkspaceEventType;
  workspaceId: string;
  channelId: string;
  ts: string;
  data: T;
}

export interface EventLogger {
  error: (obj: unknown, msg: string) => void;
}

export function workspaceEventChannel(workspaceId: string): string {
  return `evt:workspace:${workspaceId}`;
}

/**
 * Publishes a workspace event to Valkey AFTER the DB transaction has committed.
 * Best-effort: logs and continues on publish failure so persisted writes succeed
 * (clients recover via GET /messages?after=).
 */
export async function publishWorkspaceEvent<T = unknown>(
  valkey: Pick<ValkeyDependency, "publish">,
  event: Omit<WorkspaceEvent<T>, "v" | "ts"> & { ts?: string },
  logger?: EventLogger,
): Promise<boolean> {
  const channel = workspaceEventChannel(event.workspaceId);
  const payload: WorkspaceEvent<T> = {
    v: 1,
    type: event.type,
    workspaceId: event.workspaceId,
    channelId: event.channelId,
    ts: event.ts ?? new Date().toISOString(),
    data: event.data,
  };

  try {
    await valkey.publish?.(channel, JSON.stringify(payload));
    return true;
  } catch (err) {
    logger?.error({ err, channel, type: event.type }, "Failed to publish workspace event");
    return false;
  }
}
