# BullMQ Queues

All queues cap the BullMQ events stream at `maxLen: 1000` (`BULLMQ_QUEUE_STREAMS_OPTIONS` in `packages/shared/src/queues/retention.ts`) for Redis/Valkey `maxmemory-policy noeviction`.

`GOOGLE_CALENDAR_SYNC_INACTIVE_DAYS` defaults to `0` (disabled, no behavior change). When set to `1` or higher, `syncMemberGoogleCalendar` skips the Google FreeBusy API call for members whose latest `sessions.last_seen_at` is older than that many days.

| Queue Name | Schedule / Trigger | Completed Retention | Failed Retention | Owner File |
|---|---|---|---|---|
| `google-calendar-sync` | Every `GOOGLE_CALENDAR_SYNC_INTERVAL_MS` (default `600000` ms, min `60000` ms) per `(workspaceId, userId)` + immediate trigger | `true` | `{ count: 100, age: 604800 }` | `apps/api/src/integrations/google-sync.ts`, `apps/worker/src/worker.ts` |
| `calendar_early_reminders` | `* * * * *` | `true` | `{ count: 100, age: 604800 }` | `apps/worker/src/calendar-reminder-worker.ts` |
| `calendar_daily_digest` | `*/15 * * * *` | `true` | `{ count: 100, age: 604800 }` | `apps/worker/src/calendar-digest-worker.ts` |
| `purge_deleted_accounts` | `0 2 * * *` | `{ count: 30 }` | `{ count: 200, age: 2592000 }` | `apps/worker/src/account-purge-worker.ts` |
| `ephemeral-message-purge` | `0 * * * *` | `{ count: 30 }` | `{ count: 200, age: 2592000 }` | `apps/worker/src/ephemeral-purge-worker.ts` |
| `guest-membership-expiry` | `0 * * * *` | `{ count: 30 }` | `{ count: 200, age: 2592000 }` | `apps/worker/src/guest-expiry-worker.ts` |
| `analytics_nightly_rollup` | `0 1 * * *` | `{ count: 30 }` | `{ count: 200, age: 2592000 }` | `apps/worker/src/analytics-worker.ts` |
| `scheduled_messages` | Delayed producer (`queue.add`) | `true` | `20` | `apps/api/src/messages/scheduled-queue.ts`, `apps/worker/src/scheduled-message-worker.ts` |
| `message-reminder-delivery` | Delayed producer (`queue.add`) | `true` | `100` | `apps/api/src/messages/reminder-queue.ts`, `apps/worker/src/reminder-worker.ts` |
| `email_delivery` | Producer (`queue.add`) | `true` | `100` | `apps/api/src/auth/email-queue.ts`, `apps/worker/src/email-worker.ts` |
| `data_export` | Producer (`queue.add`) | `true` | `100` | `apps/api/src/auth/export-queue.ts`, `apps/worker/src/export-worker.ts` |
| `workspace_export` | Producer (`queue.add`) | `true` | `50` | `apps/api/src/workspaces/export-queue.ts`, `apps/worker/src/workspace-export-worker.ts` |
| `media_processing` | Producer (`queue.add`) | `true` | `100` | `apps/api/src/storage/media-queue.ts`, `apps/worker/src/media-worker.ts` |
| `github-unfurl` | Producer (`queue.add`) | `true` | `100` | `apps/api/src/integrations/unfurl-queue.ts`, `apps/worker/src/worker.ts` |
| `gdrive-unfurl` | Producer (`queue.add`) | `true` | `100` | `apps/api/src/integrations/unfurl-queue.ts`, `apps/worker/src/gdrive-worker.ts` |
| `generic-unfurl` | Producer (`queue.add`) | `true` | `100` | `apps/api/src/integrations/unfurl-queue.ts`, `apps/worker/src/worker.ts` |
| `push_notifications` | Producer (`queue.add`, optional delay) | `true` | `100` | `apps/api/src/push/push-queue.ts`, `apps/worker/src/push-worker.ts` |
| `workspace_importer` | Producer (`queue.add`) | `true` | `50` | `apps/api/src/importer/import-queue.ts`, `apps/worker/src/importer-worker.ts` |
