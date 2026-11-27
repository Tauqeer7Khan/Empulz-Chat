# Empulz Chat WebSocket Protocol (`v: 1`)

## Connection & Authentication

- **Endpoint:** `GET /ws` (WebSocket upgrade)
- **Origin Enforcement:** Upgrade requests without `Origin === WEB_ORIGIN` are rejected with HTTP `403`.
- **No Tokens in URL:** Never pass JWTs or WS tickets in the URL path or query string.
- **First-Frame Auth:** Within **5 seconds** of opening the socket, the client must send `{ "type": "auth", "ticket": "<opaque-ticket>" }`.
  - Tickets come from `POST /api/v1/auth/ws-ticket` (30s TTL) and are consumed atomically with Valkey `GETDEL` (replay rejected with `4401`).
  - The server verifies the ticket's `sessionId` is active (`revoked_at IS NULL AND expires_at > now()`) in PostgreSQL.

## Client Frames (`v: 1` strict discriminated union)

| Frame `type`  | Fields                       | Description                                                                                  |
| ------------- | ---------------------------- | -------------------------------------------------------------------------------------------- |
| `auth`        | `v?: 1`, `ticket: string`    | Must be the first frame after connect within 5s                                              |
| `subscribe`   | `v?: 1`, `workspaceId: uuid` | Verifies active DB workspace membership & loads joined channel IDs (max 5 workspaces/socket) |
| `unsubscribe` | `v?: 1`, `workspaceId: uuid` | Stops workspace event delivery on this socket                                                |
| `ping`        | `v?: 1`                      | Application-level keepalive (responds with `{ v: 1, type: "pong" }`)                         |

## Server Frames

| Frame `type`                                                                                          | Fields                                                   | Description                                                                          |
| ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `authed`                                                                                              | `v: 1`, `userId`, `sessionId`                            | Sent after successful ticket & active session verification                           |
| `subscribed`                                                                                          | `v: 1`, `workspaceId`                                    | Workspace subscription confirmed                                                     |
| `unsubscribed`                                                                                        | `v: 1`, `workspaceId`                                    | Workspace unsubscribed                                                               |
| `pong`                                                                                                | `v: 1`                                                   | Response to client `ping` frame                                                      |
| `error`                                                                                               | `v: 1`, `code`, `message`                                | Non-fatal error (invalid frame, non-member subscribe, workspace removal `"removed"`) |
| `message.created` \| `message.updated` \| `message.deleted` \| `reaction.added` \| `reaction.removed` | `v: 1`, `type`, `workspaceId`, `channelId`, `ts`, `data` | Live channel event fanned out to joined channel members                              |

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
