import { Queue } from "bullmq";
import type { Pool } from "pg";
import { attachQueueErrorHandler, createBullMqValkeyClient } from "../realtime/valkey.js";
import {
  BULLMQ_QUEUE_STREAMS_OPTIONS,
  GOOGLE_CALENDAR_SYNC_QUEUE_NAME,
  HIGH_FREQUENCY_JOB_RETENTION,
  closeRedisClientSafely,
  googleCalendarSyncJobSchema,
  type GoogleCalendarSyncJobPayload,
} from "@empulz/shared";
import type { DatabaseDependency, ValkeyDependency } from "../app.js";
import { decryptOAuthToken, encryptOAuthToken } from "../crypto/token-crypto.js";
import { publishWorkspaceEvent, type EventLogger } from "../realtime/events.js";
import { withTenantContext } from "../security/rls-context.js";
import { checkGoogleFreeBusy, refreshGoogleAccessToken } from "./google-calendar.js";

export const GOOGLE_CALENDAR_PROVIDER = "google_calendar" as const;
const CALENDAR_STATUS_TEXT = "In a meeting";
const CALENDAR_STATUS_EMOJI = "📅";
const FREEBUSY_WINDOW_MS = 15 * 60 * 1000;
const DEFAULT_CALENDAR_SYNC_REPEAT_EVERY_MS = 600_000;
const DEFAULT_CALENDAR_SYNC_INACTIVE_DAYS = 0;

export interface CalendarSyncLogger extends EventLogger {
  warn?: (obj: unknown, msg: string) => void;
}

export interface ProcessGoogleCalendarSyncDeps {
  db: Pool | DatabaseDependency;
  valkey: ValkeyDependency;
  encryptionKey?: string;
  googleClientId?: string;
  googleClientSecret?: string;
  inactiveDays?: number;
  fetchImpl?: typeof fetch;
  now?: () => number;
  logger?: CalendarSyncLogger;
}

export interface SyncMemberOutcome {
  action: "set_busy" | "cleared" | "preserved_manual" | "skipped" | "unchanged";
  reason?: "inactive";
}

export interface CalendarSyncScheduler {
  scheduleMemberSync(workspaceId: string, userId: string): Promise<void>;
  unscheduleMemberSync(workspaceId: string, userId: string): Promise<void>;
  triggerImmediateSync?(workspaceId: string, userId: string): Promise<void>;
  close?: () => Promise<void>;
}

/**
 * BullMQ repeatable job scheduler backed by Valkey.
 */
export function createBullMqCalendarSyncScheduler(
  valkeyUrl: string,
  options?: { repeatEveryMs?: number },
): CalendarSyncScheduler {
  const connection = createBullMqValkeyClient(valkeyUrl);
  const repeatEveryMs = Math.max(
    60_000,
    options?.repeatEveryMs ?? DEFAULT_CALENDAR_SYNC_REPEAT_EVERY_MS,
  );

  const queue = new Queue<GoogleCalendarSyncJobPayload>(GOOGLE_CALENDAR_SYNC_QUEUE_NAME, {
    connection,
    streams: BULLMQ_QUEUE_STREAMS_OPTIONS,
    defaultJobOptions: {
      attempts: 2,
      backoff: { type: "exponential", delay: 2_000 },
      ...HIGH_FREQUENCY_JOB_RETENTION,
    },
  });
  attachQueueErrorHandler(queue, GOOGLE_CALENDAR_SYNC_QUEUE_NAME);

  function schedulerId(workspaceId: string, userId: string): string {
    return `gcal-sync-${workspaceId}-${userId}`;
  }

  return {
    async scheduleMemberSync(workspaceId: string, userId: string): Promise<void> {
      await queue.upsertJobScheduler(
        schedulerId(workspaceId, userId),
        { every: repeatEveryMs },
        {
          name: GOOGLE_CALENDAR_SYNC_QUEUE_NAME,
          data: { workspaceId, userId },
          opts: { ...HIGH_FREQUENCY_JOB_RETENTION },
        },
      );
    },
    async unscheduleMemberSync(workspaceId: string, userId: string): Promise<void> {
      await queue.removeJobScheduler(schedulerId(workspaceId, userId));
    },
    async triggerImmediateSync(workspaceId: string, userId: string): Promise<void> {
      await queue.add(GOOGLE_CALENDAR_SYNC_QUEUE_NAME, { workspaceId, userId });
    },
    async close(): Promise<void> {
      await queue.close();
      await closeRedisClientSafely(connection);
    },
  };
}

/**
 * Syncs one member's Google Calendar FreeBusy status under tenant RLS,
 * preserving manual statuses and publishing `member.status_updated` when changed.
 */
export async function syncMemberGoogleCalendar(
  rawPayload: GoogleCalendarSyncJobPayload,
  deps: ProcessGoogleCalendarSyncDeps,
): Promise<SyncMemberOutcome> {
  const payload = googleCalendarSyncJobSchema.parse(rawPayload);
  if (!payload.workspaceId || !payload.userId) {
    return { action: "skipped" };
  }

  const { workspaceId, userId } = payload;
  const pool = deps.db as Pool;
  const nowMs = deps.now ? deps.now() : Date.now();
  const nowDate = new Date(nowMs);

  const preflight = await withTenantContext(pool, { workspaceId, userId }, async (_tx, client) => {
    const memberRes = await client.query<{
      custom_status_text: string | null;
      custom_status_emoji: string | null;
      custom_status_source: string;
      custom_status_expires_at: Date | null;
      calendar_sync_enabled: boolean;
    }>(
      `SELECT custom_status_text, custom_status_emoji, custom_status_source, custom_status_expires_at, calendar_sync_enabled
         FROM workspace_members
         WHERE workspace_id = $1 AND user_id = $2`,
      [workspaceId, userId],
    );

    const member = memberRes.rows[0];
    if (!member || !member.calendar_sync_enabled) {
      return { kind: "skip" as const };
    }

    const hasActiveManualStatus =
      member.custom_status_source === "manual" &&
      Boolean(member.custom_status_text && member.custom_status_text.trim().length > 0) &&
      (!member.custom_status_expires_at || member.custom_status_expires_at.getTime() > nowMs);

    if (hasActiveManualStatus) {
      return { kind: "manual" as const };
    }

    const inactiveDays = deps.inactiveDays ?? DEFAULT_CALENDAR_SYNC_INACTIVE_DAYS;
    if (inactiveDays > 0) {
      const sessionRes = await client.query<{ last_seen_at: Date | string | null }>(
        `SELECT MAX(last_seen_at) AS last_seen_at FROM sessions WHERE user_id = $1`,
        [userId],
      );
      const rawLastSeen = sessionRes.rows[0]?.last_seen_at;
      if (rawLastSeen) {
        const lastSeenMs =
          rawLastSeen instanceof Date ? rawLastSeen.getTime() : Date.parse(String(rawLastSeen));
        if (!Number.isNaN(lastSeenMs) && nowMs - lastSeenMs > inactiveDays * 86_400_000) {
          return { kind: "inactive" as const };
        }
      }
    }

    const oauthRes = await client.query<{
      access_token_ciphertext: string;
      refresh_token_ciphertext: string | null;
      token_expires_at: Date | null;
    }>(
      `SELECT access_token_ciphertext, refresh_token_ciphertext, token_expires_at
         FROM oauth_connections
         WHERE workspace_id = $1 AND user_id = $2 AND provider = $3
         LIMIT 1`,
      [workspaceId, userId, GOOGLE_CALENDAR_PROVIDER],
    );

    const oauthRow = oauthRes.rows[0];
    if (!oauthRow || !deps.encryptionKey) {
      return { kind: "skip" as const };
    }

    const aad = { workspaceId, userId, provider: GOOGLE_CALENDAR_PROVIDER };
    let accessToken: string;
    let refreshToken: string | undefined;
    try {
      accessToken = decryptOAuthToken(oauthRow.access_token_ciphertext, deps.encryptionKey, aad);
      if (oauthRow.refresh_token_ciphertext) {
        refreshToken = decryptOAuthToken(
          oauthRow.refresh_token_ciphertext,
          deps.encryptionKey,
          aad,
        );
      }
    } catch (err) {
      deps.logger?.warn?.(
        { errName: err instanceof Error ? err.name : "Error", workspaceId, userId },
        "Failed decrypting Google Calendar OAuth token",
      );
      return { kind: "skip" as const };
    }

    return {
      kind: "proceed" as const,
      member,
      accessToken,
      refreshToken,
      tokenExpiresAt: oauthRow.token_expires_at,
    };
  });

  if (preflight.kind === "skip") {
    return { action: "skipped" };
  }
  if (preflight.kind === "inactive") {
    return { action: "skipped", reason: "inactive" };
  }
  if (preflight.kind === "manual") {
    return { action: "preserved_manual" };
  }

  let activeToken = preflight.accessToken;
  const expiresSoon =
    preflight.tokenExpiresAt && preflight.tokenExpiresAt.getTime() <= nowMs + 60_000;

  if (
    expiresSoon &&
    preflight.refreshToken &&
    deps.googleClientId &&
    deps.googleClientSecret &&
    deps.encryptionKey
  ) {
    const refreshed = await refreshGoogleAccessToken(
      preflight.refreshToken,
      deps.googleClientId,
      deps.googleClientSecret,
      deps.fetchImpl,
    );
    activeToken = refreshed.accessToken;

    const newCipher = encryptOAuthToken(activeToken, deps.encryptionKey, {
      workspaceId,
      userId,
      provider: GOOGLE_CALENDAR_PROVIDER,
    });
    const newExpiresAt = refreshed.expiresInSeconds
      ? new Date(nowMs + refreshed.expiresInSeconds * 1000)
      : null;

    await withTenantContext(pool, { workspaceId, userId }, async (_tx, client) => {
      await client.query(
        `UPDATE oauth_connections
         SET access_token_ciphertext = $1, token_expires_at = $2, updated_at = now()
         WHERE workspace_id = $3 AND user_id = $4 AND provider = $5`,
        [newCipher, newExpiresAt, workspaceId, userId, GOOGLE_CALENDAR_PROVIDER],
      );
    });
  }

  const timeMin = nowDate.toISOString();
  const timeMax = new Date(nowMs + FREEBUSY_WINDOW_MS).toISOString();
  const freeBusy = await checkGoogleFreeBusy(activeToken, timeMin, timeMax, {
    fetchImpl: deps.fetchImpl,
  });

  if (freeBusy.isBusy) {
    const expiresAt = freeBusy.nextBusyEnd ? new Date(freeBusy.nextBusyEnd) : null;
    const updateResult = await withTenantContext(
      pool,
      { workspaceId, userId },
      async (_tx, client) => {
        const res = await client.query<{
          custom_status_text: string | null;
          custom_status_emoji: string | null;
          custom_status_expires_at: Date | null;
        }>(
          `UPDATE workspace_members
           SET custom_status_text = $1,
               custom_status_emoji = $2,
               custom_status_source = 'calendar',
               custom_status_expires_at = $3
           WHERE workspace_id = $4
             AND user_id = $5
             AND calendar_sync_enabled = true
             AND NOT (
               custom_status_source = 'manual'
               AND custom_status_text IS NOT NULL
               AND btrim(custom_status_text) <> ''
               AND (custom_status_expires_at IS NULL OR custom_status_expires_at > $6)
             )
           RETURNING custom_status_text, custom_status_emoji, custom_status_expires_at`,
          [CALENDAR_STATUS_TEXT, CALENDAR_STATUS_EMOJI, expiresAt, workspaceId, userId, nowDate],
        );
        return res.rows[0] ?? null;
      },
    );

    if (!updateResult) {
      return { action: "preserved_manual" };
    }

    await publishWorkspaceEvent(
      deps.valkey,
      {
        type: "member.status_updated",
        workspaceId,
        data: {
          userId,
          customStatusText: updateResult.custom_status_text,
          customStatusEmoji: updateResult.custom_status_emoji,
          customStatusExpiresAt: updateResult.custom_status_expires_at
            ? updateResult.custom_status_expires_at.toISOString()
            : null,
        },
      },
      deps.logger,
    );

    return { action: "set_busy" };
  }

  if (preflight.member.custom_status_source === "calendar") {
    const clearedRow = await withTenantContext(
      pool,
      { workspaceId, userId },
      async (_tx, client) => {
        const res = await client.query<{ user_id: string }>(
          `UPDATE workspace_members
           SET custom_status_text = NULL,
               custom_status_emoji = NULL,
               custom_status_source = 'manual',
               custom_status_expires_at = NULL
           WHERE workspace_id = $1
             AND user_id = $2
             AND custom_status_source = 'calendar'
           RETURNING user_id`,
          [workspaceId, userId],
        );
        return res.rows[0] ?? null;
      },
    );

    if (clearedRow) {
      await publishWorkspaceEvent(
        deps.valkey,
        {
          type: "member.status_updated",
          workspaceId,
          data: {
            userId,
            customStatusText: null,
            customStatusEmoji: null,
            customStatusExpiresAt: null,
          },
        },
        deps.logger,
      );
      return { action: "cleared" };
    }
  }

  return { action: "unchanged" };
}
