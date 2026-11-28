# Empulz Chat WebSocket Protocol (`v: 1`)

## Connection & Authentication

- **Endpoint:** `GET /ws` (WebSocket upgrade)
- **Origin Enforcement:** Upgrade requests without `Origin === WEB_ORIGIN` are rejected with HTTP `403`.
- **No Tokens in URL:** Never pass JWTs or WS tickets in the URL path or query string.
- **First-Frame Auth:** Within **5 seconds** of opening the socket, the client must send `{ "type": "auth", "ticket": "<opaque-ticket>" }`.
  - Tickets come from `POST /api/v1/auth/ws-ticket` (30s TTL) and are consumed atomically with Valkey `GETDEL` (replay rejected with `4401`).
  - The server verifies the ticket's `sessionId` is active (`revoked_at IS NULL AND expires_at > now()`) in PostgreSQL.

## Client Frames (`v: 1` strict discriminated union)

| Frame `type`  | Fields                                          | Description                                                                                  |
| ------------- | ----------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `auth`        | `v?: 1`, `ticket: string`                       | Must be the first frame after connect within 5s                                              |
| `subscribe`   | `v?: 1`, `workspaceId: uuid`                    | Verifies active DB workspace membership & loads joined channel IDs (max 5 workspaces/socket) |
| `unsubscribe` | `v?: 1`, `workspaceId: uuid`                    | Stops workspace event delivery on this socket                                                |
| `ping`        | `v?: 1`                                         | Application-level keepalive (responds with `{ v: 1, type: "pong" }` & refreshes presence)    |
| `typing`      | `v?: 1`, `workspaceId: uuid`, `channelId: uuid` | Ephemeral typing indicator; requires subscribed workspace + channel membership (3s throttle) |

## Server Frames

| Frame `type`                                                                                          | Fields                                                                                                              | Description                                                                                 |
| ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `authed`                                                                                              | `v: 1`, `userId`, `sessionId`                                                                                       | Sent after successful ticket & active session verification                                  |
| `subscribed`                                                                                          | `v: 1`, `workspaceId`                                                                                               | Workspace subscription confirmed                                                            |
| `unsubscribed`                                                                                        | `v: 1`, `workspaceId`                                                                                               | Workspace unsubscribed                                                                      |
| `pong`                                                                                                | `v: 1`                                                                                                              | Response to client `ping` frame                                                             |
| `error`                                                                                               | `v: 1`, `code`, `message`                                                                                           | Non-fatal error (invalid frame, non-member subscribe/typing, workspace removal `"removed"`) |
| `read.updated`                                                                                        | `v: 1`, `workspaceId`, `channelId`, `lastReadMessageId`, `mentionCount`                                             | Private user control event (`ctrl:user`) pushed only to the reading user's sockets          |
| `message.created` \| `message.updated` \| `message.deleted` \| `reaction.added` \| `reaction.removed` | `v: 1`, `type`, `workspaceId`, `channelId`, `ts`, `data`                                                            | Live channel event fanned out to joined channel members                                     |
| `message.unfurl`                                                                                      | `v: 1`, `type`, `workspaceId`, `channelId`, `ts`, `data: { messageId, unfurls }`                                    | Link unfurl update delivered after worker persists `link_unfurls`                           |
| `typing.started`                                                                                      | `v: 1`, `type`, `workspaceId`, `channelId`, `ts`, `data: { userId }`                                                | Ephemeral typing broadcast to other channel members (never echoed to sender)                |
| `presence.changed`                                                                                    | `v: 1`, `type`, `workspaceId`, `ts`, `data: { userId, online }`                                                     | Workspace-wide user online/offline broadcast (channel-less)                                 |
| `member.status_updated`                                                                               | `v: 1`, `type`, `workspaceId`, `ts`, `data: { userId, customStatusText, customStatusEmoji, customStatusExpiresAt }` | Workspace-wide member custom status broadcast (channel-less)                                |
| `member.status_updated`                                                                               | `v: 1`, `type`, `workspaceId`, `ts`, `data: { userId, customStatusText, customStatusEmoji, customStatusExpiresAt }` | Workspace-wide member custom status broadcast (channel-less)                                |

## Close Codes

| Code   | Name                  | Cause                                                                                                     |
| ------ | --------------------- | --------------------------------------------------------------------------------------------------------- |
| `1001` | Going Away            | Graceful server shutdown                                                                                  |
| `1009` | Message Too Big       | Incoming payload exceeds **16 KB**                                                                        |
| `4400` | Bad Frames            | **3** malformed or schema-invalid client frames                                                           |
| `4401` | Auth Failed / Revoked | Missing auth within 5s, invalid/replayed ticket, or `session.revoked` (logout / refresh reuse)            |
| `4403` | Workspace Removed     | User removed from subscribed workspace and no other workspace subscriptions remain                        |
| `4408` | Backpressure          | Outbound `socket.bufferedAmount` exceeded **1 MB**; client should reconnect & catch up via REST `?after=` |
| `4409` | Socket Limit          | **6th** connection opened by same user evicted the oldest socket                                          |
| `4429` | Rate Limited          | Exceeded **30** inbound frames per **10 s** window on this socket                                         |

## Limits & Heartbeat

- **Max Payload:** `16 KB` (`16,384` bytes)
- **Rate Limit:** `30` frames / `10` seconds per socket
- **Max Concurrent Connections:** `5` sockets per user (FIFO eviction with `4409`)
- **Max Subscriptions:** `5` workspaces per socket
- **Send Backpressure Cap:** `1 MB` outbound buffer per socket
- **Heartbeat:** Protocol-level WS `ping` every `15 s` (terminates sockets unresponsive by next cycle), plus app-level `ping`/`pong`.
- **Typing Throttle:** Server drops duplicate `typing` frames faster than once every `3 s` per `(socket, channel)`. Every `typing` frame counts toward the `30` frames / `10 s` socket limit.
- **Presence ZSET (`presence:u:<userId>`):** Each authenticated socket is scored at `now + 45 s` (refreshed on WS `pong` & app `ping`), `EXPIRE 120 s` on writes, stale entries pruned with `ZREMRANGEBYSCORE`, and `ZREM` on close. Disconnects start a `5 s` grace timer before publishing `presence.changed { online: false }` (preventing reload flapping); `GET /api/v1/workspaces/:workspaceId/presence` snapshots up to `500` members via pipelined `ZCOUNT`.

## Client Reconnect, Heartbeat & Catch-up

- **Same-Origin Proxy Connection:** The browser connects to `/api/ws` (proxied in Vite to `/ws` with `changeOrigin: false` so `Origin` remains `WEB_ORIGIN`), requests a single-use ticket from `POST /api/v1/auth/ws-ticket`, and sends `{ v: 1, type: "auth", ticket }` as the first frame.
- **Heartbeat & Timeout:** Client sends `{ v: 1, type: "ping" }` every `15 s` and closes/reconnects if no `{ v: 1, type: "pong" }` arrives within `10 s`.
- **Full-Jitter Exponential Backoff:** Reconnect delay is `random() * min(30_000, 1_000 * 2 ** attempt)` (resets attempt counter after `10 s` stable open).
  - `4401`: performs one token refresh via `/api/v1/auth/refresh` and reconnects; logs out if refresh fails.
  - `4403`: clears workspace caches, shows access-removed notice, and navigates to `/`.
  - `4409`: transitions to manual reconnect state (`"Connected in another tab/window"`).
  - `4429`: waits at least `30_000 ms` before reconnecting.
  - `4400`: stops reconnecting (`console.error` in dev).
- **Catch-up:** After WS reconnects or browser tab returns to `visible`, the open channel fetches `GET .../messages?after=<lastKnownId>&limit=50` (up to `5` pages) plus a fresh latest page (`limit=50`) merged by `id` to reconcile edits, deletes, and reactions (resetting to the fresh latest page if the gap exceeds `5` pages).
