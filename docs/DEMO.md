# Empulz Chat — 5-Minute Stakeholder Demo Guide

## 1. Environment Setup (Run Before the Meeting)

Ensure Docker services (`postgres` on `5433`, `valkey` on `6380`) are running, apply all migrations, seed the **Acme Labs** demo dataset, and start the dev stack:

```bash
pnpm infra:up
pnpm db:migrate
pnpm db:seed:demo
pnpm dev
```

_(Optional background worker for live GitHub link unfurling and Google Calendar FreeBusy sync:)_

```bash
pnpm --filter @empulz/worker dev
```

Run sanity verification anytime before presenting:

```bash
pnpm demo:verify
```

---

## 2. Two-Browser Window Layout

Open two isolated browser sessions side-by-side (`http://localhost:5173`):

| Window           | Browser             | User             | Role  | Email             | Password       |
| ---------------- | ------------------- | ---------------- | ----- | ----------------- | -------------- |
| **Left Window**  | Chrome (Regular)    | **Alice Chen**   | Owner | `alice@acme.test` | `Password123!` |
| **Right Window** | Firefox / Incognito | **Bob Martinez** | Admin | `bob@acme.test`   | `Password123!` |

_(Optional 3rd non-member test user: `charlie@acme.test` / `Password123!`, Member.)_

---

## 3. 5-Minute Walkthrough Script

### Step 1 — Real-Time Messaging & Optimistic UI (45s)

1. In both windows, open **Acme Labs** -> `#general`.
2. In the **Left Window (Alice)**, begin typing a message without sending yet.
3. Point to the **Right Window (Bob)**: `"Alice Chen is typing..."` appears in real time (3s throttled WebSocket typing).
4. Press `Enter` in Alice's window:
   - Alice sees instant optimistic delivery resolved cleanly via idempotent `clientMsgId`.
   - Bob receives the message over WebSocket immediately without refreshing.

### Step 2 — Live Reactions & Inline Edits (45s)

1. In the **Right Window (Bob)**, hover Alice's message and add the `🚀` reaction.
2. Show the reaction count increment instantaneously in **Alice's window** (including optimistic toggle feedback).
3. In the **Left Window (Alice)**, click **Edit**, update the text, and press `Enter`:
   - Both windows immediately show the updated body plus the `(edited)` label.

### Step 3 — Safe Markdown-Lite AST & Code Blocks (30s)

1. In `#engineering`, point out the pre-seeded TypeScript code block (`NonAllowlistedHostError`) and date dividers (`Yesterday` / `Today`).
2. Have Alice send a message with **bold**, _italic_, inline code, and a fenced code block:
   - Everything renders cleanly from a validated AST (`apps/web/src/lib/markdown-lite.ts`) with zero `dangerouslySetInnerHTML`.

### Step 4 — Unread Bold State, Mention Pills & Cross-Tab Read Sync (45s)

1. Have **Alice** switch to `#random` (leaving `#engineering` inactive).
2. In the **Right Window (Bob)**, open `#engineering`, type `@Alice`, select `@Alice Chen`, and send the message.
3. Point to **Alice's sidebar**: `#engineering` immediately turns bold with a red `1` mention badge.
4. Have Alice click `#engineering`: the `New` unread divider appears, `POST /read` clears the badge forward-only, and any other tab open for Alice clears automatically via `read.updated`.

### Step 5 — Calendar Status & Presence Grace Window (45s)

1. Point out **Bob Martinez's** `📅` `"In a meeting"` status badge beside his author header (seeded from Google Calendar source) and **Alice Chen's** manual `"Building the future 🚀"` status in the sidebar footer.
2. Click Alice's status in the bottom-left footer to show presets (`Focusing`, `Vacation`, etc.) — explain that manual statuses are never overwritten by automatic calendar sync.
3. Close **Bob's browser tab** completely:
   - Wait 5 seconds (the reload-flapping grace timer) and watch Bob's presence dot in Alice's DM/Members view transition from green (`Online`) to gray (`Offline`).

### Step 6 — GitHub Link Unfurling & SSRF Allowlist (45s)

1. Re-open `#engineering` and point to the rich **GitHub** preview card for `https://github.com/facebook/react/issues/1000` (`Issue #1000`, `open` state badge, `@gaearon`, `rel="noopener noreferrer"`).
2. Explain the security model: async BullMQ `@empulz/worker`, OAuth tokens encrypted with AAD-bound AES-256-GCM (`APP_ENCRYPTION_KEY`), and outbound HTTP strictly allowlisted to `https://api.github.com` (for GitHub) and `https://www.googleapis.com` / `https://oauth2.googleapis.com` (for Google Calendar) with no redirects.

### Step 7 — Private Channels & Workspace Governance (45s)

1. Show `#leadership` (lock icon) visible to **Alice** and **Bob**, hidden (`404`) from non-member **Charlie**.
2. Open **Workspace Settings** -> **Members / Invites / Integrations** to show role-ranked governance (Owner/Admin/Member), fragment-only (`#t=`) invite links, and GitHub / Google Calendar OAuth controls.

---

## 4. Known Limitations & Demo Debt

These intentional Demo Cut shortcuts are tracked in `STATUS.md` before Phase 0–9 hardening:

- **Event Replay Catch-up:** Real-time WS delivery uses fire-and-forget Valkey Pub/Sub; clients catch up on reconnect/focus via keyset `GET /messages?after=` plus latest-page reconcile (`seq` + `channel_events` log arrives in Phase 3).
- **Roles & Permissions:** Workspace roles use a single hardcoded `workspace_members.role` column (`owner` / `admin` / `member`) behind the shared `canAccessChannel` seam (upgraded to custom roles & permission bitfields in Phase 2).
- **No Message Virtualization / Rich Editor:** Message feed loads paginated batches cleanly (`Load older`) with a plain auto-resizing textarea (virtualized scrolling & TipTap editor arrive in Phase 4).
- **GitHub & Calendar Scopes:** GitHub unfurling is strictly allowlisted to `api.github.com` issues/PRs/repos (no generic link unfurler or R2 file uploads yet, scheduled in Phase 6). Google Calendar runs in OAuth Testing mode with `calendar.freebusy`.
- **Single-Node Dev Environment:** Email verification is bypassed cleanly in local development (`AUTO_VERIFY_EMAIL=true`, refused when `NODE_ENV=production`).
