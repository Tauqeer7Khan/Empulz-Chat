# ⚡ Empulz Chat — Real-Time Team Communication & Collaboration Platform

[![Status: Planning Complete v3 - Demo Cut first](https://img.shields.io/badge/Status-Planning_Complete_v3_--_Demo_Cut_first-orange?style=for-the-badge)](#-current-status--build-progress)
[![Name: Empulz Chat](https://img.shields.io/badge/Name-Empulz_Chat-7C3AED?style=for-the-badge)](#-project-purpose--vision)
[![Architecture: Multi-Tenant Real-Time](https://img.shields.io/badge/Architecture-Multi--Tenant_Real--Time-0EA5E9?style=for-the-badge)](#-system-architecture)

> **"Fast as Pumble. Engineered like Slack. Governed like Discord."**

> Name finalized as **Empulz Chat** (replaced codename KOVA). Keep all brand strings centralized in `packages/shared/src/constants/brand.ts` so any future rename is a single-file change.

> 🗓️ **Plan version:** v3 (authored 27 Nov 2026). v1 (23 Nov 2026) was the architecture + security blueprint. v2 (24 Nov 2026) added the competitor gap analysis (Slack, Pumble, Discord), the developer's feature decisions, Discord-style roles/permissions, and a 4-tier roadmap (P0–P3). v3 adds the Demo Cut (Prototype) as the immediate first build target, prioritizing a fast-track working prototype (core chat essentials + Google Calendar & GitHub integrations) ahead of full-phase hardening.

---

## 📖 How to Read This File (Read First, Especially If You Are an AI Agent)

This file is the **single source of truth** for the project. It contains:

1. The roadmap (tiers P0 → P3, and numbered build phases inside them)
2. Everything **approved** (build it), **deferred** (do NOT build without explicit permission), **on hold** (undecided, do NOT build, discuss first) and **rejected** (never build)
3. Architecture, security model, schema, tech stack, project structure
4. Rules for AI agents, and a live progress table + session log

**Vocabulary used throughout**
- **Tier** = feature priority bucket: **Tier D** (Demo Cut prototype, built first), **P0** (core launch), **P1** (after core is hardened), **P2** (later), **P3** (much later / scale).
- **Tier D** = Demo Cut (Prototype), built before everything else so the developer can demo a fully working slice to leadership.
- **Phase** = numbered build step inside the roadmap. Phases 0–9 make up P0. Later phases belong to P1/P2/P3.
- **Deferred** = approved idea, but parked. Needs the developer's explicit permission before any work starts.
- **On Hold** = developer has not decided yet (needs explanation/discussion). Do not build.
- **Rejected** = decided against. Do not build, do not suggest again unless the developer asks.

**Product constraints locked by the developer**
- **No audio/video calls, huddles or screen sharing** (so no LiveKit/coturn anywhere).
- **UI language: English only.** No Hindi, no other languages, no RTL.
- **No monetization / billing** for now.
- Reactions use **standard Unicode emoji only** (the emoji already on everyone's phone).
- Unlimited message history on every workspace.

---

## 🚀 DEMO CUT (Prototype)

**Goal:** Provide an executive-ready, working prototype containing all essential team chat features in lightweight form, plus GitHub and Google Calendar integrations from day one. Built before Phase 0 remainder and Phase 1–9. After Demo Cut sign-off, we return to the standard phase roadmap to upgrade the lite parts to the full specification.

### Demo Cut Sub-steps

- **DC-0 Foundation:** 0.1 rename (done, `45edb28`), 0.2 infra (done, ports 5433/6380), 0.3 DB foundation + RLS (done, `03df04c`, follow-up `c06c2d2`), 0.4 API shell (Fastify 5, pino, health endpoints, graceful shutdown), 0.5 Web SPA shell (Vite, React 19, Tailwind v4, theme tokens, light/dark).
- **DC-1 Auth Lite:** signup/login/logout; Argon2id; JWT 15m + rotating `HttpOnly` refresh cookie (`SameSite` set, Origin/CSRF check on refresh); `sessions` table; basic Valkey rate limit on auth endpoints; email auto-verified in DEV ONLY via a flag that is refused when `NODE_ENV=production`; WS single-use 30s ticket (`GETDEL`); profile (display name, initials avatar); audit log entries for login success/failure and integration connect/disconnect; Zod strict validation on every route.
- **DC-2 Workspace & Channels Lite:** create workspace, simple invite link, workspace switcher, member list; hardcoded roles Owner/Admin/Member enforced ONLY through one seam function (`canAccessChannel` / `requireRole`) so the Phase 2 bitfield engine can replace it without touching callers; channels: public, private (membership-based), 1-on-1 DM (deterministic `dm_hash`); create/join/leave/archive, topic; admin can remove a member and the member's live sockets are evicted; basic system message "X joined".
- **DC-3 Real-time Messaging Lite:** persist-first `POST /messages`, `client_msg_id` idempotency, UUIDv7, WS gateway (ws + Valkey Pub/Sub) fan-out filtered by channel membership, optimistic UI (sending/sent/failed + retry), keyset pagination (no `OFFSET`), edit with "(edited)" label (no history table yet), soft delete, Unicode emoji reactions, direct `@user` mentions (`mentions` table), client jittered exponential backoff + 15s ping/pong, reconnect catch-up via `after=last_id` PLUS refetch of the latest page (so edits/deletes are not missed, since seq/channel_events come later), chat write rate limit.
- **DC-4 Chat UX essentials:** sidebar (channels + DMs), unread bold + mention pill (`last_read_message_id` + counters, no `COUNT(*)`), mark read on view, throttled typing indicator, multi-device presence dots (Valkey ZSET, no SQL writes), safe markdown-lite rendering from a validated AST (bold, italic, inline code, code block, http/https/mailto links; never `dangerouslySetInnerHTML`), emoji picker, plain textarea composer (Enter sends, Shift+Enter newline), date dividers + same-author grouping, load older on scroll up (no virtualization yet), dark/light mode, focus rings + prefers-reduced-motion, empty/loading/error states.
- **DC-5 GitHub integration:** connect account via OAuth/GitHub App per "Integration Notes" (if App-vs-OAuth choice changes scope, STOP and ask the developer), read-only minimal scopes, `oauth_connections` table with AES-256-GCM encrypted tokens (`APP_ENCRYPTION_KEY`), disconnect revokes + audit-logged; unfurl cards for GitHub issue/PR/commit/repo links via a HOST-ALLOWLISTED fetcher (`api.github.com` only; no generic URL fetching in the demo), `link_unfurls` table; uses the connected user's token for private repos, unauthenticated for public. Needs a minimal `apps/worker` (BullMQ) for async unfurl jobs. Repo activity feed via webhook is STRETCH (needs a public tunnel).
- **DC-6 Google Calendar integration:** Google OAuth with the minimal read-only Calendar scope (verify the exact scope before building), app stays in Google "Testing" mode with test users only (public verification is out of scope), encrypted tokens, BullMQ repeatable job reads current events and sets/clears status ("In a meeting" + emoji) on `workspace_members`; auto status must never override a manual status; user can disconnect; connect/disconnect audit-logged.
- **DC-7 Demo readiness:** realistic seed data (3 users, several channels, DMs, messages, reactions, one GitHub link), `docs/DEMO.md` with a click-by-click 2-browser demo script, rehearsal run, reduced verification proofs (below), and a short "known limitations" list to tell the boss honestly.
- **STRETCH (only after DC-7 is signed off, each needs developer OK):** basic Postgres FTS search (membership-filtered), file/image upload (needs dev storage decision, Open Item 9), `Cmd+K` quick switcher, GitHub repo activity feed.

### Demo Cut Sign-off Checklist (Reduced Proofs)
- [ ] Cross-tenant RLS isolation test passes; no context = 0 rows
- [ ] Protected endpoints return 401 unauthenticated; non-member gets 403 on private channel/DM
- [ ] Auth endpoints return 429 when rate limited; WS ticket replay rejected
- [ ] Duplicate `POST /messages` with same `client_msg_id` inserts 1 row
- [ ] Two browsers, two users: live message, reaction, edit, delete, typing, presence all work
- [ ] Removed member loses live socket within seconds
- [ ] OAuth tokens are encrypted at rest (verify in DB); disconnect revokes
- [ ] GitHub link in chat renders a card; fetcher refuses any non-allowlisted host
- [ ] Calendar event sets "In a meeting" status and clears it after; manual status is not overridden
- [ ] `pnpm check` and `pnpm test:integration` pass

### 💳 Demo Debt (Shortcuts Taken in Demo Cut, Paid Back in Full Phases)

| Shortcut | Paid Back in |
|---|---|
| Email auto-verify in dev mode | Phase 1 (full email verification flow + token expiration) |
| No 2FA / passkeys / password reset / Turnstile / HIBP | Phase 1 (WebAuthn passkeys, TOTP 2FA + recovery codes, reset flow, Turnstile, HIBP) |
| Hardcoded roles (Owner/Admin/Member) using a temporary `role` column on `workspace_members` | Phase 2 (migrated to `roles` + `member_roles` tables) |
| No permission overwrites or granular bitfield engine | Phase 2 (Discord-style permission bitfield + channel/category overwrites) |
| Reconnect catch-up by `after=last_id` + refetch (no `seq` / `channel_events`) | Phase 3 (per-channel monotonic `seq` + `channel_events` catch-up log) |
| No message edit history table, no 5s undo send | Phase 3 (`message_edits` table, undo send buffer) |
| No virtualization, plain textarea composer, no delta-sync cache | Phase 4 (`@tanstack/react-virtual`, TipTap rich editor, client delta-sync cache) |
| No DND schedules, per-channel notification preferences, or 45s smart push suppression | Phase 5 (granular notification prefs, DND schedules, BullMQ push suppression) |
| GitHub fetcher is allowlist-only (`api.github.com`); no generic URL unfurler or file pipeline | Phase 6 (SSRF-hardened generic unfurler, R2 quarantine + AV + thumbnail pipeline) |
| Google Calendar in test-user mode; no public app verification | Phase 8 / Open Item 7 (Google public app verification / Drive picker) |
| No Admin Audit viewer UI, no automated backups (PITR), no OpenTelemetry / error tracking | Phase 0.6 (Worker observability skeleton) and Phase 9 (Admin Audit Viewer, backups drill) |
| WS ticket payload is `{userId, sessionId}` (workspace checked at subscribe time) | DC-3 (workspace membership checked at WS channel subscribe rather than handshake ticket) |
| Signup returns 409 on existing email | Phase 1 (enumeration hardening / generic message flow in Phase 1) |
| sessions has no RLS (lookup by refresh_token_hash precedes identity) and users has no RLS (email/id lookup only; app-level filtering, fix in Phase 1) | Phase 1 (account-level auth architecture; minimal empulz_app grants) |
| Simple token-hash invite links (workspace_invites) without email-targeted invite records or domain auto-join | Phase 2 (full invites table, domain-based auto-join, email-bound invites in Phase 15) |
| Workspace/invite enumeration notes: nonexistent workspace returns 403 (same as non-member) to prevent workspace existence probing; invalid/expired/revoked invites return generic 404 | Phase 2 (formalized workspace discovery & access control policies) |
| Private channel member add without token/email invites: existing channel members can directly add workspace members to private channels | Phase 2 (granular private channel invite system & channel invite links) |
| Soft-deleted messages clear body (`''`), return `body: null` in DTOs, and retain `message_edits` history | Phase 3+ (scheduled purge policy for `message_edits` after soft deletion) |
| Mention filtering silently drops nonexistent/non-member/non-channel-member userIds; stored only in `message_mentions` | Phase 3 / 5 (`@here`/`@channel` + mention notification fan-out) |
| Message write rate limit fixed at 10 messages / 10 seconds per user | Phase 3+ (adaptive / workspace-tier burst limits & slow mode) |
| In-memory per-process WS registry (multi-node via fire-and-forget Valkey Pub/Sub; lost events recovered by client catch-up via REST `GET /messages?after=`; positive channel-membership cache bounded by 60s TTL) | Phase 3 (`seq` + `channel_events` replay log) |
| Edit and delete (`PATCH`/`DELETE` messages) allowed in archived channels (`canAccessChannel('read')` + `canModifyMessage`) | Phase 3 (strict archived-channel immutability policy) |
| Valkey Pub/Sub event publish errors are best-effort (logged and ignored; DB write still succeeds) | Phase 3 (`seq` + `channel_events` outbox / durable catch-up) |
| Mention counters (`unread_mention_count`) are not decremented when a mentioning message is deleted, and `POST /read` recompute is capped at `100` unread mentions (`ORDER BY message_id ASC LIMIT 100`) | DC-4a / Phase 5 (adjust unread mention counters on delete & full un-capped mention badge count) |
| Read state updates (`ctrl:user` `read.updated`) and presence changes (`presence.changed`) are fire-and-forget Valkey Pub/Sub; presence ZSET 45s expiry is not actively pushed on hard crashes (snapshot endpoint `GET /presence` caps at 500 members) | Phase 3 / Phase 5 (`seq` outbox & active presence expiry reaper) |
| No backfill of #general for pre-existing dev workspaces | Demo Cut dev data note (all new workspaces auto-create #general) |
| Generic "Join workspace?" invite prompt without workspace name preview; in-memory pending invite token lost on hard reload before login | Phase 2 (public invite metadata preview endpoint `GET /invites/:id/preview` or server-backed pre-login invite state) |

### 🛑 Do Not Paint Into a Corner
- Keep **UUIDv7** primary keys on all tables.
- Keep PostgreSQL **Row Level Security (RLS)** with `FORCE ROW LEVEL SECURITY`.
- Keep **`client_msg_id` idempotency** on message creation.
- Keep **dormant thread columns** in the schema (`parent_message_id`, `reply_count`, `latest_reply_at`).
- Keep **parameterized tenant context** (`set_config('app.current_workspace_id', $1, true)`).
- Enforce roles and channel access strictly through the **single permission seam** function (`canAccessChannel` / `requireRole`) so Phase 2 replaces only the implementation, not callers.
- Tenant context (workspace_id / user_id) must NEVER come from client-supplied headers, query params or body. It is derived only from the verified JWT/session plus a membership check in the database, then passed to withTenantContext.

### 📦 Moved to Demo Cut (Mapping Table)

| Feature | Was in Phase | Now in DC-step |
|---|---|---|
| Monorepo skeleton, Docker Compose, DB foundation + RLS | Phase 0 | DC-0 Foundation |
| Fastify 5 API shell & React 19 SPA shell | Phase 0 | DC-0 Foundation |
| Argon2id signup/login/logout, JWT + refresh cookie, sessions, basic rate limit, WS ticket | Phase 1 | DC-1 Auth Lite |
| Workspaces, invite link, member list, basic channels, 1-on-1 DMs, socket eviction | Phase 2 | DC-2 Workspace & Channels Lite |
| Persist-first messaging, UUIDv7, client_msg_id, WS fan-out, keyset pagination, edit/delete, reactions, @mentions | Phase 3 | DC-3 Real-time Messaging Lite |
| Sidebar, unread indicators, typing, presence dots, markdown-lite, textarea composer, date dividers, load older | Phase 4 & 5 | DC-4 Chat UX Essentials |
| GitHub account link, encrypted tokens, issue/PR unfurl cards (api.github.com allowlist) | Phase 8 | DC-5 GitHub Integration |
| Google Calendar sync, encrypted tokens, automated "In a meeting" status worker job | Phase 8 | DC-6 Google Calendar Integration |

---

## 🧭 Roadmap (Execution Order)

**Goal:** Build a production-grade, secure, multi-tenant team messaging platform in clean vertical slices — demo-able, verifiable and hardened after every phase.

### Tier D & Tier P0 — Demo Cut First, Then Core Launch (Phases 0–9)

| Step | Phase | Focus | Status |
|---|---|---|---|
| 0 | **Demo Cut (Prototype)** | Fast-track working prototype: core chat essentials (lite) + GitHub and Google Calendar integrations | ✅ |
| 0.5 | **Option B — Demo Cut Stretch Track (Complete)** | `DC-S1` (`Cmd+K` Quick Switcher ✅), `DC-S2a` (Postgres FTS search backend ✅), `DC-S2b` (FTS search Web UI ✅), `DC-S3` (GitHub repo activity feed ✅), `DC-S4a` (Presigned local `.storage/` engine & attachment linking ✅), `DC-S4b` (File upload UI, image lightbox & attachment previews ✅) | ✅ |
| 1 | **Phase 0: Foundation & Infra (Complete)** | Worker/CI automation (0.6 ✅) + OpenAPI 3.1 `/docs` & Phase 0 sign-off (0.7 ✅). *(0.1–0.5 shipped in DC-0)* | ✅ |
| 2 | **Phase 1: Auth & Security Hardening (Complete)** | Email verification flow (1.1 ✅), password reset (1.2 ✅), active sessions management & revocation (1.3 ✅), in-app password change & workspace audit log viewer (1.4 ✅). *(Future hardening backlog: TOTP 2FA + recovery codes, WebAuthn passkeys, Turnstile, HIBP)* | ✅ |
| 3 | **Phase 2: Roles, Permissions & Full Workspace Shell (Complete)** | Email invites via Mailpit & accept flow (2.1 ✅), channel lifecycle & moderation (2.2 ✅), 4-zone shell + Zone 4 drawers (threads/pins/members). *(Future RBAC backlog: custom roles bitfield, mpim group DMs)* | ✅ |
| 4 | **Phase 3: Real-Time Messaging Upgrades (Complete)** | Message threads & inline replies (3.1 ✅), pinned messages & pins drawer (3.2 ✅), user mentions autocomplete & `@channel`/`@here`/`@everyone` broadcast mentions (3.3 ✅). *(Future Phase 3 backlog: `seq` + `channel_events`, 5s undo send, edit history UI)* | ✅ |
| 5 | **Phase 4: Notifications & Offline Catch-up / Sync (Complete)** | Web Push notifications & offline dispatch worker (4.1 ✅), client offline outbox queue, resilient reconnection & `?after=` catch-up stream (4.2 ✅). *(Future Phase 4 UX backlog: virtualized scroll feed, TipTap rich composer, local cache delta-sync)* | ✅ |
| 6 | **Phase 5: Production Storage (S3/R2) & Rate Limiting Hardening (Complete)** | Multi-driver storage adapter (`STORAGE_DRIVER=local\|s3`, AWS SDK S3/Cloudflare R2 presigned PutObject/GetObject URLs & 302 download redirect) + `TRUST_PROXY` IP extraction & strict Valkey rate limits (`signup` 5/min, `messages` 30/10s, `search` 20/min, `password-reset` 3/15min). *(Notification prefs / DND / 45s suppression deferred to Phase 5.1+)* | ✅ |
| 7 | **Phase 6: Production Turn-Up, Smoke Tests & Roadmap Sign-Off (Complete)** | Production diagnostic script (`scripts/prod-check.sh` checking Node >= 22, pnpm, Postgres + 19 migrations, Valkey, Mailpit/SMTP), headless E2E smoke test (`scripts/smoke-test.ts` via `pnpm test:smoke`), `ci:local` integration, and Phases 0–6 sign-off (zero blockers). *(Future P0+ backlog: generic URL unfurler, AV/EXIF quarantine pipeline)* | ✅ |
| 7.5 | **UI/UX Remap & Complete Redesign Track (Steps R1–R6 — ✅ 100% Complete)** | Redesigned and remapped `apps/web` to match the `ui-ux-example/` engineering design system (Tailwind v4 `@theme`, Obsidian Studio dark / Crisp Daylight light palette, Inter + JetBrains Mono, 4-zone shell, compact 5-min message grouping, hover toolbars, AST Markdown + GitHub unfurls, uniform 380px Zone 4 drawers, modals/lightbox, standalone auth/onboarding/invite flows, and Profile & Workspace Admin settings hubs) while preserving all real-time WS hooks, Zustand stores, and test contracts. **Phases 0–6 + R1–R6 100% complete & CI verified.** | ✅ |
| 8 | **Phase 7: Multi-Tenant Search (Complete)** | `Cmd+K` / `Cmd+Shift+F` search with operators (`in:`, `from:`, `has:`, `before:`/`after:`), Postgres FTS + `pg_trgm` (`idx_messages_body_trgm`), strict pre-filter channel ACL (`channel_members` + RLS), operator autocomplete & active filter pills, jump-to-message `.flash-jump-highlight` | ✅ |
| 9 | **Phase 8: Integrations Expansion (Complete)** | **Google Drive** link previews (`drive.google.com/file/d/:id` & `docs.google.com/(document\|spreadsheets\|presentation)/d/:id`, Drive API v3 + SSRF-safe OpenGraph fallback, BullMQ `gdrive-unfurl` worker, `link_unfurls.provider`, `GoogleDriveUnfurlCard`, Workspace Settings status card), GitHub repo activity feed (DC-S3), Calendar freeBusy sync (DC-6) | ✅ |
| 10 | **Phase 9: Hardening, Account Lifecycle & Verification (Complete)** | GDPR **data export** (`data_export_jobs` + BullMQ `data_export` worker + storage pipeline + 24h download links) & **account deletion/anonymization** (`Deleted User`, membership cleanup, session revocation + `CTRL_SESSION_CHANNEL`, preserved messages, `auth.account_deleted`), Profile Settings Data Export & Danger Zone UI, `./scripts/prod-check.sh`, `pnpm ci:local`, E2E smoke test — **Tier D + Tier P0 100% Complete ✅** | ✅ |

### Tier P1 — After P0 Sign-Off (Phases 10–16, in this order)

| Step | Phase | Focus | Status |
|---|---|---|---|
| 11 | **Phase 10: Channel Organization & Teams** | Channel categories (Discord-style), default/auto-join channels, announcement (post-only) channels, slow mode, user groups (`@frontend-team`) via roles, **role requests** (new member picks a team; moderator approves) | ⬜ |
| 12 | **Phase 11: Moderation Kit** | Report message, mute, timeout, ban/kick, word filters (AutoMod), invite/link spam rules, moderator queue | ⬜ |
| 13 | **Phase 12: Polls, Saved Items, Reminders & Scheduled Send** | Native polls (anonymous option, closes at deadline), saved items, reminders, scheduled send | ⬜ |
| 14 | **Phase 13: Notification Extras & Out-of-Office (mid-P1)** | Keyword highlight alerts, notification schedules (work hours), **out-of-office auto-reply** (synced with status emoji + Google Calendar) | ⬜ |
| 15 | **Phase 14: Privacy & Sharing Features** | **Ephemeral / self-destructing messages + one-time-view secrets**, **personal access log**, **message forwarding + shared-message cards**, channel brief | ⬜ |
| 16 | **Phase 15: Onboarding & Access Rules** | Onboarding flows, workspace events, email-domain auto-join, invite allowlist, guest expiry dates | ⬜ |
| 17 | **Phase 16: Simple Admin Analytics (end of P1)** | Nightly rollup dashboard (members, active users, messages/day, storage, top channels). No DM content ever shown | ⬜ |

### Tier P2 — Later (Phases 17–18)

| Step | Phase | Focus | Status |
|---|---|---|---|
| 18 | **Phase 17: Visual Workflow Builder (start of P2)** | Admin builds rules visually, e.g. *user joins → send welcome DM → assign role*. Runs on the domain-event bus | ⬜ |
| 19 | **Phase 18: Bots, Webhooks & Block Kit (carried from v1 — confirm before building)** | Incoming Webhooks, HMAC-signed slash commands (3s ACK), Block Kit JSON UI, thin `/mcp` server. *Not re-discussed in v2; confirm scope with developer first. Related API/bot items are in "On Hold".* | ⬜ |

### Tier P3 — Much Later / Scale

| Step | Phase | Focus | Status |
|---|---|---|---|
| 20 | Phase 19 | Desktop (Tauri v2) + Mobile (Flutter) packaging; Web Push (VAPID), FCM, APNs | ⬜ |
| 21 | Phase 20 | **Import from Slack and Pumble only** | ⬜ |
| 22 | Phase 21 | Scale path: Meilisearch/Typesense search, Centrifugo gateway, table partitioning/Citus, Envelope Encryption (EKM) | ⬜ |
| 23 | Phase 22 | AI thread summaries + hybrid semantic search (`pgvector`) | ⬜ |
| 24 | Phase 23 | File content search (PDF/DOCX/TXT text extraction; OCR optional). **Ask "do we really need this?" before starting** | ⬜ |

**Rules:** The Demo Cut (Prototype, DC-0..DC-7) is complete. We are now executing **Option B — Demo Cut Stretch Track (`DC-S1` → `DC-S2a` → `DC-S2b` → `DC-S3` → `DC-S4`)**. **Option A (Normal Production Roadmap: Phase 0.6 Worker Observability & CI, Phase 0.7 Sign-off & OpenAPI `/docs`, Phase 1 Production Auth, Phase 2–4+)** executes immediately after the Option B Stretch Track completes. Never start Deferred / On Hold items without explicit permission (see sections below).

---

## 🎯 Project Purpose & Vision

Most clone tutorials build a toy WebSocket chat box that collapses under real users, leaks private channels in search, loses messages on reconnect, and breaks under basic attacks.

**Empulz Chat** is engineered to behave like a real production product:
- **Slack's engineering rigor:** persist-first HTTP writes + WebSocket fan-out, UUIDv7 IDs, idempotency keys, unified channels model, strict RBAC/RLS, audit logging.
- **Pumble's product lean-ness:** clean, fast UI, unlimited history, low infra footprint, zero enterprise bloat in P0.
- **Discord's community governance:** custom roles, granular permission overwrites, categories, moderation tooling, polls, onboarding.

---

## 🆚 Competitor Comparison Summary (Slack / Pumble / Discord)

Legend: ✅ has, ◐ partial/paid/limited, ❌ no. "Empulz Chat" column shows the decision.

| Feature | Slack | Pumble | Discord | Empulz Chat decision |
|---|---|---|---|---|
| Channels, DMs, group DMs | ✅ | ✅ | ✅ | P0 |
| Threads | ✅ | ✅ | ✅ | **Deferred** (permission needed) |
| Reactions | ✅ | ✅ | ✅ | P0 (Unicode only); custom emoji **Deferred** |
| Pins | ✅ | ✅ | ✅ | P0 (+`pins` table) |
| Saved items, reminders | ✅ | ✅ | ❌ | P1 |
| Scheduled send | ✅ | ✅ | ❌ | P1 |
| User groups / roles | ✅ | ◐ | ✅ | P1 (via roles) |
| `@here` / `@channel` | ✅ | ✅ | ✅ | P0 (specified below) |
| Custom roles + granular permissions | ◐ | ◐ | ✅ strong | P0 (Discord-grade) |
| Channel categories | ◐ | ◐ | ✅ | P1 |
| Forum / Q&A channels | ❌ | ❌ | ✅ | **Rejected** (for now) |
| Polls | ◐ | ◐ | ✅ | P1 |
| GIF picker | ◐ | ◐ | ✅ | **Deferred** |
| Docs / Canvas / Lists | ✅ | ◐ | ❌ | **Rejected** |
| Workflow builder | ✅ | ◐ | ◐ | P2 (start) |
| AI summaries / search | ✅ | ◐ | ◐ | P3 |
| Moderation (AutoMod, timeout, ban, reports) | ◐ | ◐ | ✅ strong | P1 |
| Onboarding flows, events | ◐ | ❌ | ✅ | P1 |
| External collaboration (Connect) | ✅ | ◐ | ✅ | **Rejected** |
| App directory / OAuth platform | ✅ | ◐ | ◐ | **On Hold** |
| Public API + SDKs | ✅ | ✅ | ✅ | **On Hold** |
| Email notifications / email-in | ✅ | ✅ | ❌ | **Rejected** (transactional auth emails only) |
| Import from other tools | ◐ | ✅ | ❌ | P3 (Slack + Pumble only) |
| Retention, legal hold, eDiscovery | ✅ ent. | ◐ | ❌ | **Rejected** |
| SSO / SCIM / SOC 2 | ✅ | ◐ | ❌ | **On Hold** |
| 2FA / passkeys | ✅ | ✅ | ✅ | P0 |
| Unlimited free history | ❌ | ✅ | ✅ | P0 |
| Admin analytics | ✅ | ◐ | ◐ | P1 (end, simple) |
| Multi-language UI | ✅ | ✅ | ✅ | **English only** |

---

## ✅ APPROVED FEATURES (Build These)

### P0
- Unified channels: public, private, 1-on-1 DM, group DM (`mpim`)
- Reactions with standard Unicode emoji only
- Pins (`pins` table), invites (`invites` table), system messages ("X joined", "topic changed", "channel renamed")
- Email verification, password reset, TOTP 2FA, recovery codes, passkeys (WebAuthn)
- Signup abuse protection: Cloudflare Turnstile, disposable-email blocking, HIBP (k-anonymity) breached-password check
- `@here` / `@channel` / `@everyone` + role mentions (spec below)
- Discord-style custom roles + granular permissions + overwrites (spec below)
- Mark as unread, jump to first unread, jump to date, Unreads view
- Undo send (5s window), edit history table, "(edited)" label on edited messages
- Event sequence numbers for edit/delete/reaction/membership catch-up
- Keyboard shortcuts + quick switcher (`Cmd+K` jumps to channels & people, not just search)
- Dark mode + accessibility basics (focus management, ARIA live regions, reduced motion, contrast)
- Account deletion + data export
- Observability (logs, metrics, tracing, error tracking), backups with PITR + restore drill
- Unlimited message history
- Integrations (late P0): GitHub linkage, Google Calendar sync, Google Drive (see "Integration Notes")
- Socket eviction on member removal / role change / permission change
- Notification preferences + mentions tables

### P1 (in build order)
1. Channel categories, default/auto-join channels, announcement channels, slow mode, user groups via roles, **role requests**
2. Moderation kit: report message, mute, timeout, ban/kick, word filters, invite/link spam rules
3. Native polls (anonymous option, closes at deadline), saved items, reminders, scheduled send
4. *(mid-P1)* Keyword highlight alerts, notification schedules (work hours), **out-of-office auto-reply** (syncs with status emoji + Google Calendar)
5. Ephemeral/self-destructing messages + one-time-view secrets, personal access log, message forwarding + shared-message cards, channel brief
6. Onboarding flows + events, email-domain auto-join, invite allowlist, guest expiry dates
7. *(end of P1)* Simple admin analytics

### P2
- Visual workflow builder (starts P2; e.g. join → welcome DM → assign role)
- Bots/webhooks/Block Kit/MCP carried from v1 (confirm first)

### P3
- Tauri desktop + Flutter mobile, push delivery
- Import from Slack and Pumble only
- Scale path (Meilisearch/Typesense, Centrifugo, partitioning, EKM)
- AI summaries + AI/semantic search
- File content search (PDF/DOCX/TXT; OCR optional) — *"do I really need this?"*

---

## 🅿️ DEFERRED (Approved Idea, Parked — **Explicit Permission Required Before Any Work**)

> AI agents: do **not** build, scaffold, or "prepare" these. Ask the developer first. Each stays at the very end of the roadmap, after everything else.

| # | Item | Notes |
|---|---|---|
| 1 | **Threads** (drawer UI, reply UX, thread inbox, follow/unfollow) | The `messages` table keeps dormant columns `parent_message_id`, `reply_count`, `latest_reply_at` from v1 so no later migration is needed. **No thread API or UI until permission.** Zone 4 drawer is still built for other content (details, profile, search results). |
| 2 | **Custom emoji** for reactions | Only Unicode emoji until permission |
| 3 | **GIF picker** | Tenor/Giphy with privacy proxy if ever built |
| 4 | **Notification load score** | Show users channels joined vs actually read; suggest muting/leaving; suggest archiving dead channels |
| 5 | **Ping etiquette hints** | Gentle warning when someone's `@channel`/`@here`/`@everyone` use is very high. **Admins/owners/top leaders exempt.** Cap set very high. *(Assumption: "channel usage" = broadcast ping usage; confirm when starting.)* |
| 6 | **Read-only external share links** | Share content with outsiders via expiring link, no guest seat |
| 7 | **Catch-me-up digest** | One ACL-safe digest per channel after vacation/DND instead of hundreds of unreads. Rule-based version cheap; AI version pairs with P3 AI work |
| 8 | **Expert finder** | Absolute last item of the whole roadmap |

---

## ⏸️ ON HOLD (Developer Has Not Decided — Needs Explanation/Discussion First)

> Do **not** build. When asked, explain in plain language, give resource cost and a recommendation, then wait.

| Item | What it is (short) | Prior recommendation |
|---|---|---|
| **Public API, SDKs, personal access tokens, bot users, modals, App Home, interactivity** | Documented HTTP endpoints, helper libraries, script keys, automation accounts, popup forms, per-app tab, buttons in messages | Build REST API + bot users/tokens + Block Kit buttons; skip SDK/modals/App Home |
| **App directory + OAuth app platform** ("Add to Slack" model) | Outside developers publish installable apps | Skip (very large). Webhooks/bot tokens cover own needs |
| **i18n infrastructure** | Text in translation files rather than hardcoded. *Product is English-only; this is only about internal code structure* | Not needed unless a language is ever added |
| **SSO (SAML/OIDC), SCIM, SOC 2 alignment** | Company-login, auto account sync, security audit certification | Matters only for big customers; P3 at earliest |
| **Async team rituals** (standups, check-ins, retros) | Scheduled prompts collected into one summary | Good feature; decide later |
| **Structured message types** (Question, Decision, Announcement, Incident, Task) | Message templates with special composer fields/filters | If ever built, start with Announcement + Question only |
| **Message triage inbox** | Done / Snooze / Follow-up per message, like email | Decide later |

---

## ❌ REJECTED FEATURES (Never Build)

~~Audio/video calls, huddles, screen sharing (LiveKit, coturn removed from stack)~~
~~Forum / Q&A channels~~ (reconsider only if developer asks)
~~Decision log~~
~~Thread → knowledge article~~
~~Resolve thread~~
~~Timezone-aware sending / timezone awareness~~
~~Personal rules engine~~
~~Secret scanning on paste~~ (developer judged it unnecessary for now)
~~"Who can see this?" audience badge~~
~~Privacy / screen-share blur mode~~
~~Self-hostable one-command setup~~
~~Bring-your-own-LLM~~
~~Agents as scoped members + MCP *client*~~
~~Local-first / offline mode (SQLite-WASM)~~
~~Full data portability tool ("leave Empulz Chat")~~ (basic data export is still approved)
~~Inline per-user translation~~
~~Hindi or any non-English UI language, RTL~~
~~Import from Discord~~ (Slack + Pumble import is approved for P3)
~~Self-serve billing / Stripe / monetization~~
~~Signup *raid* protection~~ (note: Turnstile + HIBP + disposable-email blocking at signup is approved; that is separate)
~~Email notifications, daily email digest, email-in-to-channel~~ (transactional auth emails — verification, reset — are still required)
~~Retention policies, legal hold, eDiscovery~~
~~Shared channels across workspaces (Slack Connect), Enterprise Grid~~
~~Data residency regions, DLP policies, sandbox/test workspaces~~
~~Canvas / Docs / Lists~~
~~Meeting recording, public app marketplace~~
~~Message read receipts per message~~ *(was in v1 P2; not carried — confirm if wanted)*

---

## 🧩 Domain Model

| Domain Primitive | Design Requirement |
|---|---|
| **Workspace (Tenant)** | Hard security boundary. All data scoped by `workspace_id` via PostgreSQL RLS. |
| **Unified Channels** | Public, private, DM, group DM in ONE `channels` table. |
| **Roles & Permissions** | Discord-style: roles with bitfield permissions, channel/category overwrites, role hierarchy. |
| **Messages** | Persistent, searchable. `messages.type` supports user + system messages. Thread columns dormant until Threads are permitted. |
| **Real-Time Delivery** | Authenticated HTTP POST → Postgres → Valkey Pub/Sub → WebSocket push. Never broadcast unpersisted messages. Per-channel sequence numbers make catch-up safe. |

---

## 🎨 UI/UX 4-Zone Architecture (Locked Shell Layout)

1. **Zone 1 — Workspace Rail (~64px):** workspace switcher, create/join, user avatar + status menu.
2. **Zone 2 — Navigation Sidebar (240–280px, collapsible):** quick views (Unreads, Mentions & Activity; *Threads view only after Threads permission*), collapsible sections/categories, channels (bold = unread, red pill = mentions), DMs with presence dots.
3. **Zone 3 — Main Viewport:** header (name, topic, pinned count, members, `Cmd+K`), virtualized feed (date dividers, same-author grouping, Markdown/code, unfurl cards, reactions, "(edited)" label, "Forwarded" label), rich composer (TipTap, mentions, slash menu, emoji picker, file upload, typing strip, undo-send toast).
4. **Zone 4 — Context Right Drawer (360–420px):** channel details/members/files, user profile card, search results. Opens without unmounting the feed.

**Always:** dark mode + light mode, full keyboard navigation, visible focus rings, `prefers-reduced-motion` respected.

---

## 🔐 Roles & Permissions Spec (Discord-Grade, P0 / Phase 2)

**Tables:** `roles`, `member_roles`, `channel_permission_overwrites` (covers channels and categories via `target_type`).

**Permission bitfield (`bigint`)** — at minimum: View Channel, Send Messages, Send in Announcement Channels, Read Message History, Add Reactions, Attach Files, Embed Links, Mention `@here`/`@channel`, Mention `@everyone`, Mention Roles, Manage Messages, Manage Channels, Manage Roles, Manage Members, Kick, Ban, Timeout, Create Invites, Create Polls, Manage Webhooks, View Audit Log, Manage Workspace, **Administrator** (bypasses everything).

**Rules**
- Every workspace gets a base `@everyone` role that every member has.
- **Owner** is a special immutable role (one per workspace, transferable). Billing is gone, so Owner = delete workspace, transfer ownership, export all.
- **Role hierarchy:** roles have a `position`. Users can only create/edit/assign roles **below their own highest role**, and only grant permissions they hold themselves.
- **Moderators** (a template role, e.g. with Manage Roles/Members, Timeout, Kick, Manage Messages) can create custom roles, assign roles to members, and set channel permission overwrites — within their hierarchy.
- **Guests:** restricted flag; access only to explicitly assigned channels (multi-channel guest) or exactly one (single-channel guest). Cannot hold dangerous permissions.
- **Overwrites:** per category or channel, per role or per member, each permission = allow / deny / inherit.
- **Resolution order:** Administrator/owner → short-circuit allow; else base `@everyone` perms → OR of the member's roles → category overwrites (`@everyone`, then roles, then member) → channel overwrites (`@everyone`, then roles, then member). Explicit member overwrite wins last.
- Private channels: `View Channel` denied for `@everyone` by default overwrite, allowed for chosen roles/members.
- **RLS stays the tenant boundary**; these rules live in `canAccessChannel` / `requirePermission`.
- **Cache:** computed permissions cached in Valkey keyed by `(workspace_id, user_id, channel_id)` with a per-workspace `permissions_version`. Bump the version on any role/overwrite/membership change.
- **Eviction (must be P0):** on member removal, ban, role change or overwrite change, publish a revoke event on a Valkey control channel. WS gateway unsubscribes affected sockets from channels they lost, closes sockets for removed members, and search-ACL caches are invalidated.
- Every role/permission/overwrite change is an **audit-logged** event.

**Role requests (P1):** a new member picks the team/role they joined for → `role_requests` row (pending) → moderator queue → approve (assigns role) or deny. Moderators may also assign roles directly.

---

## 📣 Broadcast Mentions Spec (`@here` / `@channel` / `@everyone`, P0 / Phase 3)

| Mention | Who is notified |
|---|---|
| `@here` | Channel members currently online and not in DND |
| `@channel` | All members of that channel |
| `@everyone` | All workspace members except guests |
| `@role-name` | Members of that role (needs "Mention Roles" permission unless the role is flagged mentionable) |

- Requires permissions: `MENTION_HERE_CHANNEL`, `MENTION_EVERYONE`, `MENTION_ROLES`.
- **Confirmation dialog** before sending when recipients exceed a threshold (default 50, configurable per workspace).
- **Rate limit:** about 3 broadcast mentions per 10 minutes per user.
- Users can suppress `@channel`/`@here` per channel; **DND is always respected**.
- Stored as a **flag on the message** (`mention_flags`), **not** N rows per recipient. Notification fan-out happens in a BullMQ worker.
- Announcement channels may restrict who can use broadcast mentions via overwrites.

---

## 🧱 Module Scope (Detailed)

### Module 1: Identity, Workspaces & Security Foundation
- **Tier D (DC-1 Auth Lite & DC-2 Workspace Lite):** email/password (Argon2id), JWT 15m + rotating `HttpOnly` refresh cookie, `sessions` table, basic Valkey rate limit on auth endpoints, email auto-verified in dev only, WS single-use 30s ticket (`GETDEL`), profile (display name, initials avatar), workspace creation, simple invite link, member list, hardcoded roles (Owner/Admin/Member via single seam), audit log entries for auth and integration events, Zod validation.
- **P0 (Phase 1 & 2 Remaining):** email verification flow, password reset, **TOTP 2FA + hashed recovery codes + passkeys**, Turnstile/HIBP/disposable-email blocking, Discord-grade custom roles & granular permission bitfield (replaces temporary roles), full multi-layer rate limiting, active session list + revoke device, immutable audit logger hardening, account deletion + data export (Phase 9).
- **P1:** email-domain auto-join, invite allowlist, guest expiry dates, personal access log.
- **P3 / On Hold:** OAuth social login (Google/GitHub sign-in, not yet decided), SSO/SCIM.

### Module 2: Channels & Direct Messaging
- **Tier D (DC-2 Channels Lite):** basic `channels` (`public`, `private`, 1-on-1 `dm` via deterministic `dm_hash`), create/archive, topic, join/leave, member removal + live socket eviction, basic system messages ("X joined").
- **P0 (Phase 2 Remaining):** Discord-style custom roles + granular permission bitfield + channel/category overwrites, group DMs (`mpim`), pins (`pins` table), full invites table features, eviction on permission change.
- **P1:** categories, default/auto-join channels, announcement channels, slow mode, channel brief.

### Module 3: Real-Time Messaging & Reactions
- **Tier D (DC-3 Real-Time Messaging Lite):** persist-first HTTP create, UUIDv7, `client_msg_id` idempotency, WS fan-out by channel membership, optimistic UI (sending/sent/failed + retry), edit (with `(edited)` label), soft delete, Unicode reactions, direct `@user` mentions (`mentions` table), client jittered exponential backoff + 15s ping/pong, reconnect catch-up via `after=last_id` + refetch, chat write rate limit.
- **P0 (Phase 3 Remaining):** per-channel monotonic event sequence numbers (`seq` + `channel_events` catch-up log), undo send (5s), edit history (`message_versions` table), broadcast mentions (`@here` / `@channel` / `@everyone`) + role mentions, full system messages.
- **P1:** forwarding + shared-message cards, ephemeral/one-time messages, scheduled send, saved items, reminders, polls.
- **Deferred:** threads, custom emoji, GIF picker.

### Module 4: Rich Composer & Virtualized Feed
- **Tier D (DC-4 Chat UX Essentials):** sidebar (channels + DMs), unread bold + mention pill (`last_read_message_id` + counters, no `COUNT(*)`), mark read on view, safe markdown-lite rendering from validated AST, emoji picker, plain textarea composer, date dividers + same-author grouping, load older on scroll up (no virtualization), light/dark mode, focus rings, a11y basics.
- **P0 (Phase 4 Remaining):** TipTap rich composer (`body_blocks JSONB` + `plain_text`), `@`/`#`/`/` autocomplete, code blocks, virtualized feed with scroll anchoring (`@tanstack/react-virtual`), instant channel switching via local delta-sync cache, shortcuts/quick switcher (`Cmd+K`), full a11y pass.

### Module 5: Presence, Typing & Notifications
- **Tier D (DC-4):** Valkey ZSET multi-device presence dots, throttled typing indicator (1 emit / 3s).
- **P0 (Phase 5 Remaining):** DND + per-channel notification preferences, 45s smart push suppression, notification fan-out upgrades.
- **P1:** keyword highlight alerts, notification schedules (work hours), out-of-office auto-reply.
- **P3:** Web Push (VAPID), FCM, APNs.
- *No notification emails.* Only transactional auth emails (verification, reset, security alerts like "new login").

### Module 6: Secure File Pipeline & Link Unfurling
- **Tier D (DC-5):** Host-allowlisted GitHub cards (`api.github.com` only); no file pipeline or generic unfurler in demo.
- **P0 (Phase 6 Remaining):** Generic SSRF-hardened unfurler + direct-to-R2 presigned PUT (`quarantine/`), quotas, async pipeline (magic-byte → AV → EXIF strip + WebP thumb → `ready/`), signed downloads.

### Module 7: Search
- **Tier D (Stretch):** Basic Postgres FTS search (membership-filtered, stretch).
- **P0 (Phase 7 Remaining):** `Cmd+K` global search, operators (`in:`, `from:`, `has:`, `before:`/`after:`), Postgres FTS + `pg_trgm`, permission-aware pre-filter ACL.
- **P3:** Meilisearch/Typesense, file-content search, semantic/AI search.
- **Ephemeral / one-time messages are excluded from search indexes.**

### Module 8: Integrations (P0, Phase 8)
- **Tier D (DC-5 & DC-6):** GitHub account linkage (OAuth/App, encrypted tokens, issue/PR unfurl cards via host allowlist) + Google Calendar sync (read-only calendar scope in test-user mode, encrypted tokens, BullMQ repeatable job for "In a meeting" status).
- **P0 (Phase 8 Remaining):** Google Drive (link cards + Google Picker), GitHub repo activity webhook feed (if not built in DC-5 stretch), Calendar upgrades (public verification, OOO hook). See "Integration Notes".

### Module 9: Community Governance (P1)
Moderation kit, polls, onboarding flows, events, role requests, categories.

### Module 10: Automation (P2)
Visual workflow builder; bots/webhooks/Block Kit/MCP (confirm).

---

## 🔌 Integration Notes (P0, Phase 8 — Late P0)

Placed after search and before the final hardening sign-off because OAuth is a new security surface.

- **GitHub linkage:** unfurl GitHub issue/PR/commit links into cards via the SSRF-safe unfurler; optional repo activity feed into a channel (GitHub App / webhook). Tokens encrypted with AES-256-GCM.
- **Google Calendar sync:** read availability/events to set status ("In a meeting"), feeds out-of-office later. **Verify before building:** Calendar scopes are "sensitive" — a *public* app needs Google's verification review; a small test-user set does not.
- **Google Drive:** preferred approach = **link cards + Google Picker with limited file scope**. Full Drive access is a "restricted" scope with a costly security assessment — avoid unless necessary.
- All OAuth connections stored in `oauth_connections`, tokens encrypted at app layer, revocable by the user, every connect/disconnect audit-logged.
- Not included: Jira, Linear, GitLab, Figma (not selected).

---

## ⚠️ Core Engineering Challenges & Mitigation Playbook

| Failure Mode / Trap | Why Naive Implementations Break | Mandatory Solution in Empulz Chat |
|---|---|---|
| **Thundering Herd (Reconnection Storm)** | Server restart drops 50K sockets → all reconnect at once → DB DDoS. | Lazy bootstrapping; Valkey cache for sidebar metadata; client **jittered exponential backoff** (1s → 30s + 0–50% jitter). |
| **Half-Open Zombie Sockets** | Mobile network switch drops TCP silently. | App-level `ping`/`pong` every 15s; 2 missed pongs → force reconnect. |
| **Duplicate Messages / Clock Skew** | Client clocks drift; retries double-post. | Server **UUIDv7** + client `client_msg_id` with `UNIQUE (channel_id, client_msg_id)`. |
| **Offline Sync Gaps (new messages)** | Missed live events during disconnect. | Client stores `last_seen_id` per channel; reconnect → `GET /channels/:id/messages?after=`. |
| **Offline Sync Gaps (edits/deletes/reactions/membership)** | **Valkey Pub/Sub is at-most-once**; non-message events vanish and `after=last_seen_id` cannot recover them. | **Per-channel monotonic `seq`** + `channel_events` log (retained ~30 days). Client stores `last_seq`; reconnect → `GET /channels/:id/events?after_seq=`. If gap exceeds retention → full channel refetch. `seq` assigned inside the write transaction (`UPDATE channels SET last_seq = last_seq + 1 RETURNING last_seq`); watch for hot-row contention in huge channels. |
| **Stale Permissions After Removal/Role Change** | Cached ACLs and live sockets keep access. | `permissions_version` bump + Valkey revoke control channel + gateway force-unsubscribe + search-ACL cache invalidation. |
| **O(N²) Presence Explosion** | Broadcasting every online/offline event or SQL heartbeats. | Ephemeral Valkey ZSET per user + viewport-based subscriptions. Zero SQL writes. |
| **Slow Pagination & Jumping Items** | `OFFSET` degrades and shifts. | Keyset pagination on `(channel_id, id DESC)`. |
| **Upward Scroll Jump & DOM Freeze** | Prepending messages shifts scroll; thousands of DOM nodes. | `@tanstack/react-virtual` keyed by stable ID + `useLayoutEffect` anchoring. |
| **Notification Fatigue** | Mobile push while user is active on desktop. | Delay & Verify: 45s BullMQ delay, drop if already read. |
| **Broadcast Mention Storms** | `@everyone` in a 10K-member workspace fans out N rows/pushes inline. | Flag-on-message + worker fan-out + confirm dialog + per-user broadcast rate limit. |
| **API Media Exhaustion & Egress Bills** | Proxying uploads through Node. | Direct-to-R2 presigned PUT + async worker. |
| **Private Channel Leakage in Search** | Post-filtering leaks counts/breaks pagination. | Hard pre-filter ACL with cached authorized `channel_ids` (computed from the permission engine). |
| **One-time/Ephemeral Message Leakage** | Secrets copied into search, caches, notifications, forwards. | Excluded from search, forwarding, offline cache, unfurl and notification previews; deleted by worker at expiry/first view. UI must **not** promise screenshot protection. |
| **Signup Abuse & Credential Stuffing** | Bots mass-register, reuse leaked passwords. | Turnstile + disposable-email blocklist + HIBP k-anonymity + auth rate limits. |

---

## 🛡️ Security & Hacker Defense Architecture

### 1. Mandatory API Route Security Pipeline
```
Request -> TLS 1.3 -> Helmet/Security Headers -> Origin/CSRF Check
       -> Multi-Layer Rate Limiter (Valkey Sliding Window)
       -> JWT Auth Middleware (+ 2FA-verified session claim where required)
       -> Tenant Context (`SET LOCAL app.current_workspace_id`)
       -> Permission Check (`canAccessChannel` / `requirePermission(bit)` with hierarchy checks)
       -> Zod 4 Strict Schema Validation (strip unknown keys)
       -> Business Logic (Parameterized ORM / SQL only)
       -> Immutable Audit Log (sensitive/admin/security actions)
       -> Domain Event (with channel seq) -> Response
```

### 2. Authorization
The v1 fixed 5-role matrix is **replaced** by the roles/permissions engine above. Default template roles shipped per workspace: `Owner` (immutable), `Admin` (Administrator bit), `Moderator`, `Member` (`@everyone` base), `Guest`. Admins can edit/create more. PostgreSQL RLS remains the tenant-isolation safety net via `current_setting('app.current_workspace_id', true)`.

### 3. Authentication Hardening (new in v2)
- **Argon2id** password hashing; HIBP k-anonymity check on signup and password change.
- **Email verification** required before joining/creating workspaces (single-use hashed token, short TTL).
- **Password reset**: single-use hashed token, 30-minute TTL, revokes all sessions on use, never reveals whether an email exists.
- **TOTP 2FA** (RFC 6238; encrypted secret at rest; replay-window protection) + **10 single-use hashed recovery codes**.
- **Passkeys (WebAuthn)** via SimpleWebAuthn; usable as passwordless login or second factor.
- 2FA required for admin actions where enabled; workspace owners can *require* 2FA for members (P1 candidate).
- Turnstile on signup/login-after-failures; disposable-email domain blocklist.
- "New login" security email alerts (transactional).

### 4. WebSocket Authentication (Zero Token Leakage)
- **BANNED:** JWTs in WS query strings.
- **REQUIRED:** `POST /api/v1/auth/ws-ticket` → 256-bit opaque ticket in Valkey (`{userId, workspaceId, sessionId}`), **30s TTL**, consumed via atomic `GETDEL` at handshake. Replay impossible.

### 5. Multi-Layer Rate Limiting (Valkey Sliding Window)
All limited responses → `429` + `Retry-After` + `X-RateLimit-*`.

| Layer | Scope / Key | Baseline Limit | Mitigates |
|---|---|---|---|
| 1: Auth & Invites | Per IP + per email | 5/min login/reset, 10/hour signup | Brute force, stuffing, invite scraping |
| 1b: 2FA / Recovery | Per user + IP | 5 attempts / 5 min, lockout escalation | TOTP/recovery-code brute force |
| 2: Chat Write Burst | Per user + workspace | 10 msgs / 5s, 60 / min | Flooding, rogue clients |
| 2b: Broadcast Mentions | Per user + workspace | ~3 / 10 min | `@everyone` abuse |
| 3: Uploads & Search | Per user + workspace | 20 uploads/min; 30 searches/min | Storage/DB DoS |
| 4: Integrations / Bots | Per workspace + app | Tiered | Misbehaving apps |
| 5: WS Churn | Per IP | 10 handshakes / 10s | Connection floods |

### 6. Encryption Model
- In transit: TLS 1.3, HSTS, Secure cookies.
- At rest: AES-256 volumes/backups/object storage; secrets (OAuth tokens, TOTP secrets, webhook secrets) encrypted at app layer with **AES-256-GCM** using KMS-backed master key.
- **No true E2EE** (breaks search, unfurls, moderation, export). Envelope Encryption/EKM is a P3 scale item.
- One-time-view message bodies: stored encrypted, row hard-purged on first view.

### 7. Immutable Audit Logs
Append-only `audit_logs`; app DB role has `INSERT`+`SELECT` only (`UPDATE`/`DELETE` revoked), optional SHA-256 hash chaining per workspace. Redact secrets in `metadata`.
**Mandatory events:** login success/failure, 2FA enable/disable/failure, passkey add/remove, password/email change, role/permission/overwrite changes, member removal/ban/timeout/kick, channel visibility/deletion changes, file downloads/exports, OAuth connect/disconnect, integration installs, admin setting changes, account deletion, data export requests.
Never claim SOC 2 / ISO certification until actually audited.

### 8. File Upload & Link Unfurling Hardening
- Quarantine pipeline: 60s presigned PUT to `quarantine/`, magic-byte inspection, AV scan, EXIF strip, WebP re-encode, promote to `ready/`. Signed short-lived download URLs; `Content-Disposition: attachment` for non-image/non-PDF (blocks stored XSS via SVG/HTML).
- SSRF defense: resolve DNS before connecting; block private/reserved CIDRs (`10/8`, `172.16/12`, `192.168/16`, `127/8`, `169.254/16`, `::1`, `fc00::/7`, `fe80::/10`); no auto-redirects, validate every hop (max 3); 3s timeout, 2MB cap, http/https only; egress-isolated worker.

### 9. Rich Content Hardening
Render only from validated JSON ASTs. Allow only `http://`, `https://`, `mailto:` URLs. **Never** `dangerouslySetInnerHTML`.

### 10. Moderation Safety (P1)
Timeout/ban/kick respect role hierarchy (cannot act on equal/higher roles). Every action audit-logged with reason. Reports visible only to moderators with the right permission. Word filters run server-side at send.

---

## 🛠️ Tech Stack (Locked — 2026)

| Layer | Technology | Notes |
|---|---|---|
| **Runtime** | **Node.js 24 LTS** (`.nvmrc` + `engines`) | Locked in v2 |
| **Monorepo** | **pnpm workspaces** | `apps/web`, `apps/api`, `apps/worker`, `packages/shared` |
| **Web** | **React 19 + TypeScript + Vite** | SPA behind auth |
| **UI** | **Tailwind CSS v4** + **Radix UI / shadcn/ui** + `lucide-react` | CSS-first `@theme` tokens; light + dark themes |
| **State/Feed/Editor** | **Zustand** + **TanStack Query** + **@tanstack/react-virtual** + **TipTap** | |
| **API** | **Fastify 5** + TypeScript | Locked in v2 |
| **Real-time** | **Fastify + `ws` + Valkey Pub/Sub** → **Centrifugo** at scale (P3) | Clean pub/sub abstraction |
| **Database / ORM** | **PostgreSQL 18** + **Drizzle ORM** + **PgBouncer** | Locked in v2. Native `uuidv7()`, RLS, JSONB, GIN FTS + `pg_trgm` |
| **Validation** | **Zod 4** (`packages/shared`) | |
| **Cache/Queue** | **Valkey** + **BullMQ** | Presence, rate limits, unread, permission cache, delayed jobs |
| **Object Storage** | **Cloudflare R2** (dev: **MinIO**) | |
| **Search** | Postgres FTS + `pg_trgm` → Meilisearch/Typesense (P3) | |
| **Auth libs** | `argon2`, `otplib` (TOTP), `@simplewebauthn/server` + `/browser` | |
| **Anti-abuse** | Cloudflare Turnstile, HIBP range API, disposable-email list | |
| **Email (transactional only)** | SMTP/Resend/Postmark (provider TBD); **Mailpit** in dev | Verification, reset, security alerts |
| **Observability** | `pino` structured logs, OpenTelemetry, Sentry or GlitchTip, health checks | Basics in Phase 0 |
| **Backups** | WAL-G or pgBackRest PITR + scheduled restore drill | Verified in Phase 9 |
| **Desktop/Mobile (P3)** | Tauri v2 + Flutter | |
| **Local Infra** | Docker Compose | Postgres 18, Valkey, MinIO, Mailpit, ClamAV (optional profile) |

### 🚫 Do NOT Use (Banned Patterns)
- **NO** raw SQL string interpolation — parameterized/ORM only.
- **NO** `OFFSET` pagination on `messages` / `audit_logs` / `channel_events`.
- **NO** `UUIDv4` or `SERIAL` PKs for `messages`.
- **NO** JWTs in WebSocket URLs.
- **NO** `dangerouslySetInnerHTML` / raw HTML rendering.
- **NO** proxying file uploads through the API server.
- **NO** public storage buckets.
- **NO** typing/presence heartbeats in PostgreSQL.
- **NO** `tailwind.config.js`, Node 18/20.
- **NO** LiveKit, coturn, WebRTC of any kind (calls rejected).
- **NO** building Deferred / On Hold / Rejected items.
- **NO** storing TOTP secrets, recovery codes or OAuth tokens in plaintext.
- **NO** per-recipient row fan-out for broadcast mentions.

---

## 🏗️ System Architecture

```
Web SPA (React 19 + Vite)  [later: Tauri desktop / Flutter mobile]
   │ 1. Writes: HTTPS REST (/api/v1/*) + direct PUT to R2 (presigned)
   │ 4. Push: WSS (30s single-use ticket)
   ▼
API Server (Fastify 5 + TS)                Real-Time Gateway (ws → Centrifugo later)
   │ Pipeline: Origin → Valkey rate limit → Auth(+2FA) → RLS → Permissions → Zod
   │ Persist-first to PostgreSQL (UUIDv7, client_msg_id, channel seq)
   │ Append audit log (sensitive actions)
   └─ Publish domain event ───► Valkey Pub/Sub ───► Gateway fan-out
        │                           ▲  └─ control channel: permission revocations
        ▼                           │
PostgreSQL 18 (RLS, FTS, pg_trgm)   Async Workers (BullMQ + Valkey)
                                      ├─ Media pipeline (magic-byte, AV, EXIF, WebP)
                                      ├─ SSRF-hardened unfurler (GitHub/Drive cards too)
                                      ├─ Smart push suppressor (45s grace)
                                      ├─ Broadcast-mention notification fan-out
                                      ├─ Ephemeral/expiry + scheduled-send + reminder jobs
                                      ├─ Account deletion / data export jobs
                                      ├─ Analytics rollups (P1 end)
                                      └─ Workflow engine, webhooks (P2)
```

---

## 🗄️ Database Schema

### P0 Core Tables (v1 originals, updated)

1. **`workspaces`**: `id`, `slug UNIQUE`, `name`, `storage_used_bytes`, `permissions_version`, `require_2fa bool`, `created_at` *(billing/`plan_tier` removed)*
2. **`users`**: `id`, `email UNIQUE`, `email_verified_at`, `password_hash`, `display_name`, `avatar_url`, `totp_enabled`, `deleted_at`, `created_at`
3. **`sessions`**: `id`, `user_id`, `refresh_token_hash`, `ip_address`, `user_agent`, `mfa_verified_at`, `revoked_at`, `expires_at`, `last_seen_at`
4. **`workspace_members`**: `(workspace_id, user_id) PK`, `is_guest`, `guest_expires_at`, `status_text`, `status_emoji`, `dnd_until`, `joined_at`, `timed_out_until` *(role moved to `member_roles`)*
5. **`channels`**: `id`, `workspace_id`, `type (public|private|dm|mpim)`, `name`, `topic`, `dm_hash`, `is_archived`, `latest_message_id`, `last_seq bigint`, `category_id` (nullable, P1), `is_announcement` (P1), `slow_mode_seconds` (P1), `created_by`, `created_at` — `UNIQUE (workspace_id, dm_hash)`
6. **`channel_members`**: `(channel_id, user_id) PK`, `workspace_id`, `last_read_message_id`, `notification_pref (all|mentions|none)`, `suppress_broadcast_mentions bool`, `joined_at`
7. **`messages`**: `id`, `workspace_id`, `channel_id`, `sender_id`, `client_msg_id`, `type (user|system)`, `system_event`, `body_blocks JSONB`, `plain_text`, `search_tsv`, `mention_flags` (here/channel/everyone), `edited_at`, `deleted_at`, `created_at`; **dormant (Threads deferred):** `parent_message_id`, `reply_count`, `latest_reply_at`; **P1 additions:** `forwarded_from_message_id`, `expires_at`, `is_one_time`, `poll_id` — `UNIQUE (channel_id, client_msg_id)`
8. **`message_reactions`**: `(message_id, user_id, emoji_code) PK`, `workspace_id`, `created_at` — `emoji_code` = standard Unicode only
9. **`files`**: `id`, `workspace_id`, `channel_id`, `message_id`, `uploader_id`, `storage_key`, `thumb_key`, `filename`, `mime_type`, `size_bytes`, `status (pending|scanning|ready|quarantined)`, `created_at`
10. **`link_unfurls`**: `id`, `workspace_id`, `message_id`, `url`, `title`, `description`, `image_url`, `provider (generic|github|gdrive)`, `fetched_at`
11. **`notifications`**: `id`, `workspace_id`, `user_id`, `channel_id`, `message_id`, `type (mention|broadcast|dm|system)`, `read_at`, `created_at`
12. **`audit_logs`** *(append-only)*: `id`, `workspace_id`, `actor_id`, `actor_type`, `action`, `target_type`, `target_id`, `metadata JSONB`, `ip_address`, `user_agent`, `created_at`

### P0 New Tables (added in v2)

13. **`roles`**: `id`, `workspace_id`, `name`, `color`, `position`, `permissions bigint`, `is_default (@everyone)`, `is_mentionable`, `is_system`, `created_at`
14. **`member_roles`**: `(workspace_id, user_id, role_id) PK`, `assigned_by`, `assigned_at`
15. **`channel_permission_overwrites`**: `id`, `workspace_id`, `target_type (channel|category)`, `target_id`, `subject_type (role|member)`, `subject_id`, `allow bigint`, `deny bigint`
16. **`pins`**: `(channel_id, message_id) PK`, `workspace_id`, `pinned_by`, `pinned_at`
17. **`invites`**: `id`, `workspace_id`, `code_hash`, `created_by`, `channel_ids[]`, `role_id`, `max_uses`, `use_count`, `expires_at`, `revoked_at`, `created_at`
18. **`message_edits`**: `id`, `message_id`, `workspace_id`, `editor_id`, `previous_body_blocks JSONB`, `previous_plain_text`, `edited_at`
19. **`channel_events`**: `(channel_id, seq) PK`, `workspace_id`, `type (message_created|edited|deleted|reaction_added|reaction_removed|pin|member_change|…)`, `message_id`, `payload JSONB`, `created_at` — pruned after retention window
20. **`user_settings`**: `user_id PK`, `theme`, `notification_defaults JSONB`, `keyboard_shortcuts JSONB`, `created_at`
21. **`mentions`**: `message_id`, `workspace_id`, `mentioned_user_id` / `mentioned_role_id`, `channel_id` *(only for direct user/role mentions; broadcasts use `mention_flags`)*
22. **`email_verification_tokens`**, **`password_reset_tokens`**: `id`, `user_id`, `token_hash`, `expires_at`, `used_at`
23. **`mfa_totp`**: `user_id PK`, `secret_encrypted`, `confirmed_at`, `last_used_step`
24. **`mfa_recovery_codes`**: `id`, `user_id`, `code_hash`, `used_at`
25. **`passkey_credentials`**: `id`, `user_id`, `credential_id`, `public_key`, `counter`, `transports`, `name`, `created_at`
26. **`oauth_connections`**: `id`, `workspace_id`, `user_id`, `provider (github|google)`, `scopes`, `access_token_encrypted`, `refresh_token_encrypted`, `expires_at`, `revoked_at`
27. **`data_export_jobs`** / **`account_deletion_requests`**: `id`, `user_id`, `status`, `requested_at`, `completed_at`, `result_key`

**Open decision:** on account deletion, **anonymize** the user's messages ("Deleted User") or **remove** them. Recommended: anonymize in channels, hard-delete DMs only if all participants agree/leave. *Needs developer confirmation at Phase 9.*

### P1+ Tables (design later, listed for awareness)
`channel_categories`, `role_requests`, `reports`, `moderation_actions`, `automod_rules`, `polls`, `poll_options`, `poll_votes`, `saved_items`, `reminders`, `scheduled_messages`, `keyword_alerts`, `notification_schedules`, `out_of_office`, `onboarding_flows`, `workspace_events`, `email_domain_rules`, `invite_allowlist`, `channel_briefs`, `analytics_daily_rollups`, `workflows`, `workflow_runs`.

### Mandatory Indexes
```sql
-- Channel feed keyset pagination (thread columns dormant, so filter only on deleted_at)
CREATE INDEX idx_messages_channel_feed
  ON messages (channel_id, id DESC)
  WHERE deleted_at IS NULL;

-- Event catch-up
-- (channel_id, seq) is the PK of channel_events

-- FTS & fuzzy search (exclude one-time/ephemeral via application + partial indexing)
CREATE INDEX idx_messages_fts ON messages USING GIN (search_tsv);
CREATE INDEX idx_messages_trgm ON messages USING GIN (plain_text gin_trgm_ops);

-- Audit
CREATE INDEX idx_audit_workspace_time ON audit_logs (workspace_id, id DESC);
-- Personal access log ("who downloaded my files?", my sessions)
CREATE INDEX idx_audit_target ON audit_logs (target_type, target_id, id DESC);
CREATE INDEX idx_audit_actor ON audit_logs (actor_id, id DESC);

-- Permissions
CREATE INDEX idx_member_roles_user ON member_roles (workspace_id, user_id);
CREATE INDEX idx_overwrites_target ON channel_permission_overwrites (target_type, target_id);
```
If Threads are ever permitted, add the thread-replies index then.

### Sharding Ladder
- 0 → 100K users: single primary + read replica + PgBouncer + strict RLS.
- 100K → 2M: native partitioning on `messages` (`workspace_id` or `created_at`).
- Enterprise scale: Citus keyed by `workspace_id`.

---

## 📁 Project Structure (Planned)

```
empulz-chat/
├── apps/
│   ├── web/                          # React 19 + Vite + Tailwind v4 SPA
│   │   └── src/
│   │       ├── features/             # auth, workspaces, channels, messages, roles-admin, search, files, integrations, admin
│   │       ├── components/ui/        # Radix / shadcn primitives
│   │       ├── lib/                  # api client, ws manager (jittered backoff), query client, shortcuts, theme
│   │       └── stores/               # Zustand (presence, typing, drawer, optimistic queue, unread nav)
│   ├── api/                          # Fastify 5 HTTP + WS Gateway
│   │   ├── drizzle/                  # Schema, raw SQL migrations (RLS, GIN, triggers, role grants)
│   │   └── src/
│   │       ├── modules/              # auth, mfa, passkeys, workspaces, channels, roles, messages, files, search, notifications, integrations, account, audit
│   │       ├── realtime/             # ws-gateway, ticket-auth, pubsub, presence-zset, revoke-listener, event-seq
│   │       ├── security/             # rate-limit, rls-context, permissions (bitfield engine + cache), audit-logger, crypto, turnstile, hibp
│   │       └── index.ts
│   └── worker/                       # BullMQ workers (isolated process)
│       └── src/
│           ├── media/                # magic-byte, AV, EXIF strip, WebP
│           ├── unfurl/               # SSRF-hardened fetcher (generic, GitHub, Drive)
│           ├── notifications/        # smart push suppression, broadcast fan-out
│           ├── lifecycle/            # account deletion, data export, expiry jobs
│           └── email/                # transactional email sender
├── packages/
│   └── shared/                       # Zod 4 schemas, UUIDv7 helpers, permission bit constants, WS event types, brand config
├── scripts/                          # Security sweeps, load tests, Playwright E2E
├── docker-compose.yml                # Postgres 18, Valkey, MinIO, Mailpit (+ optional ClamAV)
├── pnpm-workspace.yaml
├── .nvmrc
├── STATUS.md
└── README.md
```
*(Added later only when their phase starts: `apps/web/src/features/moderation`, `polls`, `workflows`, etc.)*

---

## 🚀 Setup & Environment Variables (Planned)

```bash
nvm use                               # Node 24 LTS
pnpm install
docker compose up -d                  # Postgres 18, Valkey, Mailpit
pnpm db:migrate                       # Schema + RLS + indexes + audit role grants
pnpm db:seed                          # Idempotent local seed (remote-guarded)
pnpm test:integration                 # RLS proofs & isolation test suite (9 tests)
pnpm dev                              # Web + API + Worker
```

**Core Env Vars (API & Worker):**
`DATABASE_URL`, `VALKEY_URL`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `APP_ENCRYPTION_KEY`, `WEB_ORIGIN`, `R2_ENDPOINT`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_QUARANTINE_BUCKET`, `R2_READY_BUCKET`, `SMTP_URL` (or provider API key), `EMAIL_FROM`, `TURNSTILE_SECRET_KEY`, `WEBAUTHN_RP_ID`, `WEBAUTHN_RP_NAME`, `SENTRY_DSN` (optional), `NODE_ENV`, `PORT`
**Phase 8 only:** `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_WEBHOOK_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`

**Core Env Vars (Web):** `VITE_API_URL`, `VITE_WS_URL`, `VITE_TURNSTILE_SITE_KEY`

---

## 🚧 Current Status & Build Progress

**Overall: 🟢 DEMO CUT COMPLETE — Ready for Stakeholder Demo (next: Phase 0.6 Worker Observability & Phase 1+)**
**Current Step:** DC-7 (Demo readiness, seed data & walkthrough docs) complete. Next: Phase 0.6 Worker Observability & Phase 1 Auth Hardening

| Step / Phase | Tier | Scope | Status |
|---|---|---|---|
| **Demo Cut (Prototype)** | Tier D | Fast-track prototype: core chat essentials (lite) + GitHub and Google Calendar integrations | ✅ |
| **Phase 0: Foundation & Infra (Remainder)** | P0 | Worker observability skeleton (0.6: Sentry/GlitchTip, OpenTelemetry) + Phase 0 sign-off (0.7). *(0.1–0.5 in DC-0)* | ⬜ |
| **Phase 1: Auth & Security Hardening** | P0 | Email verification flow (1.1 ✅), password reset (1.2 ✅), **TOTP 2FA + recovery codes, passkeys (WebAuthn)**, Turnstile + HIBP + disposable-email block, full multi-layer rate limiter, immutable audit logger hardening, session management UI | 🟡 |
| **Phase 2: Roles, Permissions & Full Workspace Shell** | P0 | **Discord-style custom roles + granular permission bitfield + channel/category overwrites**, full 4-zone shell incl. Zone 4 drawer, pins (`pins` table), group DMs (`mpim`), full invites table, member eviction on permission change | ⬜ |
| **Phase 3: Real-Time Messaging Upgrades** | P0 | **Per-channel monotonic event sequence numbers (`seq` + `channel_events` catch-up)**, **undo send (5s)**, **edit history (`message_versions` table)**, full system messages, **`@here` / `@channel` / `@everyone` + role mentions** | ⬜ |
| **Phase 4: Frontend Polish & Rich UX** | P0 | `@tanstack/react-virtual` feed + upward scroll anchoring, TipTap rich composer (`@mentions`, `#channels`, `/slash`, code blocks), local cache delta-sync, **mark as unread / jump to first unread / jump to date / Unreads view**, **keyboard shortcuts + quick switcher (`Cmd+K` jumps to channels & people)**, full a11y pass | ⬜ |
| **Phase 5: Presence & Notification Engine** | P0 | Granular notification preferences, DND schedules (work hours), BullMQ 45s smart push suppression, notification fan-out upgrades | ⬜ |
| **Phase 6: Secure File Pipeline & Generic Link Unfurling** | P0 | Generic SSRF-hardened unfurler (beyond GitHub allowlist) + direct-to-R2 presigned uploads, quarantine → magic-byte/AV → EXIF strip → thumbnail → promote, signed downloads | ⬜ |
| **Phase 7: Multi-Tenant Search** | P0 | `Cmd+K` search with operators (`in:`, `from:`, `has:`, `before:`/`after:`), Postgres FTS + `pg_trgm`, strict pre-filter channel ACL *(upgrades stretch FTS if built in Demo Cut)* | ⬜ |
| **Phase 8: Integrations Expansion** | P0 | **Google Drive** (link cards + Google Picker, limited-scope), GitHub repo activity feed (if not built in DC-5 stretch), Calendar upgrades (public verification decision, OOO hook) | ⬜ |
| **Phase 9: Hardening, Lifecycle & Verification (Complete)** | P0 | GDPR data export (`data_export_jobs` + BullMQ worker + 24h expiry), password-verified account deletion & anonymization (membership removal, session revocation, message preservation), Profile Data Export & Danger Zone UI, `./scripts/prod-check.sh` + `pnpm ci:local` + `pnpm test:smoke` (**Tier D + Tier P0 100% Complete ✅**) | ✅ |
| **Phase 10: Channel Org & Teams (Complete)** | P1 | Channel categories (`0022`), announcement channels & slow mode, custom roles + `member_roles` + `role_requests` moderation queue (`0023`) + `@role` mentions, Web category accordions, slow-mode countdown & Role Requests UI | ✅ |
| **Phase 11: Saved Items, Reminders & Webhooks (Complete)** | P1 | Saved messages (`0024`), BullMQ delayed message reminders + WS `notification.reminder_due`, incoming webhooks engine (`0025`) with SHA-256 token hashing + Valkey rate limiting, Saved Items drawer, hover Bookmark/Remind-me controls & Webhooks Settings tab | ✅ |
| **Phase 12: Moderation Kit** | P1 | Reports, mute/timeout/ban/kick, word filters, spam rules | ⬜ |
| **Phase 12: Polls, Saved, Reminders, Scheduled Send** | P1 | Native polls, saved items, reminders, scheduled send | ⬜ |
| **Phase 13: Notification Extras & Out-of-Office** | P1 | Keyword alerts, schedules, OOO auto-reply | ⬜ |
| **Phase 14: Privacy & Sharing** | P1 | Ephemeral/one-time, access log, forwarding, channel brief | ⬜ |
| **Phase 15: Onboarding & Access Rules** | P1 | Onboarding flows, events, domain auto-join, allowlist, guest expiry | ⬜ |
| **Phase 16: Simple Admin Analytics** | P1 | Nightly rollup dashboard | ⬜ |
| **Phase 17: Visual Workflow Builder** | P2 | Visual workflow builder (join → welcome DM → assign role) | ⬜ |
| **Phase 18: Bots/Webhooks/Block Kit/MCP (confirm)** | P2 | Confirm scope before building | ⬜ |
| **Phase 19: Desktop + Mobile + Push** | P3 | Tauri v2 + Flutter + Web Push / FCM / APNs | ⬜ |
| **Phase 20: Slack & Pumble Import** | P3 | Import from Slack and Pumble only | ⬜ |
| **Phase 21: Scale Path + EKM** | P3 | Meilisearch/Typesense, Centrifugo, partitioning, EKM | ⬜ |
| **Phase 22: AI Summaries + Semantic Search** | P3 | AI thread summaries + `pgvector` semantic search | ⬜ |
| **Phase 23: File Content Search** | P3 | PDF/DOCX/TXT text extraction ("do we really need this?" check) | ⬜ |
| — Deferred items | — | See Deferred section; permission required | 🅿️ |
| — On Hold items | — | See On Hold section; discuss first | ⏸️ |

### Demo Cut Sub-steps Progress
- [x] **DC-0 Foundation:**
  - [x] 0.1 Rename & Repo Skeleton (`45edb28`)
  - [x] 0.2 Infra & Environment Validation (ports 5433/6380)
  - [x] 0.3 Database Foundation + RLS (`03df04c`, follow-up `c06c2d2`)
  - [x] 0.4 API Shell (Fastify 5, pino, health endpoints, graceful shutdown)
  - [x] 0.5 Web SPA Shell (Vite, React 19, Tailwind v4, theme tokens, light/dark)
- [x] **DC-1 Auth Lite:**
  - [x] DC-1a Backend: signup/login/logout, Argon2id, JWT 15m + rotating refresh cookie, sessions, Valkey rate limits, dev auto-verify, WS ticket, /me profile, audit logs, Zod strict
  - [x] DC-1b Web: Auth screens (login, signup, auth state, route guards)
- [x] **DC-2 Workspace & Channels Lite:**
  - [x] DC-2a Backend: Workspaces CRUD, token-hash invites, redeem flow, authz role seam, member eviction Pub/Sub event, RLS proofs
  - [x] DC-2b Backend: Channels (public/private/DM), single permission seam (canAccessChannel), race-safe DMs, #general lifecycle & eviction, Pub/Sub events, RLS proofs
  - [x] DC-2c Web: Workspaces rail, onboarding, fragment invite flow (#t= in memory), channels sidebar, DMs, channel management header & members drawer, workspace settings & invites UI, shared role seam
- [x] **DC-3 Real-time Messaging Lite:**
  - [x] DC-3a Backend: migration 0006 (`messages`, `message_edits`, `message_reactions`, `message_mentions` + FORCE RLS + minimal grants + dormant thread columns), `canModifyMessage`, persist-first `clientMsgId` idempotency, keyset pagination, soft delete, emoji grapheme reactions, mentions, `onMemberJoined` system messages, Valkey after-commit event publishing, write rate limit
  - [x] DC-3b Realtime: `@fastify/websocket` `/ws` gateway, first-frame single-use `GETDEL` ticket auth, strict `v:1` Zod client protocol, dedicated Valkey subscriber (`evt:workspace:*`, `ctrl:membership`, `ctrl:session`), per-user/session/workspace registry, heartbeat, limits (`16 KB`, `30/10s`, 5 sockets/user, 5 ws/socket, `1 MB` backpressure), graceful shutdown (`1001`)
  - [x] DC-3c Web UI: Vite `/api/ws` proxy, framework-free `RealtimeClient` (ticket-first auth, jittered backoff, 15s/10s ping/pong, 4401/4403/4409/4429/4400 handling), pure `message-cache` reducer, live message list (`before=` pagination, pinning, 5m grouping, inline edit, `hasRole` delete dialog, optimistic reactions), composer (`@mention` autocomplete, optimistic `clientMsgId` retry, 429 Retry-After), reconnect/visibility catch-up (`after=` + latest reconcile)
- [x] **DC-4 Chat UX Essentials:**
  - [x] DC-4a Backend: migration `0007_unread_columns.sql` (`channels.last_message_id/at`, `channel_members.last_read_message_id`, `unread_mention_count`), forward-only unread updates on `POST /messages`, zero-backlog init on all join paths, `GET /channels` unread/mention projection (no `COUNT(*)`), `POST /channels/:id/read` + private `ctrl:user` `read.updated`, throttled WS `typing` -> `typing.started`, Valkey ZSET `presence:u:<userId>` + 5s grace timer + `presence.changed` + `GET /workspaces/:workspaceId/presence`
  - [x] DC-4b Web UI: sidebar unread bold + mention pill (`99+`), auto/coalesced mark-read + `read.updated` sync + `"New"` divider, 3s throttled typing indicator + 4.5s expiry, `GET /presence` + 60s poll + `presence.changed` dots, validated AST markdown-lite renderer (zero `dangerouslySetInnerHTML`, `http:`/`https:` URL allowlist), dependency-free Unicode emoji picker, auto-resizing composer, calendar date dividers, and Members drawer integration tests
- [x] **DC-5 GitHub Integration:** account connect via OAuth/App, encrypted tokens, issue/PR unfurl cards (api.github.com allowlist), BullMQ unfurl worker
  - [x] DC-5a Backend & Worker: migration `0008_integrations_github.sql` (`oauth_connections`, `link_unfurls` + FORCE RLS + minimal `empulz_app` grants), AES-256-GCM token crypto (`apps/api/src/crypto/token-crypto.ts`), SSRF-allowlisted `fetchGitHubJson` (`api.github.com` only, no redirects, 5s timeout, 256 KiB cap), OAuth routes (`status`, `connect`, `callback` with Valkey `GETDEL` state, `disconnect` revoke + audit log), BullMQ `"github-unfurl"` queue & `@empulz/worker` (`apps/worker`), `POST /messages` after-commit enqueue, `GET /messages` `unfurls` hydration, and WS `message.unfurl` broadcast
  - [x] DC-5b Web UI: GitHub Workspace Settings card & rich GitHub unfurl card UI
- [x] **DC-6 Google Calendar Integration:** Google OAuth (read-only calendar, test-user mode), encrypted tokens, BullMQ repeatable job for "In a meeting" status
  - [x] DC-6a Backend & Worker: migration `0009_google_calendar_status.sql` (`workspace_members` custom status & sync columns, `oauth_connections` `google_calendar` provider), host-allowlisted `fetchGoogleJson` / `checkGoogleFreeBusy` (`www.googleapis.com`, `oauth2.googleapis.com`), `PATCH /members/me/status` + `member.status_updated` WS event, Google OAuth `status`/`connect`/`callback`/`disconnect` routes, and BullMQ `"google-calendar-sync"` repeatable sync worker preserving manual statuses
  - [x] DC-6b Web UI: Member custom status selector, live status rendering, and Google Calendar Workspace Settings section
- [x] **DC-7 Demo Readiness:** seed data, docs/DEMO.md script, rehearsal run, reduced verification proofs, known limitations list

### Demo Cut Stretch Track (Option B — Active Now)
*Executes ahead of Option A (Phase 0.6 CI, Phase 0.7 OpenAPI `/docs`, Phase 1 Production Auth, Phase 2–4):*
- [x] **DC-S1:** `Cmd+K` / `Ctrl+K` Quick Switcher (Channels, DMs, Members)
- [x] **DC-S2a:** Full-Text Message Search Backend (`tsvector` GIN index, tenant & channel-member scoped API)
- [x] **DC-S2b:** Full-Text Message Search Web UI (Search modal, channel/author filters, safe React `<mark>` highlighting)
- [x] **DC-S3:** GitHub Repo Activity Feed (Repo events sync to channel + rich unfurl cards)
- [x] **DC-S4a:** File & Image Uploads Backend (Migration `0011_attachments.sql` + FORCE RLS, direct streaming local presigned storage engine in `.storage/`, Valkey single-use upload tokens, presign/complete routes, message linking + search hydration)
- [x] **DC-S4b:** File & Image Uploads Web UI (Paperclip multi-file picker, presign -> PUT -> complete upload pipeline, pending chips with progress/status/remove, `<img loading="lazy">` gallery & lightbox modal, downloadable file cards, and `#general` demo seed attachments)

### Phase 0 Remainder (Post-Demo Cut)
- [x] **0.6 CI Pipeline & Monorepo Quality Automation:** GitHub Actions CI (`.github/workflows/ci.yml` with PostgreSQL 18 & Valkey 8 services, format, lint, typecheck, unit/integration tests, `pnpm build`, `pnpm demo:verify`) and root `pnpm ci:local` script *(BullMQ workers shipped in DC-5a/DC-6a; Sentry/OTel remains deferred until runtime observability phase)*
- [x] **0.7 Phase 0 Sign-off (OpenAPI 3.1 & Swagger UI):** `@fastify/swagger` OpenAPI 3.1 spec + `@fastify/swagger-ui` interactive docs at `/docs`, `/docs/json`, `/docs/yaml` with all 8 route tags, bearerAuth scheme, and Zod-derived request/response schemas + automated verification suite (`openapi.test.ts`, `pnpm ci:local`)

### Phase 1: Production Auth & Security (Complete)
- [x] **1.1 Email Verification Flow:** Migration `0012_auth_verification_tokens.sql`, SHA-256 single-use 24h verification tokens, BullMQ `email_delivery` queue + Mailpit SMTP Nodemailer worker, enumeration-safe & rate-limited `POST /api/v1/auth/verify-email/request` + `confirm`, `emailVerified` on auth/profile payloads, `/verify-email` Web UI + unverified banner with resend action
- [x] **1.2 Forgot Password & Password Reset Flow:** Migration `0013_password_reset_tokens.sql`, SHA-256 single-use 1h reset tokens, Mailpit `reset_password` email template, enumeration-safe & rate-limited `POST /api/v1/auth/forgot-password`, `POST /api/v1/auth/reset-password` updating Argon2id hash and revoking all active sessions (`CTRL_SESSION_CHANNEL` broadcast), plus `/forgot-password` and `/reset-password` Web UI views
- [x] **1.3 Active Sessions Management & Revocation:** `GET /api/v1/auth/sessions` (`isCurrent`), `DELETE /api/v1/auth/sessions/:sessionId` (rejects current with 400 / cross-user with 404), and `DELETE /api/v1/auth/sessions/other` revoking active sessions, broadcasting `session.revoked` via `CTRL_SESSION_CHANNEL`, audit logging `auth.session_revoked` & `auth.sessions_other_revoked`, OpenAPI 3.1 docs, and Profile Settings `ActiveSessionsCard` Web UI + tests
- [x] **1.4 In-App Password Change & Workspace Audit Log Viewer:** `changePasswordSchema` & `auditLogQuerySchema` in `@empulz/shared`, `POST /api/v1/auth/change-password` (verifies current Argon2id hash, rejects reuse, updates hash, optionally revokes other sessions via `CTRL_SESSION_CHANNEL`, logs `auth.password_changed`, redacts `currentPassword`/`newPassword`), `GET /api/v1/workspaces/:workspaceId/audit-logs` (Admin/Owner RBAC, RLS `withTenantContext`, user join, action/actor filters, keyset pagination), OpenAPI 3.1 docs, Profile Settings `ChangePasswordCard`, and Workspace Settings `AuditLogsTab` + tests *(Phase 1 Complete; TOTP 2FA, WebAuthn passkeys, Turnstile, HIBP tracked as future hardening items)*

### Phase 2: Advanced Workspaces & Channels (Active)
- [x] **2.1 Workspace Email Invites via Mailpit SMTP & Accept Flow:** Migration `0014_workspace_email_invites.sql` (`email`, `role`, `accepted_at` on `workspace_invites`), `demo-verify.ts` (`15` migrations), `createWorkspaceInviteSchema` & `workspaceInviteJobSchema` in `@empulz/shared`, `@empulz/worker` `renderWorkspaceInviteEmail` template + `workspace_invite` job handler, dual link/email `POST /api/v1/workspaces/:workspaceId/invites`, public `GET /api/v1/invites/:token`, authenticated `POST /api/v1/invites/:token/accept` (email match check, auto-join default `#general`/`#random`, `workspace.member_added` WS broadcast), `"Invite by Email"` form in Workspace Settings Invites tab, `/invite/:token` (`AcceptInviteView`), plus integration, worker, and Web UI tests
- [x] **2.2 Channel Lifecycle & Management (Archive/Unarchive, Topic Edit & Moderation):** Migration `0015_channel_lifecycle.sql` adding `archived_by UUID REFERENCES users(id) ON DELETE SET NULL`, `description VARCHAR(1000)`, and index `idx_channels_workspace_archived` to `channels`; `demo-verify.ts` (`16` migrations); `updateChannelSchema` with `description` in `@empulz/shared`; WS event types `channel.updated`, `channel.archived`, `channel.unarchived`, `channel.member_removed` in `ws/schemas.ts`; backend `PATCH /channels/:channelId` (topic-only by members, name/description by manage-level, WS `channel.updated` broadcast), `POST /archive` and `POST /unarchive` (Admin/Owner only, `#general` and DM protected, `archived_by` tracking, WS `channel.archived`/`channel.unarchived`), `DELETE /channels/:channelId/members/:userId` (channel creator or Admin/Owner, `channel.member_removed` control event + WS frame to removed user), and 403 `CHANNEL_ARCHIVED` guard on archived channel messaging; Web UI `channel-area.tsx` (Archived badge, inline topic edit for all members, Archive/Unarchive confirm dialog, settings dropdown menu), `channel-members-drawer.tsx` (Remove member button for moderators), `realtime.ts` handlers for all 4 new WS event types (self-removal toast + `isMember: false`), `workspace-api.ts` (`description`, `archivedBy`, `removeChannelMember`); integration tests (`channel-lifecycle.int.test.ts`, 10 cases) and Web UI unit tests (`channel-lifecycle-ui.test.tsx`, 15 cases)

### Phase 3: Real-Time Messaging & Collaboration Enhancements (Complete)
- [x] **3.1 Message Threads & Inline Replies (`parent_id`, Thread Drawer & Real-Time Sync):** Migration `0016_message_threads.sql` renaming dormant columns to `parent_id` (`ON DELETE CASCADE`) + `last_reply_at` and creating partial thread indexes `idx_messages_parent_id` and `idx_messages_channel_threads`; updated Drizzle `messages` schema and `demo-verify.ts` (`17` migrations); updated `sendMessageSchema`, added `listThreadQuerySchema`/`threadMessagesResponseSchema`, and added `"message.thread_reply"` in `@empulz/shared`; updated `POST /messages` (1-level parent validation, 400 `CANNOT_NEST_THREADS`, atomic parent `reply_count`/`last_reply_at` update, skipped channel unread advance for replies, WS `message.created` + `message.thread_reply` fan-out), `GET /messages` (`parent_id IS NULL` filter), `GET /messages/:messageId/thread` (keyset `cursor`/`limit` pagination + OpenAPI 3.1 docs); built `ThreadDrawer` (`apps/web/src/components/chat/thread-drawer.tsx`), Zone 4 mutually exclusive state in `useUiStore` + `WorkspaceShell`, reply count pills (`💬 X replies` + relative time) & hover `"Reply in thread"` action in `MessageList`, plus real-time `message-cache`/`realtime.ts` sync; added integration (`threads.int.test.ts`) and Web UI (`threads-ui.test.tsx`) test suites
- [x] **3.2 Pinned Messages (Backend API, Real-Time Broadcast & Pins Drawer):** Migration `0017_pinned_messages.sql` adding `pinned_at`, `pinned_by`, and partial index `idx_messages_channel_pins`; updated Drizzle `messages` schema and `demo-verify.ts` (`18` migrations); updated `sharedMessageDtoSchema` (`pinnedAt`, `pinnedBy`, `pinnedByName`), added `pinnedMessagesResponseSchema`, and added `"message.pinned"` / `"message.unpinned"` WS events in `@empulz/shared`; implemented `POST /messages/:messageId/pin` (channel member check, active channel, deleted check, 50-pin cap `PIN_LIMIT_REACHED`, audit log `message.pinned`, WS broadcast), `DELETE /messages/:messageId/pin` (pinner or Admin+ check, audit log `message.unpinned`, WS broadcast), and `GET /pins` (`ORDER BY pinned_at DESC LIMIT 50`) + OpenAPI 3.1 docs; added header pin badge trigger, message `"📌 Pinned by ..."` header + `"Pin to channel"` / `"Unpin from channel"` actions, `PinnedMessagesDrawer` (`apps/web/src/components/chat/pinned-messages-drawer.tsx`) with `"Jump to message"` + `"Unpin"`, and live WS `message.pinned`/`message.unpinned` sync; added integration (`pinned-messages.int.test.ts`) and Web UI (`pinned-messages-ui.test.tsx`) test suites
- [x] **3.3 User Mentions Autocomplete, `@channel`/`@here` & Rich Mention Navigation:** Added ReDoS-safe `O(n)` `extractSpecialMentions`/`parseMessageMentions`, `SPECIAL_MENTIONS`, and optional `specialMentions`/`parsedMentions` on `sharedMessageDtoSchema` & OpenAPI 3.1 `messageDtoSchema` in `@empulz/shared`/`@empulz/api`; updated `POST`/`GET` `/messages`, `/thread`, and `/pins` to resolve and preserve `mentions`, `specialMentions`, and `parsedMentions`, incrementing `unread_mention_count` (`+1` max per recipient excluding sender) for direct mentions, all other channel members on `@channel`/`@everyone`, and active Valkey-online channel members on `@here`; updated `MessageComposer` autocomplete with `@channel`/`@here` entries, member initials + live `PresenceDot`, and `ArrowUp`/`ArrowDown`/`Tab`/`Enter`/`Escape` navigation; updated `markdown-lite`, `FormattedBody`, `MessageList`, and `stores/realtime` with broadcast pills, high-contrast current-user badges, clickable `@user` profile card `<Dialog>`, and live unread badge increments for broadcasts; added unit (`schemas.test.ts`, `markdown-lite.test.ts`), integration (`mentions-broadcast.int.test.ts`), and Web UI (`mentions-autocomplete-ui.test.tsx`) tests *(Phase 3 Complete)*

### Phase 4: Notifications & Offline Catch-up / Sync (Complete)
- [x] **4.1 Web Push Notifications & Offline Notification Dispatch Worker:** Migration `0018_push_subscriptions.sql` (`push_subscriptions` table + minimal `empulz_app` grants), Drizzle schema (`pushSubscriptions`), and `demo-verify.ts` (`19` migrations); shared `pushSubscriptionSchema`, `pushUnsubscribeSchema`, `vapidConfigSchema` (dev P-256 fallback in dev/test, required in production), and `pushNotificationJobSchema` in `@empulz/shared`; installed `web-push` in `@empulz/worker` and built `push-worker.ts` dispatching payloads and pruning `410`/`404` subscriptions; implemented `GET /api/v1/push/vapid-public-key`, `POST /api/v1/push/subscribe`, and `POST /api/v1/push/unsubscribe` + OpenAPI 3.1 docs (`Push` tag); added offline Valkey presence check (`presence:u:<userId>`) on DM & direct `@mention` creation (incl. thread replies) enqueuing BullMQ `send_push` jobs; added `apps/web/public/sw.js` (`push` + `notificationclick` navigation) and Profile Settings `PushNotificationsCard` toggle (`Enabled` / `Blocked in browser` / `Disabled` / `Unsupported`); verified with `push-notifications.int.test.ts`, `push-worker.test.ts`, and `push-notifications-ui.test.tsx`
- [x] **4.2 Client Offline Queue, Resilient Reconnection & Catch-Up Stream:** Added reactive network tracker (`apps/web/src/lib/network.ts`) listening to browser `online`/`offline` events and `/api/health` heartbeat pings while syncing `useRealtimeStore` `wsStatus` and `lastConnectedAt`; added top `WorkspaceShell` `"You are currently offline. Reconnecting to Empulz Chat..."` banner with `"Retry Now"` button (replacing duplicate `ChannelArea` banner); added strictly in-memory FIFO outbox (`apps/web/src/lib/outbox.ts`) tracking `"sending"` / `"failed"` / `"sent"` states, immediately queuing offline sends, skipping auto-retry on 4xx permanent errors, and auto-draining retryable messages sequentially on online/WS restore with `clientMsgId`/`id` deduplication; hardened reconnect catch-up in `stores/realtime.ts` & `ChannelArea` (`?after=` cursor backfill, unread/mention & presence re-sync); verified across `offline-sync.test.tsx` and `messages-view.test.tsx` *(Phase 4 Complete)*

### Session Log (Update After Every Session)
- ✅ **Planning v1 (23 Nov 2026):** Slack & Pumble architectural teardown, locked 2026 stack, unified schema, failure-mode playbook, security spec, 11-phase roadmap.
- ✅ **Planning v2 (24 Nov 2026):** Competitor gap analysis vs Slack/Pumble/Discord. Developer reviewed every feature and sorted it into Approved / Deferred / On Hold / Rejected. Added Discord-grade roles & permissions, broadcast mentions spec, event sequence numbers, 2FA/passkeys, email verification/reset, signup abuse protection, account deletion/export, observability/backups, GitHub/Google integrations. Removed calls, billing, multi-language, email notifications, retention/eDiscovery, Slack Connect. Restructured roadmap into tiers P0–P3 (Phases 0–23). Locked versions: Node 24 LTS, Postgres 18, Drizzle, Fastify 5.
- ✅ **Rename (Step 0.1):** Codename KOVA replaced by **Empulz Chat**. Package scope `@empulz/*`, repo `empulz-chat`.
- ⚠️ **Step 0.2:** MinIO image was no longer pullable. Dev object storage removed from Compose for now; choose an S3-compatible dev tool before Phase 6.
- ✅ **Database Foundation (Step 0.3):** Drizzle schema (workspaces, users, workspace_members, audit_logs), native PostgreSQL 18 UUIDv7 PKs, RLS with NULLIF-safe GUC helper functions, `withTenantContext` helper with Zod UUID pre-validation and transaction-scoped `set_config`, idempotent remote-guarded seeder, and comprehensive 10-proof integration test suite passing 100%. Next step: Step 0.4 (Fastify 5 API shell). Deviations/assumptions: Follow-up audit confirmed `users` table matches the exact 9 columns (`id`, `email`, `email_verified_at`, `password_hash`, `display_name`, `avatar_url`, `totp_enabled`, `deleted_at`, `created_at`) with status/DND columns correctly located on `workspace_members`, verified migration role separation (DATABASE_MIGRATION_URL for DDL/seed/test-setup vs DATABASE_URL for runtime/RLS), and locked minimal table grants via migration 0002.
- 📋 **Housekeeping (Step 0.3 -> 0.4):** TODO in 0.4: remove `|| ...` fallbacks for DATABASE_MIGRATION_URL in migrate.ts, seed.ts, test-setup.ts, drizzle.config.ts (fail hard if unset) and make the remote guard run unconditionally.
- ✅ **Planning v3 (27 Nov 2026):** Demo Cut added as first build target; scope moved out of Phases 0–8 into DC-0..DC-7; rules 3 and 12 amended, rule 17 added. Current step: 0.3 (DB foundation done). Next: 0.4 + 0.5.
- ✅ **API Shell (Step 0.4):** Fastify 5 HTTP shell, health & readiness routes with 2s timeouts, CORS, helmet security headers, state-changing Origin verification, central error handler with unified error shape, request ID propagation, pino log redaction, graceful shutdown (SIGTERM/SIGINT) with 10s force-exit timer. Unit test suite (13 tests) + integration test suite passing. Current step: 0.4 done. Next: 0.5 (Web SPA shell).
- ✅ **Web SPA Shell (Step 0.5):** React 19 + Vite + TypeScript SPA shell in `apps/web` (`@empulz/web`), Tailwind CSS v4 (`@theme` tokens, WCAG AA compliance, light/dark modes), zero-FOUC external script (`/public/theme-init.js`), Radix/shadcn-style Button with focus rings and motion-reduce support, accessible theme toggle & skip link, static 4-zone layout placeholder, `/status` monitoring view with TanStack Query fetching `/api/health` and `/api/ready`, React error boundary, 404 route, Vite dev proxy for `/api` forwarding to Fastify API (`localhost:4000`). Bundle size: 0.55 kB HTML, 20.36 kB CSS, 427.93 kB JS. All 41 unit tests + 11 integration tests pass. Current step: 0.5 done. Next: DC-1 (Auth Lite).
- 📘 **Integrations Setup Guide (`docs/INTEGRATIONS_SETUP.md`):** Comprehensive click-by-click developer setup guide for GitHub App (least-privilege read-only permissions, user-to-server tokens, rate limits) and Google Calendar (External Testing mode, 7-day token expiry policy, scope comparison between `calendar.freebusy` vs `calendar.events.readonly`), secrets generation commands (`APP_ENCRYPTION_KEY`, JWT secrets), pre-demo day checklist, and commented placeholder lines in `.env.example`. Open Item 10 updated with recommendations.
- ✅ **Auth Lite Backend (Step DC-1a):** Argon2id password hashing (OWASP defaults: 64 MiB memory, 3 iterations, 4 parallelism), 15-minute HS256 JWT access tokens via jose, rotating 256-bit opaque refresh tokens in HttpOnly cookies with HMAC-SHA256 hash storage and reuse detection (revokes session on reuse), account-level sessions table with minimal empulz_app grants (SELECT, INSERT, UPDATE), dual RLS policies on audit_logs (Open Item 11 resolved), Valkey sliding-window rate limiters (login 5/min, signup 10/hr, refresh 30/min, fail-closed 503), single-use 30s WS ticket via atomic Valkey GETDEL, dev auto-verify flag (refused in production), /me profile view and patch, full unit & integration test suite (23 integration tests passing). Next step: DC-1b (Web auth screens).
- ✅ **Auth Lite Web Screens (Step DC-1b):** In-memory access token storage (Zustand auth store, zero storage/cookie leakage), single-flight deduplicated 401 token refresh queue with 1-retry and redirect on failure, route guards (GuestRoute, ProtectedRoute, SplashScreen, sanitizeNext open-redirect protection), accessible login & signup cards with live Zod validation, autofocus on first invalid input, show/hide password toggle, button pending state blocking double submits, status code mapping (401, 409, 429 Retry-After, 503, generic with requestId), profile view (/settings/profile) with editable displayName and read-only email, user header menu with initials avatar and logout (clearing Zustand & TanStack Query cache). Unit tests (37 passing across 11 test suites) and end-to-end curl walkthrough via Vite proxy verifying signup -> login -> refresh -> me -> logout with HttpOnly/SameSite=Strict cookie rotation. Current step: DC-1 complete. Next: DC-2 (Workspace & Channels Lite).
- ✅ **Workspaces, Invites & Roles Backend (Step DC-2a):** Temporary role column on `workspace_members` (owner, admin, member), `workspace_invites` table with SHA256 hashed 256-bit tokens, RLS policy for transactional invite lookup via `app.invite_token_hash` GUC helper `withInviteLookup`, `requireWorkspaceMember` preHandler (non-member / nonexistent workspace -> 403 zero-leak), strict authz seam (`roleRank`, `hasRole`, `requireRole`), workspace creation generating server UUID in single tenant transaction with owner membership and audit log, member listing (email restricted to admin+), admin invite creation and revocation, idempotent invite redemption with FOR UPDATE validation and 20/hr per-user & per-IP rate limiting, owner role promotion/demotion (protecting last owner), member removal and leave flows with last-owner protection and Valkey Pub/Sub broadcast on `ctrl:membership` channel, comprehensive audit logs. 19 new workspace integration tests + 2 new RLS proofs (51 total integration tests, 83 total unit tests) passing 100%. Next step: DC-2b (Channels + membership seam + web workspace shell).
- ✅ **Channels & DMs Backend (Step DC-2b):** Migration 0005 creating `channels` and `channel_members` tables with native UUIDv7 PK, composite foreign key `(channel_id, workspace_id) REFERENCES channels (id, workspace_id)` preventing cross-tenant mismatch, FORCE ROW LEVEL SECURITY with strict tenant isolation, and minimal runtime privileges (no DELETE on channels; archive instead). Centralized `canAccessChannel` authorization seam with table-driven unit tests (27 unit tests) covering the full access matrix (read, post, manage) across public, private, DM, and archived channels with zero existence leakage (404 on private/DM). Endpoints under `/workspaces/:workspaceId`: create channel with strict Zod validation, auto-join creator, duplicate name handling (409); single-query `GET /channels` (0 N+1) returning public, private, and DMs with other user profile; public join; leave with `#general` protection and private channel Pub/Sub eviction; member addition to private channels; member listing; channel edit with rename protection on `#general` (409 on name conflict); channel archive and unarchive; race-safe `POST /dms` (sha256 hash, ON CONFLICT DO NOTHING, self-DM allowed). `#general` lifecycle: auto-created on workspace creation with owner member, auto-joined on invite redemption, member removal/leave transactionally deletes non-DM channel_members and publishes `channel.member_removed` for all private channels to `ctrl:membership`. No-op seam `channelEvents.onMemberJoined` (Demo Debt). 15 new integration tests + new RLS proofs (67 total integration tests, 94 total unit tests passing 100%). Next step: DC-3 (Real-time Messaging Lite) or Web Workspace Shell.
- ✅ **Integrity Audit & Cleanup:** Added explicit `apps/api/vitest.config.ts` and `apps/api/vitest.int.config.ts` (no shell globs), restored end-to-end auth lifecycle test (`signup -> login -> /me -> refresh -> ws-ticket -> logout -> /me 401`) and expanded Zod strict check to `/auth/login` and `PATCH /me`, cleared high-entropy secrets from `.env.example` with fail-fast schema checks + unit test, rotated `.env` secrets (`JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `APP_ENCRYPTION_KEY`), fixed `logout` / `refresh` reuse `clearCookie` attributes (`HttpOnly`, `SameSite=Strict`, `Path=/api/v1/auth`, `Secure` in production) with integration test, verified canonical `/api/v1/me` route (`GET`/`PATCH`, no `/auth/me` duplicate), verified PostgreSQL RLS policies, `\dp` privilege matrix, and clean from-scratch migration apply (`empulz_chat_fresh`).
- ✅ **Workspace & Channels Web UI (Step DC-2c):** Moved pure `roleRank`/`hasRole` seam to `@empulz/shared` (`packages/shared/src/workspaces/roles.ts`) with unit tests and API re-export so UI permission checks avoid raw role string comparisons. Added `@radix-ui/react-dialog` (`1.3.1`) accessible dialog primitive, UI Zustand store (`pendingInviteToken` in memory only, toast, drawer/sidebar toggles), URL-driven workspace/channel routing (`/`, `/onboarding`, `/invite`, `/w/:workspaceId`, `/w/:workspaceId/c/:channelId`, `/w/:workspaceId/settings`), fragment-only `#t=` invite parsing (`history.replaceState` strip + explicit click-to-join without Web Storage), 4-zone workspace shell (`WorkspaceRail` with `aria-current="page"` & arrow-key nav, `ChannelSidebar` with single `GET /channels` fetch + Create/Browse/New-DM dialogs, `ChannelArea` header controls for topic edit / Leave / Archive / Members with DC-3 message placeholder & empty-channels state, `ChannelMembersDrawer` with private-channel member add), Workspace Settings Members/Invites tabs, and React Query cache invalidation on workspace switch and 403/404 eviction redirect. Current step: DC-2 complete. Next: DC-3 (Real-time Messaging Lite).
- ✅ **Messages Backend (Step DC-3a):** Migration `0006_messages_and_reactions.sql` adding `messages` (UUIDv7 PK, dormant thread columns `parent_message_id`/`reply_count`/`latest_reply_at`, `(channel_id, author_id, client_msg_id)` unique idempotency constraint), `message_edits` (insert-only), `message_reactions`, and `message_mentions` with composite tenant FKs, `FORCE ROW LEVEL SECURITY`, and minimal `empulz_app` privileges. Added shared message/emoji validators (`isValidReactionEmoji` single-grapheme `Intl.Segmenter` check <= 32 UTF-8 bytes) and `canModifyMessage` authz seam with table-driven unit tests. Implemented persist-first `POST /messages`, single-query keyset pagination `GET /messages` (no OFFSET anywhere), `PATCH /messages/:messageId`, soft-delete `DELETE /messages/:messageId` (admin-only audit log), `PUT`/`DELETE` emoji reactions (max 20 distinct per message), workspace/channel mention filtering, `channelEvents.onMemberJoined` transactional `'joined the channel'` system messages across all join paths, 10 req/10s Valkey fail-closed rate limiting, and after-commit best-effort publishing to `evt:workspace:<workspaceId>`. Current step: DC-3a complete. Next: DC-3b (WebSocket server & messaging UI).
- ✅ **WebSocket Gateway (Step DC-3b):** Added `GET /ws` with `@fastify/websocket` (`11.3.7`) enforcing `Origin === WEB_ORIGIN` (403 on bad origin, zero URL tokens, Pino `ticket` redaction), 5s first-frame `GETDEL` single-use ticket authentication with DB active-session verification (`4401`), strict `v:1` discriminated union client protocol (`packages/shared/src/ws/schemas.ts`), DB-verified workspace subscription loading `channel_members` (max 5 workspaces/socket), dedicated per-process Valkey subscriber (`evt:workspace:*`, `ctrl:membership`, `ctrl:session`), multi-socket per-user fan-out with lazy single-DB channel check & positive-only caching, `ctrl:membership` (`channel.member_added` on create/join/add/auto-join/DM, `channel.member_removed` on leave/evict, `member.removed` -> `"removed"` + `4403`), `ctrl:session` (`session.revoked` on logout & refresh reuse -> `4401`), limits (`16 KB` / `1009`, 3 invalid frames / `4400`, `30 frames / 10 s` / `4429`, max 5 sockets/user / FIFO `4409`, `1 MB` backpressure / `4408`), 15s protocol ping/pong + app `ping`/`pong`, graceful `1001` shutdown, `docs/WS_PROTOCOL.md`, and real HTTP + `ws` integration tests (incl. dual-instance pub/sub fan-out). Current step: DC-3b complete. Next: DC-3c (Web real-time messaging UI).
- ✅ **Unread, Typing & Presence Backend (Step DC-4a):** Migration `0007_unread_columns.sql` (additive `channels.last_message_id`, `channels.last_message_at`, `channel_members.last_read_message_id`, `channel_members.unread_mention_count` + non-system backfill). Implemented transactional forward-only unread & mention tracking on `POST /messages` (system messages excluded), zero-backlog `last_read_message_id` initialization on all channel join/redeem/create/DM paths, single-query `GET /channels` `hasUnread`/`mentionCount` flags with zero `COUNT(*)` over `messages`, forward-only `POST /workspaces/:workspaceId/channels/:channelId/read` (archived allowed) with bounded `LIMIT 100` mention recompute and private post-commit `ctrl:user` `read.updated` delivery to the reader's sockets only, throttled (`3 s`) WS `typing` -> `typing.started` broadcast (excluding sender), Valkey ZSET `presence:u:<userId>` (`45 s` expiry refreshed on WS `pong` / app `ping`, `120 s` key TTL, `5 s` disconnect grace timer preventing reload flapping) publishing channel-less `presence.changed`, and `GET /workspaces/:workspaceId/presence` pipelined `ZCOUNT` snapshot (up to `500` members). Updated `docs/WS_PROTOCOL.md`, unit tests (fake clock + fake timers), and real WS/DB integration tests. Current step: DC-4a backend complete. Next: DC-3c / DC-4b (Web real-time messaging & UX UI).
- ✅ **Web Real-Time Messaging UI (Step DC-3c):** Added `/api/ws` WebSocket proxy in Vite (`ws: true`, `changeOrigin: false`), framework-free `RealtimeClient` (`apps/web/src/lib/realtime.ts`) with first-frame ticket auth (no URL tokens), full-jitter exponential backoff (`1s`–`30s`, reset after `10s` stable open), `15s` app `ping` / `10s` `pong` timeout, close-code handling (`4401` single refresh or logout, `4403` workspace revoked -> `/`, `4409` `"Connected in another tab/window"` manual reconnect banner, `4429` >= `30s` backoff, `4400` stop), and logout socket/cache teardown. Added pure `message-cache` reducer + TanStack Query store (`["messages", workspaceId, channelId]`), live message feed (`before=` keyset pagination with scroll preservation, near-bottom pinning + `"New messages"` pill, 5-minute grouping, centered system messages, `"This message was deleted"`, `"(edited)"`, inline edit `Escape`/`Enter`, `hasRole` delete confirmation, quick reaction bar + optimistic rollback), composer (`Enter`/`Shift+Enter`, `4000` limit counter, `@mention` autocomplete max `20`, optimistic `clientMsgId` send/retry/discard + `429 Retry-After`, archived & non-member join states), reconnect/visibility catch-up (`after=` up to 5 pages + latest page reconcile), `docs/WS_PROTOCOL.md` client section, and Vitest unit/component tests (incl. zero `dangerouslySetInnerHTML` check). Current step: DC-3 complete. Next: DC-4b (Web Chat UX UI).
- ✅ **Web Chat UX Essentials (Step DC-4b):** Implemented sidebar unread bold + mention pill badges (`99+`), live WS unread updates (`message.created` when inactive/scrolled/hidden, coalesced forward-only `POST .../read` on view/scroll-bottom, cross-tab `read.updated` sync, `"New"` unread message divider), 3s client-throttled WS typing indicator + `4.5s` expiry + self-exclusion, multi-device presence (`GET /presence` + 60s poll + live `presence.changed`) with accessible Online/Offline dots across DM list, Members drawer, and Workspace Settings, dependency-free validated AST markdown-lite parser (`apps/web/src/lib/markdown-lite.ts` + `FormattedBody`, zero `dangerouslySetInnerHTML`, strict `http:`/`https:` URL validation rejecting `javascript:`/`data:`/`vbscript:`), curated Unicode `EmojiPicker` (keyboard navigable for composer & reactions), auto-resizing textarea (up to 6 lines), calendar date dividers (`Today`/`Yesterday`/formatted date), and full Vitest unit + RTL component tests (closing the private channel Members drawer test gap). Current step: DC-4 complete. Next: DC-5 (GitHub integration).
- ✅ **GitHub Integration Backend & Worker (Step DC-5a):** Migration `0008_integrations_github.sql` adding `oauth_connections` and `link_unfurls` with `FORCE ROW LEVEL SECURITY` and minimal `empulz_app` grants (no `DELETE` on `link_unfurls`), Drizzle schemas, AES-256-GCM AAD-bound token crypto (`v1:<iv>:<tag>:<ct>`), SSRF-allowlisted `fetchGitHubJson` (`https://api.github.com` only, no redirects, 5s timeout, 256 KiB response cap), Pino token/code redaction, OAuth status/connect/callback (`GETDEL` state replay protection, encrypted upsert, audit log, 302/JSON)/disconnect routes, GitHub link target extractor (max 3 issues/PRs/repos), BullMQ `github-unfurl` dispatcher + `@empulz/worker` (`apps/worker`), `GET /messages` `link_unfurls` lateral hydration, `message.unfurl` WS fan-out, RLS proof 16, and full unit + integration test suites (`a06c4d9`).
- ✅ **GitHub Integration Web UI (Step DC-5b):** Added GitHub API helpers (`getGitHubStatus`, `connectGitHub`, `disconnectGitHub`), Workspace Settings Integrations GitHub section (connected/disconnected/unconfigured states, OAuth redirect launch, disconnect refresh, and `?github=connected` banner + toast + `history.replaceState` cleanup), safe `GitHubUnfurlCard` rendering beneath non-deleted messages (`http:`/`https:` validation, `target="_blank" rel="noopener noreferrer"`, provider/repo/kind/state/author/summary metadata), and live WS `message.unfurl` upsert in `message-cache` + `stores/realtime` with Vitest/RTL coverage. Current step: DC-5 complete. Next: DC-6 (Google Calendar integration).
- ✅ **Google Calendar Backend & Sync Worker (Step DC-6a):** Migration `0009_google_calendar_status.sql` adding `custom_status_text`, `custom_status_emoji`, `custom_status_source`, `custom_status_expires_at`, and `calendar_sync_enabled` on `workspace_members` while extending `oauth_connections` provider check constraint with `google_calendar`; SSRF-allowlisted `fetchGoogleJson` & `checkGoogleFreeBusy` (`www.googleapis.com`, `oauth2.googleapis.com` only, no redirects, 5s timeout, 256 KiB cap); `PATCH /workspaces/:workspaceId/members/me/status` manual override + channel-less WS `member.status_updated` broadcast; Google Calendar OAuth routes (`status`, `connect` with `calendar.freebusy` offline consent, `callback` `GETDEL` + encrypted storage + audit log, `disconnect` revoke + calendar status clear); and BullMQ `"google-calendar-sync"` repeatable scheduler & worker preserving manual statuses. Current step: DC-6a complete. Next: DC-6b (Google Calendar & custom status web UI).
- ✅ **Google Calendar & Status Web UI (Step DC-6b):** Added Google Calendar API helpers & `updateCustomStatus`, Workspace Settings Google Calendar card (disconnected/connected/unconfigured states, OAuth redirect, disconnect refresh, `?google=connected` banner + `history.replaceState` cleanup, and calendar auto-status helper notice), `StatusModal` with presets + `EmojiPicker` + Clear Status in the sidebar user footer, status badges/tooltips in footer, Channel Members drawer, and message author headers, plus live WS `member.status_updated` member-cache updates with Vitest/RTL coverage. Current step: DC-6 complete. Next: DC-7 (Demo readiness, seed data & walkthrough).
- ✅ **Demo Readiness & Walkthrough Docs (Step DC-7):** Created idempotent localhost-guarded `apps/api/src/db/demo-seed.ts` (`pnpm db:seed:demo`) populating **Acme Labs** (`alice@acme.test`, `bob@acme.test`, `charlie@acme.test` with Argon2id `Password123!`, `#general`, `#engineering`, `#random`, private `#leadership`, DM, rich markdown/code messages, mentions, reactions, edited/deleted examples, custom/calendar statuses, and pre-populated `link_unfurls`), `apps/api/src/db/demo-verify.ts` (`pnpm demo:verify`), and step-by-step stakeholder demo script `docs/DEMO.md`. Demo Cut (DC-0..DC-7) is complete. Next: Phase 0.6 Worker Observability & Phase 1 Auth Hardening.
- ✅ **Cmd+K Quick Switcher & Roadmap Update (Step DC-S1):** Updated `STATUS.md` execution order (Option B Stretch Track active now, followed by Option A Phase 0.6–4+). Added accessible `@radix-ui/react-dialog` `QuickSwitcherModal` (`apps/web/src/components/workspace/quick-switcher-modal.tsx`) with auto-focused filter across joined channels, unjoined public channels (join-on-select), DMs, and workspace members (existing DM reuse or `createOrGetDm`), wrapping `ArrowUp`/`ArrowDown`/`Enter`/`Escape` keyboard navigation, global `Cmd+K`/`Ctrl+K` shortcut, and sidebar `"Jump to... (⌘K)"` trigger with Vitest/RTL coverage. Next: DC-S2a (Full-Text Message Search Backend).
- ✅ **Full-Text Message Search Backend (Step DC-S2a):** Migration `0010_message_fts_index.sql` creating partial GIN index `messages_content_fts_idx` on `to_tsvector('english', "body") WHERE "deleted_at" IS NULL`; shared `searchMessagesQuerySchema` + DTOs (`SearchMessageItemDto`, `SearchMessagesResponseDto`) with unit tests; `GET /workspaces/:workspaceId/messages/search` using `INNER JOIN channel_members`, tenant RLS `withTenantContext`, `websearch_to_tsquery('english', $q)`, optional `channelId`/`authorId` filters, and UUIDv7 `before` cursor pagination (`ORDER BY m.id DESC`, no `OFFSET`); integration tests against PostgreSQL 18 + Valkey DB 1 verifying stemming/phrases, channel privacy (private/DM/unjoined exclusion), soft-delete exclusion, filters/cursor pagination, and cross-tenant RLS isolation. Next: DC-S2b (Full-Text Message Search Web UI).
- ✅ **Full-Text Message Search Web UI (Step DC-S2b):** Added `searchMessages` helper in `apps/web/src/lib/messages-api.ts`, accessible `@radix-ui/react-dialog` `MessageSearchModal` (`apps/web/src/components/workspace/message-search-modal.tsx`) with 250ms debounce + Enter instant search, joined-channel and workspace-member filters, `"Load more results"` `before` cursor pagination, result navigation closing modal, safe regex-escaped React `<mark>` highlighting (zero `dangerouslySetInnerHTML`), `ChannelArea` header Search button (`data-testid="open-search-button"`), `Cmd+Shift+F` / `Ctrl+Shift+F` global shortcut via `WorkspaceShell` + `useUiStore`, and Vitest/RTL tests. Next: DC-S3 (GitHub Repo Activity Feed).
- ✅ **GitHub Repo Activity Feed (Step DC-S3):** Added `githubRepoFeedSyncSchema` + `GitHubRepoFeedResponseDto`, SSRF-safe `fetchGitHubRepoActivity` (`api.github.com/repos/:owner/:repo/issues?state=all&per_page=3&sort=updated`), `POST /workspaces/:workspaceId/integrations/github/feed` enforcing target channel membership, persisting formatted activity messages + `link_unfurls`, advancing `last_message_id`, and broadcasting `message.created` + `message.unfurl`; added `postGitHubRepoFeed` + Workspace Settings "Post Repo Activity Feed to Channel" UI (`github-feed-repo-input`, `github-feed-channel-select`, `github-feed-submit-btn`); updated `demo-seed.ts` with seeded PR card (`facebook/react/pull/28000`) & `demo-verify.ts` (11 migrations); added integration & Web UI tests. Next: DC-S4 (File & Image Uploads).
- ✅ **File & Image Uploads Backend (Step DC-S4a):** Migration `0011_attachments.sql` creating `attachments` with `FORCE ROW LEVEL SECURITY` and minimal `empulz_app` grants (`SELECT`, `INSERT`, `UPDATE`), Drizzle schema (`apps/api/src/db/schema/attachments.ts`), `.gitignore` `.storage/` exclusion, shared `presignAttachmentSchema` + `createMessageSchema` (`attachmentIds`) + `AttachmentDto` with unit tests, direct streaming `.storage/` presigned storage engine (`apps/api/src/storage/storage-service.ts` + `routes.ts`) using single-use Valkey `GETDEL` upload tokens (`300s` TTL) without buffering files in API memory or DB, attachment linking + hydration in `POST`/`GET` `/messages`, WS events, and `GET /messages/search`, plus real PostgreSQL + Valkey integration tests covering MIME/10MB validation, streaming upload/download, WS/search hydration, hijacking prevention, and RLS. Next: DC-S4b (File & Image Uploads Web UI).
- ✅ **File & Image Uploads Web UI & Demo Seed (Step DC-S4b):** Added `presignAttachment`, `uploadFileDirect` (`PUT` with `Content-Type`), and `completeAttachment` plus `attachmentIds` message forwarding in `apps/web/src/lib/messages-api.ts`; added `attachments` & `optimisticAttachmentIds` handling in `message-cache.ts` and `ChannelArea`; updated `MessageComposer` with paperclip file picker (`data-testid="attachment-button"`), client MIME/10MB/max-5 guards, live presign -> PUT -> complete pipeline, and pending attachment chips with thumbnails, status indicators, and remove controls; updated `MessageList` with sanitized `<img loading="lazy">` attachment gallery (`data-testid="attachment-image"`), click-to-zoom lightbox `<Dialog>`, and downloadable file cards (`data-testid="attachment-file-card"`); updated `apps/api/src/db/demo-seed.ts` with seeded `#general` `architecture-diagram.png` and `acme-specs.pdf` attachments (plus `.storage/` files) and added Vitest/RTL tests (`apps/web/src/tests/dc-s4-attachments-ui.test.tsx`). Option B Stretch Track (DC-S1..DC-S4) is complete. Next: Option A — Phase 0.6 Worker Observability & Phase 0.7 Phase 0 Sign-off.
- ✅ **CI Pipeline & Monorepo Quality Automation (Step 0.6):** Added `.github/workflows/ci.yml` running on `pull_request` and `push` to `master`/`main` (`ubuntu-24.04`, Node.js 24, pnpm, PostgreSQL 18 & Valkey 8 service containers with healthchecks, ephemeral CI secrets, least-privilege `empulz_app` setup, migrations/demo-seed, `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm test:integration`, `pnpm build`, `pnpm demo:verify`), added root `"build"` (`pnpm -r --if-present build`) + `"ci:local"` (`pnpm check && pnpm test:integration && pnpm build && pnpm demo:verify`) scripts in `package.json` alongside `@empulz/api` & `@empulz/worker` `"build"` scripts, and marked Phase 0.6 complete in `STATUS.md`. Next: Phase 0.7 Phase 0 Sign-off.
- ✅ **OpenAPI 3.1 & Phase 0 Sign-off (Step 0.7):** Registered `@fastify/swagger` (`9.9.5`) OpenAPI `3.1.0` specification and `@fastify/swagger-ui` (`6.1.5`) at `/docs` (with raw specs at `GET /docs/json` and `GET /docs/yaml`, `bearerAuth` security scheme, and CSP compatibility), added `apps/api/src/openapi.ts` Zod-to-OpenAPI 3.1 schema helper and tagged all routes across `System`, `Auth`, `Workspaces`, `Channels`, `Messages`, `Search`, `Integrations`, and `Attachments` with Zod request/response models, added `apps/api/src/tests/openapi.test.ts`, and marked Phase 0 (Foundation) 100% complete in `STATUS.md`. Next: Phase 1 Auth & Security Hardening.
- ✅ **Production Auth — Email Verification Flow (Step 1.1):** Added migration `0012_auth_verification_tokens.sql` (`email_verification_tokens` table + minimal `empulz_app` grants), Drizzle schema, `seed.ts` `emailVerifiedAt` fixture updates, and `demo-verify.ts` migration count (`13`); added `verifyEmailRequestSchema`, `verifyEmailConfirmSchema`, `EMAIL_DELIVERY_QUEUE_NAME`, `verifyEmailJobSchema`, and optional Mailpit/email env vars in `@empulz/shared`; added `email-queue.ts` BullMQ producer in `@empulz/api` and Mailpit SMTP `nodemailer` (`^10.6.1` / `@types/nodemailer` `^8.0.2`) `email-worker.ts` in `@empulz/worker` with HTML-escaped multipart emails; updated `/api/v1/auth/signup`, `/login`, `GET/PATCH /me` to return `emailVerified: boolean`, permitted unverified logins for in-app banner UX, and implemented `POST /api/v1/auth/verify-email/request` (3/15m rate-limited, enumeration-safe) and `confirm` (SHA-256 24h single-use token verification & replay protection); added `/verify-email` view (`apps/web/src/views/verify-email-view.tsx`) and unverified banner in `RootLayout` plus schema, integration, worker, and Web UI test suites. Next: Phase 1.2 Password Reset Flow.
- ✅ **Production Auth — Forgot Password & Password Reset Flow (Step 1.2):** Added migration `0013_password_reset_tokens.sql` (`password_reset_tokens` table + minimal `empulz_app` grants), Drizzle schema, and `demo-verify.ts` migration count (`14`); added `passwordSchema`, `forgotPasswordRequestSchema`, `resetPasswordConfirmSchema`, `resetPasswordJobSchema`, and `emailDeliveryJobSchema` in `@empulz/shared`; added Mailpit `renderPasswordResetEmail` (1h expiry + ignore disclaimer) and `reset_password` job handler in `@empulz/worker`; added `newPassword` log redaction, audit actions (`auth.password_reset_requested`, `auth.password_reset_completed`), enumeration-safe `3/15m` rate-limited `POST /api/v1/auth/forgot-password`, and `POST /api/v1/auth/reset-password` (updates Argon2id password hash, revokes all active sessions via `revoked_at = now()` + `CTRL_SESSION_CHANNEL` WS disconnect, deletes consumed tokens); added `"Forgot password?"` link in `LoginView`, `ForgotPasswordView`, `ResetPasswordView`, and schema, integration, worker, and Web UI tests. Next: Phase 1.3 Active Sessions Management.
- ✅ **Production Auth — Active Sessions Management & Revocation (Step 1.3):** Implemented authenticated `GET /api/v1/auth/sessions` (returning `{ sessions }` ordered by `last_seen_at DESC` with `isCurrent` flag), `DELETE /api/v1/auth/sessions/:sessionId` (rejecting caller's current session with 400 and nonexistent/cross-user sessions with 404), and `DELETE /api/v1/auth/sessions/other` (revoking all non-current sessions, returning `{ ok, revokedCount, message }`), publishing `session.revoked` to `CTRL_SESSION_CHANNEL`, audit logging `auth.session_revoked` and `auth.sessions_other_revoked`, and documenting all three routes in OpenAPI 3.1; added `fetchActiveSessions`, `revokeSession`, `revokeOtherSessions`, and Profile Settings `ActiveSessionsCard` UI (device/IP display, `Current Session` badge, single-session Revoke, inline confirmation for `"Sign out of all other sessions"`, TanStack Query invalidation + toast notifications) alongside real integration tests (`sessions.int.test.ts`) and Web UI tests (`sessions-view.test.tsx`). Next: Phase 1.4 Password Change & Audit Log Viewer.
- ✅ **Production Auth — In-App Password Change & Workspace Audit Log Viewer (Step 1.4 / Phase 1 Complete):** Added `changePasswordSchema` (with current/new mismatch check & `revokeOtherSessions` default `true`) and `auditLogQuerySchema` (`limit`, UUIDv7/ISO datetime `before`, `action`, `actorId`) in `@empulz/shared`; added `POST /api/v1/auth/change-password` verifying Argon2id `currentPassword` (400 `INVALID_CREDENTIALS`), hashing `newPassword`, optionally revoking other sessions (`UPDATE sessions SET revoked_at = now()` + `CTRL_SESSION_CHANNEL`), logging `auth.password_changed`, and redacting `currentPassword`/`newPassword` in Fastify logs; added Admin/Owner-guarded `GET /api/v1/workspaces/:workspaceId/audit-logs` inside `withTenantContext` with `LEFT JOIN users`, action/actor filters, and keyset `before` pagination; documented both in OpenAPI 3.1; built Profile Settings `ChangePasswordCard` and Workspace Settings Admin-only `AuditLogsTab` with Load More pagination, plus integration (`change-password-audit.int.test.ts`) and Web UI (`audit-logs-view.test.tsx`, `change-password-view.test.tsx`) tests. **Phase 1 (1.1–1.4) is now 100% complete** *(TOTP 2FA, WebAuthn passkeys, Turnstile, HIBP tracked as future hardening items)*. Next: Phase 2.1 Workspace Email Invites.
- ✅ **Advanced Workspaces — Email Invites via Mailpit & Accept Flow (Step 2.1):** Added migration `0014_workspace_email_invites.sql` (`email`, `role`, `accepted_at` on `workspace_invites`), updated `workspace-invites.ts` and `demo-verify.ts` (`15` migrations); added `createWorkspaceInviteSchema` and `workspaceInviteJobSchema` in `@empulz/shared` (merged into `emailDeliveryJobSchema`) and `workspace.member_added` WS event type across `ws/schemas.ts`, `ws-gateway.ts`, `ws-registry.ts`, and `stores/realtime.ts`; added Mailpit `renderWorkspaceInviteEmail` and `workspace_invite` delivery in `@empulz/worker`; added `ALREADY_MEMBER` guard + BullMQ `workspace_invite` dispatch + audit `workspace.invite_created` on email-based `POST /api/v1/workspaces/:workspaceId/invites` while preserving shareable link invites, public `GET /api/v1/invites/:token` inspect endpoint, and `POST /api/v1/invites/:token/accept` (email match verification, `400 INVITE_ALREADY_ACCEPTED` replay rejection, assigned role insert, auto-join `#general`/`#random`, `workspace.invite_accepted` audit log, `workspace.member_added` WS broadcast); added `"Invite by Email"` form in Workspace Settings and `/invite/:token` (`AcceptInviteView`) plus integration (`workspace-email-invites.int.test.ts`), worker, and Web UI (`accept-invite-view.test.tsx`) tests. Next: Phase 2.2 Channel Lifecycle & Moderation.
- ✅ **Channel Lifecycle & Management (Step 2.2):** Migration `0015_channel_lifecycle.sql` (`archived_by UUID REFERENCES users(id) ON DELETE SET NULL`, `description VARCHAR(1000)`, index `idx_channels_workspace_archived`), `demo-verify.ts` (`16` migrations); `updateChannelSchema` + `description` in `@empulz/shared`; WS event types `channel.updated/archived/unarchived/member_removed` in `ws/schemas.ts`; backend `PATCH /channels/:channelId` (topic-only by members, name/description by manage-level), `POST /archive` & `POST /unarchive` (Admin/Owner, `#general`/DM protected, `archived_by` tracking, WS events), `DELETE /channels/:channelId/members/:userId` (creator or Admin/Owner, `channel.member_removed` control event + WS frame to removed user), 403 `CHANNEL_ARCHIVED` guard on archived channel messaging; Web UI: `channel-area.tsx` (Archived badge, member-editable topic, Archive/Unarchive confirm dialog, settings dropdown), `channel-members-drawer.tsx` (Remove member button), `realtime.ts` handlers for 4 new WS event types (self-removal toast + `isMember: false`), `workspace-api.ts` (`description`, `archivedBy`, `removeChannelMember`); integration tests (`channel-lifecycle.int.test.ts`) and Web UI unit tests (`channel-lifecycle-ui.test.tsx`). Next: Phase 2.3.
- ✅ **Message Threads & Inline Replies (Step 3.1):** Migration `0016_message_threads.sql` renaming dormant `messages` columns to `parent_id` (`ON DELETE CASCADE`) + `last_reply_at` and creating partial indexes `idx_messages_parent_id` + `idx_messages_channel_threads`; updated Drizzle schema and `demo-verify.ts` (`17` migrations); extended `sendMessageSchema`, added `listThreadQuerySchema`/`threadMessagesResponseSchema`, and added `"message.thread_reply"` in `@empulz/shared`; updated `POST /messages` (1-level parent guard returning 400 `CANNOT_NEST_THREADS`, atomic `reply_count`/`last_reply_at` update, skipped channel unread advance for replies, WS `message.created` + `message.thread_reply` broadcasts), filtered `GET /messages` to `parent_id IS NULL`, implemented paginated `GET /messages/:messageId/thread` with OpenAPI 3.1 docs; added `ThreadDrawer` (`apps/web/src/components/chat/thread-drawer.tsx`), mutually exclusive Zone 4 right panel in `useUiStore` + `WorkspaceShell`, reply count pills (`💬 X replies`) & `"Reply in thread"` action in `MessageList`, and real-time `message-cache`/`realtime.ts` thread sync; verified with `threads.int.test.ts` and `threads-ui.test.tsx`. Next: Phase 3.2.
- ✅ **Pinned Messages & Pins Drawer (Step 3.2):** Migration `0017_pinned_messages.sql` (`pinned_at`, `pinned_by`, `idx_messages_channel_pins`), Drizzle `messages` schema, and `demo-verify.ts` (`18` migrations); updated `sharedMessageDtoSchema` (`pinnedAt`, `pinnedBy`, `pinnedByName`), `pinnedMessagesResponseSchema`, and `"message.pinned"`/`"message.unpinned"` WS events in `@empulz/shared`; added `POST/DELETE /messages/:messageId/pin` (channel member/non-archived/non-deleted guards, 50-pin cap `PIN_LIMIT_REACHED`, pinner-or-Admin unpin check, audit logs `message.pinned`/`message.unpinned`, WS fan-out) and `GET /pins` (`pinned_at DESC`, `LIMIT 50`) + OpenAPI 3.1 docs; added header pin badge count, message `"📌 Pinned by ..."` badge + `"Pin to channel"`/`"Unpin from channel"` actions, `PinnedMessagesDrawer` (`apps/web/src/components/chat/pinned-messages-drawer.tsx`) with `"Jump to message"` & `"Unpin"`, and live WS sync in `message-cache`/`realtime.ts`; verified with `pinned-messages.int.test.ts` and `pinned-messages-ui.test.tsx`. Next: Phase 3.3.
- ✅ **User Mentions Autocomplete & Broadcast Mentions (Step 3.3 / Phase 3 Complete):** Added ReDoS-safe `O(n)` `extractSpecialMentions` & `parseMessageMentions`, `SPECIAL_MENTIONS`, and `specialMentions`/`parsedMentions` fields in `@empulz/shared`, `PublicMessageDto`, and OpenAPI 3.1 schemas (preserving `mentions: string[]` backward compatibility); updated `POST`/`GET` `/messages`, `/thread`, and `/pins` to resolve and broadcast `specialMentions`/`parsedMentions` and increment `unread_mention_count` (`+1` max per recipient excluding sender) across direct mentions, `@channel`/`@everyone`, and Valkey-online `@here` channel members; enhanced Web UI `MessageComposer` (`@channel`/`@here` autocomplete options, member initials + live `PresenceDot`, `ArrowUp`/`ArrowDown`/`Tab`/`Enter` selection), `markdown-lite`/`FormattedBody`/`MessageList` (broadcast pills, high-contrast current-user badges, clickable `@user` profile `<Dialog>`), and `stores/realtime` broadcast unread increments; verified across `schemas.test.ts`, `markdown-lite.test.ts`, `mentions-broadcast.int.test.ts`, and `mentions-autocomplete-ui.test.tsx`. **Phase 3 (3.1–3.3) is now 100% complete.** Next: Phase 4 Frontend Polish & Rich UX.
- ✅ **Web Push Notifications & Offline Dispatch Worker (Step 4.1):** Migration `0018_push_subscriptions.sql` (`push_subscriptions` + `empulz_app` grants), Drizzle schema, and `demo-verify.ts` (`19` migrations); `pushSubscriptionSchema`, `pushUnsubscribeSchema`, `vapidConfigSchema`, and `pushNotificationJobSchema` in `@empulz/shared` (safe P-256 dev defaults in dev/test, required in production); `web-push` BullMQ worker `apps/worker/src/push-worker.ts` with automatic `410`/`404` subscription pruning; API routes `GET /push/vapid-public-key`, `POST /push/subscribe`, `POST /push/unsubscribe` + OpenAPI `Push` docs; offline presence check (`presence:u:<userId>`) enqueueing `send_push` jobs on DMs and direct `@user` mentions (incl. thread replies); Service Worker `apps/web/public/sw.js` and Profile Settings `PushNotificationsCard` registration/toggle UI; verified across `push/schemas.test.ts`, `push-notifications.int.test.ts`, `push-worker.test.ts`, and `push-notifications-ui.test.tsx`. Next: Phase 4.2.
- ✅ **Client Offline Queue, Resilient Reconnection & Catch-Up Stream (Step 4.2 / Phase 4 Complete):** Added `apps/web/src/lib/network.ts` (`useNetworkStore`, browser `online`/`offline` listeners, `/api/health` ping heartbeat, WS status synchronization) and `apps/web/src/lib/outbox.ts` (`useOutboxStore` strictly in-memory FIFO queue with `"sending"`/`"failed"`/`"sent"` tracking, immediate offline queuing, non-retryable 4xx exclusion, and sequential `drainOutbox` on online/WS restore with `clientMsgId`/`id` deduplication); unified top `"You are currently offline. Reconnecting to Empulz Chat..."` banner + `"Retry Now"` trigger in `WorkspaceShell` and hardened WS reconnect catch-up (`?after=` backfill + workspace channel unread/presence invalidation) in `stores/realtime.ts` & `ChannelArea`; verified via `apps/web/src/tests/offline-sync.test.tsx` and `messages-view.test.tsx`. **Phase 4 (4.1–4.2) is now 100% complete.** Next: Phase 5.
- ✅ **Production Storage Engine (S3/R2 Adapter) & Rate Limiting Hardening (Phase 5 Complete):** Added `STORAGE_DRIVER=local|s3`, `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, and `TRUST_PROXY` env config in `@empulz/shared` with `.refine()` validation; implemented `createS3StorageService` (`apps/api/src/storage/s3-storage.ts`, `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner`, 15m `PutObjectCommand` / 1h `GetObjectCommand` / `HeadObjectCommand`) and `createStorageService` factory (`apps/api/src/storage/storage-service.ts`), plus 302 presigned redirect on `GET /api/v1/storage/files/:storageKey` in `s3` mode; hardened proxy IP extraction (`extractClientIp` honoring `cf-connecting-ip`, `x-real-ip`, `x-forwarded-for` only when `TRUST_PROXY=true` and IP is public) and updated rate limits (`signup` 5/min, `messages` 30/10s, `search` 20/min, `password-reset`/`verify-email` 3/15min); verified via `packages/shared/src/env/schema.test.ts`, `apps/api/src/storage/storage-adapter.test.ts`, `apps/api/src/tests/rate-limiting.int.test.ts`, `auth.int.test.ts`, `messages.int.test.ts`, and `pnpm ci:local`. Next: Phase 6.
- ✅ **Production Turn-Up Scripts, Smoke Test Automation & Roadmap Sign-Off (Phase 6 Complete):** Created `scripts/prod-check.sh` (verifies Node >= 22, pnpm, PostgreSQL connection + applied Drizzle migrations count, Valkey `PING`, and Mailpit/SMTP reachability) and `scripts/smoke-test.ts` (headless E2E verification: signup -> create workspace -> create channel -> join channel -> send `@user`/`@channel` mention message -> thread reply & fetch -> FTS search -> logout, with automatic cleanup); wired `pnpm test:smoke` and included it in `pnpm ci:local`; finalized `STATUS.md` marking **Phases 0–6 100% Complete ✅** with zero remaining Demo Debt blockers and all approved features cataloged and verified. Next: Production deployment / future P1+ enhancements.
- ✅ **UI/UX Remap & Complete Redesign Track (Steps R1–R6 — 100% Complete):** Completed full frontend redesign and Phase R6 CI sign-off across `apps/web`:
  - **Design System & Theme Tokens (R1):** Integrated Google Fonts (`Inter` + `JetBrains Mono`) in `apps/web/index.html`, Tailwind v4 `@theme` and semantic surface/text/border variables for Obsidian Studio (Dark) & Crisp Daylight (Light) palettes in `apps/web/src/index.css`, and unified `Button` / `Dialog` primitives.
  - **4-Zone Shell & Navigation (R2):** Remapped `WorkspaceRail` (`64px` fixed rail, active workspace indicator pill, Quick Switcher `Cmd+K`, Theme toggle, presence footer), `WorkspaceSidebar` (`260px`, unread bold & mention pills), sticky `56px` `ChannelArea` header, and mutually exclusive Zone 4 drawer slot.
  - **Chat Stream, AST Markdown & Lightbox (R3–R4):** Upgraded `MessageList` (5-min author grouping, hover timestamp gutter, floating action toolbar, `.flash-jump-highlight`, 75–200% zoomable attachment lightbox, `UserProfileDialog` with Send Message), `FormattedBody` AST Markdown renderer + `GitHubUnfurlCard`, `MessageComposer` + `EmojiPicker`, uniform `380px` Zone 4 drawers with `52px` sticky headers (`ThreadDrawer`, `PinnedMessagesDrawer`, `ChannelMembersDrawer`), `QuickSwitcherModal`, `MessageSearchModal`, and `StatusModal` with expiry presets.
  - **Auth, Onboarding & Settings Hubs (R5):** Built shared `AuthShell`, `PasswordStrengthMeter`, and `AuthAlertBanner` (429 retry countdown), remapped all 7 standalone auth/onboarding/invite views, `ProfileView` + `ActiveSessionsCard` + `ChangePasswordCard` + `PushNotificationsCard`, and 5-tab `WorkspaceSettingsView` (`Overview`, `Members`, `Invites & SMTP`, `Integrations`, `AuditLogsTab`).
  - **Full Verification Proofs (R6):** `./scripts/prod-check.sh` passed (Node `v24.22.3`, Postgres `19/19` migrations, Valkey `PONG`, Mailpit `:1025`); `pnpm ci:local` passed `EXIT=0` (`pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm test` across `@empulz/shared` 10 files/97 tests, `@empulz/api` 11 files/87 tests, `@empulz/worker` 4 files/12 tests, `@empulz/web` 34 files/120 tests; `pnpm test:integration` 23 files/158 tests; `pnpm build` incl. Vite production build in `184ms`; `pnpm demo:verify`; `pnpm test:smoke` `[1aece84f]`).
  - **Next Phase:** **Phase 7: Multi-Tenant Search** (`Cmd+K` operators `in:`, `from:`, `has:`, `before:`/`after:`, `pg_trgm` fuzzy matching).
- ✅ **Phase 7: Multi-Tenant Search Operators, `pg_trgm` Fuzzy Matching & Advanced Search UI (7.1–7.2 Complete):** Added migration `0019_search_trgm_operators.sql` (`pg_trgm` extension + `idx_messages_body_trgm` partial GIN index on `messages.body`, `demo-verify.ts` updated to 20 migrations); implemented `parseSearchQuery` + `parsedSearchQuerySchema` in `@empulz/shared` (`in:`, `from:`, `has:file|image|link`, `before:`/`after:` calendar dates) with unit tests; extracted & hardened `GET /api/v1/workspaces/:workspaceId/messages/search` into `apps/api/src/search/routes.ts` with OpenAPI 3.1 docs, strict `channel_members` + RLS pre-filtering, keyset `before` pagination (no `OFFSET`), and hybrid `websearch_to_tsquery` + `pg_trgm` `<%` fuzzy matching (`search-operators.int.test.ts`); upgraded `MessageSearchModal` with operator quick chips, dynamic `in:`/`from:`/`has:` autocomplete dropdown, removable active filter pills, attachment/link count indicators, date dividers, and cross-channel jump-to-message `.flash-jump-highlight` (`search-operators-ui.test.tsx`). Next: **Phase 8: Integrations Expansion**.
- ✅ **Phase 8: Google Drive Link Previews & Integrations Expansion (Complete):** Added `packages/shared/src/integrations/gdrive-schemas.ts` (`googleDriveLinkUnfurlSchema`, `linkUnfurlProviderEnum`, `gdriveUnfurlJobSchema`, `googleDriveIntegrationStatusSchema`) and optional `GOOGLE_DRIVE_API_KEY` env config; added migration `0020_gdrive_link_unfurls.sql` (`provider` column + expanded `link_unfurls_kind_check`, `demo-verify.ts` asserting 21 migrations); implemented SSRF-allowlisted Google Drive/Docs URL extractor & metadata unfurler (`apps/api/src/integrations/gdrive-unfurl.ts`, Drive API v3 + OpenGraph fallback, `redirect: "error"`, 5s timeout, 256 KiB cap), BullMQ `gdrive-unfurl` dispatcher + worker (`apps/worker/src/gdrive-worker.ts`), `POST /messages` dispatch & WS `message.unfurl` broadcast, and `GET /workspaces/:workspaceId/integrations/gdrive/status`; added `GoogleDriveUnfurlCard` (`MessageList` + safe link validation) and Workspace Settings Integrations status card; verified across `gdrive-unfurl.int.test.ts`, `gdrive-card-ui.test.tsx`, and `pnpm ci:local`. Next: **Phase 9: Hardening, Account Lifecycle, Ops & Verification**.
- ✅ **Phase 9: Hardening, Account Lifecycle & Tier P0 Sign-Off (Phases 0–9 — 100% Complete ✅):** Added migration `0021_account_lifecycle.sql` (`data_export_jobs` table + minimal `SELECT/INSERT/UPDATE` grants for `empulz_app`, `demo-verify.ts` asserting **22 migrations**) and Drizzle schema (`apps/api/src/db/schema/data-export-jobs.ts`); added shared account lifecycle schemas (`DATA_EXPORT_QUEUE_NAME = "data_export"`, `dataExportJobPayloadSchema`, `deleteAccountSchema`); added `StorageService.writeObject` (`local` + `s3`), `getDefaultStorageDir()` worker path fix, and 24-hour expiration + `attachment` disposition enforcement on `GET /api/v1/storage/files/:storageKey`; implemented `processDataExportJob` (`apps/api/src/auth/data-export.ts`), BullMQ `data_export` dispatcher + worker (`apps/worker/src/export-worker.ts`), rate-limited `POST /api/v1/auth/export-data` (1/hour), `GET /api/v1/auth/export-data/status`, and `POST /api/v1/auth/delete-account` (Argon2id password check, `withTenantContext` membership deletion, `users` anonymization to `Deleted User`, session revocation + `CTRL_SESSION_CHANNEL`, message preservation, `auth.data_export_requested` & `auth.account_deleted` audit logs, `requireAuth` `deleted_at IS NULL` guard); upgraded `ProfileView` with `AccountDataExportCard` (live polling + download link) and `DeleteAccountCard` (Danger Zone + password confirmation modal); verified with `./scripts/prod-check.sh`, `account-lifecycle.int.test.ts`, `account-lifecycle-ui.test.tsx`, and full `pnpm ci:local` (`shared` `11/11` / `103`, `api` unit `11/11` / `87`, `worker` `4/4` / `12`, `api` integration `26/26` / `165`, `web` `37/37` / `126`, Vite build `187ms`, `demo:verify` DB=22 migrations, `pnpm test:smoke` PASSED). **Phases 0–9 (Tier D + Tier P0) signed off.**
- ✅ **Phase 10 & Phase 11 (10.1–10.3 & 11.1–11.3 — Complete ✅):** Implemented Phase 10 Channel Categories, Announcement/Slow-Mode channels (`0022`), Custom Roles & Role Requests (`0023`, `@RoleName` mention broadcast), and Web UI accordions/banners/RoleRequestsTab; implemented Phase 11 Saved Items & BullMQ Message Reminders (`0024`, `saved_messages`, `message_reminders`, `notification.reminder_due`), Incoming Webhooks Engine (`0025`, `incoming_webhooks`, SHA-256 token hashing, Valkey rate limiting, `POST /api/v1/webhooks/incoming/:token`), and Phase 11.3 Web UI (`SavedItemsDrawer`, hover Bookmark & Remind-me popover in `MessageList`, `ChannelArea` Saved Items toggle, and `WebhooksSettingsTab` with one-time token & curl snippet).

### Open Items (Need Developer Input)
1. **Ping etiquette hints** — assumed to mean heavy `@channel/@here/@everyone` usage (confirm when Deferred item #5 starts).
2. **Phase 18 (Webhooks, slash commands, Block Kit, `/mcp`)** — carried from v1 but not re-discussed; confirm scope before building.
3. **Account deletion behavior** — anonymize vs remove messages (decide before Phase 9).
4. **Transactional email provider** — choose before Phase 1.
5. **Social login (Google/GitHub sign-in)** — was P1 in v1; not re-discussed; currently unscheduled.
6. **EKM / envelope encryption** and **per-message read receipts** — carried from v1 P2; EKM kept in P3, read receipts listed as rejected pending confirmation.
7. **Google verification** — decide whether Calendar/Drive stays in test-user mode or goes through Google's public-app verification.
8. **Workspace-level "require 2FA"** — optional P1 candidate; confirm.
9. **Dev object storage tool** (MinIO no longer pullable). Decide before Phase 6.
10. **Google Calendar scope choice and test-user list; GitHub App vs OAuth App choice** (recommended, developer to confirm: GitHub App with read-only Contents/Issues/PRs permissions; Google Calendar narrowest scope `calendar.freebusy` for privacy/least-privilege or `calendar.events.readonly` if event titles are needed; documented in `docs/INTEGRATIONS_SETUP.md`).
11. **audit_logs.workspace_id is NOT NULL, but DC-1 needs account-level audit events** (RESOLVED in DC-1a: workspace_id made nullable; dual RLS policy allows SELECT when workspace_id = app_current_workspace_id() OR (workspace_id IS NULL AND actor_id = app_current_user_id()); INSERT when workspace_id = app_current_workspace_id() OR workspace_id IS NULL; UPDATE/DELETE revoked).
12. **Dev object storage choice** (already Open Item 9) is required only if the Stretch file upload is picked.

---

## 📌 Locked Decisions Log

| Decision | Choice | Reason |
|---|---|---|
| Product Name | **Empulz Chat** (centralized constant) | Finalized by developer; replaced codename KOVA |
| Message Write Path | HTTP POST → Persist → WS Push | Reliable retries, auth, idempotency |
| Message IDs | UUIDv7 + `client_msg_id` | Sortable, duplicate-proof |
| Channel Model | Unified `channels` table | Avoids Slack's legacy split |
| WebSocket Auth | 30s single-use Valkey ticket (`GETDEL`) | No JWT leakage/replay |
| Tenant Isolation | App permissions + PostgreSQL RLS | Defense in depth |
| **Authorization model** | **Discord-style roles + bitfield + overwrites** (v2) | Granular, familiar, moderator-friendly |
| **Catch-up for non-message events** | **Per-channel `seq` + `channel_events`** (v2) | Pub/Sub is at-most-once |
| **Calls** | **Rejected** (v2) | Not needed; no LiveKit/coturn |
| **UI language** | **English only** (v2) | Developer decision |
| **Reactions** | **Unicode only** (v2) | Custom emoji deferred |
| **Threads** | **Deferred**; DB columns kept dormant (v2) | Developer decision; avoids migration later |
| **Email** | Transactional auth emails only (v2) | Notification/digest/email-in rejected |
| **Billing** | None (v2) | No monetization planned |
| **Versions** | Node 24 LTS, Postgres 18, Drizzle, Fastify 5 (v2) | Resolves "or" ambiguity |
| Audit Logs | Append-only (`UPDATE`/`DELETE` revoked) | Tamper-evident |
| File Storage | Direct-to-R2 + quarantine worker | No API memory pressure |
| Encryption | TLS 1.3 + AES-256 + app-layer GCM; not E2EE | Keeps search, unfurls, moderation |
| Presence & Typing | Valkey ZSET + fire-and-forget | No SQL write storms |
| Search ACLs | Pre-filter `channel_id IN [allowed]` | No leakage |
| Canonical Profile Route | `/api/v1/me` (`GET` and `PATCH`), not `/api/v1/auth/me` | Single canonical user profile route used by `apps/web` and `apps/api` without duplicates |
| Repository | **Private, local only. No git push, no remote, no GitHub** | Developer decision (24 Nov 2026 plan, set during Step 0.2). Revisit only when the developer asks. |
| RLS Tenant Context | **Two GUCs (app.current_workspace_id, app.current_user_id) via parameterized set_config(is_local=true); NULLIF-safe helper functions; FORCE RLS** | Core multi-tenant security architecture (Step 0.3) |
| Account-level Audit Logs & Sessions | **audit_logs.workspace_id nullable with dual RLS policy; sessions table is account-level (no tenant RLS)** | Resolves Open Item 11 for DC-1a. Dual policy enforces tenant isolation for workspace logs and user isolation for account-level auth logs. Sessions accessed only via token hash / session ID. |

---

## 🤖 Rules for AI Agents Working on This Repo

1. **Read this entire `STATUS.md` before writing any code.** Do not change locked architectural/security decisions without explicit developer approval.
2. **Obey the Tech Stack & Banned Patterns.** Never introduce `OFFSET` pagination on messages, `UUIDv4` message PKs, JWTs in WS URLs, raw HTML rendering, or API-proxied uploads.
3. **Build strictly in vertical slices, in phase order (0 → 23).** Each phase must be runnable and verified before the next. **Never start P1 before Phase 9 is signed off; never start P2/P3 before P1 is done** unless the developer says so. *Exception approved by the developer: the Demo Cut is built FIRST, before Phase 0's remaining steps. After Demo Cut sign-off, continue Phase 0 remainder, then Phase 1 onward in order.*
4. **Never build Deferred, On Hold or Rejected items.** Do not scaffold, stub or "prepare" them. If you think one is needed, **stop and ask the developer**, explaining why. Only the explicitly listed dormant thread columns exist in the schema.
5. **Enforce the Security Pipeline on EVERY route:** `Origin → Rate Limit → Auth → Tenant RLS Context → Permission Check → Zod → Parameterized Query → Audit Log (where applicable)`.
6. **Never weaken security to fix a bug.** Do not disable RLS, bypass permission checks, skip SSRF checks, make buckets public, or skip idempotency.
7. **Permissions:** every permission change must bump `permissions_version`, publish a revoke event, and be audit-logged. Enforce role hierarchy on every role/moderation action.
8. **Keep the brand name centralized** in `packages/shared/src/constants/brand.ts`.
9. **English only.** All UI strings in English; do not add i18n/RTL machinery (i18n is On Hold).
10. **Database resets need a remote guard:** seed/reset scripts refuse non-localhost `DATABASE_URL` unless `ALLOW_REMOTE_RESET=1`.
11. **One-time/ephemeral messages** must never enter search indexes, notification previews, forwards, unfurls or client caches. Do not promise screenshot protection in the UI.
12. **Write verification proofs for every phase:** RBAC/permission denial (403), cross-tenant RLS isolation, rate-limit enforcement (429), real-time multi-client delivery, and (from Phase 3) event-seq catch-up with zero duplicates/gaps. *For the Demo Cut, the reduced proof list in the Demo Cut section applies. The full proof list applies from the phase that upgrades each area.*
13. **Ask before assuming.** If a requirement is ambiguous or touches an Open Item, ask the developer.
14. **Update this file at the end of EVERY coding session:** tick the Build Progress table, add a Session Log entry (what was built, deviations, next step), update Open Items, and move items between Approved / Deferred / On Hold / Rejected only on the developer's instruction. Always note the **current phase** and **next phase** at the top of the log entry.
15. **Respond to the developer in simple English (or Hinglish).** Explain unfamiliar concepts plainly, and give resource cost + a recommendation when asking for decisions.
16. **Never push or publish the repo.** No git remote, no git push, no GitHub repo creation. The project is private and local-only until the developer says otherwise.
17. **Demo Cut shortcuts must be recorded in the Demo Debt table.** Security non-negotiables still apply in the Demo Cut: RLS, Argon2id, Zod, Origin check, WS ticket, encrypted OAuth tokens, no raw HTML rendering, no OFFSET on messages.

---

## ✅ Verification & Security Checklist

**P0 Sign-off (Phase 9)**
- [ ] **Cross-tenant isolation:** Workspace A user cannot read/write Workspace B channels, messages, files, search results (API + RLS level)
- [ ] **Unauthenticated sweep:** every protected endpoint → `401`; WS without valid ticket fails; reused ticket rejected
- [ ] **Permission engine:** role hierarchy enforced; overwrites resolve in documented order; Administrator bypass works; private channels invisible without `View Channel`
- [ ] **Eviction:** removed/demoted user loses live socket subscriptions and search visibility within seconds
- [ ] **Rate limits:** auth, 2FA, chat burst, broadcast mentions, uploads → `429`
- [ ] **Auth flows:** email verification required; reset token single-use; TOTP replay rejected; recovery code single-use; passkey login works; HIBP + Turnstile enforced
- [ ] **Idempotency & sync:** duplicate `POST /messages` inserts 1 row; reconnect after edit/delete/reaction replays via `seq` with zero gaps/duplicates; seq-gap beyond retention triggers full refetch
- [ ] **Undo send / edit history:** undo within 5s prevents delivery; edits stored in `message_edits`; "(edited)" label shown
- [ ] **SSRF & upload:** unfurler blocks `127.0.0.1`, `169.254.169.254`, private-CIDR redirects; spoofed `.png` rejected; EXIF GPS stripped
- [ ] **Audit immutability:** app DB role gets permission error on `UPDATE`/`DELETE` of `audit_logs`
- [ ] **Frontend performance:** 2,000+ messages scroll smoothly, zero upward jump on prepend, zero console errors
- [ ] **Unread navigation:** mark-as-unread, jump-to-first-unread, jump-to-date work; Unreads view accurate
- [ ] **Multi-device presence & push:** closing 1 of 2 devices keeps user online; active desktop suppresses mobile push within 45s window
- [ ] **Integrations:** OAuth tokens encrypted; disconnect revokes; GitHub/Drive cards respect SSRF rules
- [ ] **Accessibility & theming:** keyboard-only navigation works; dark mode contrast OK; reduced motion respected
- [ ] **Account lifecycle:** data export produces complete archive; account deletion follows decided policy
- [ ] **Backups:** PITR restore drill completed successfully; error tracking receives test exception

**P1 additions (checked when those phases ship):** moderation hierarchy cannot be bypassed; one-time messages purge after first view and never appear in search/notifications; broadcast-mention confirm + rate limit; polls anonymous mode leaks no voter identities.

---

## 👤 Author

**Tauqeer Khan**
- [GitHub](https://github.com/Tauqeer7Khan)
