# ⚡ Empulz Chat — Real-Time Team Communication & Collaboration Platform

> **"Fast as Pumble. Engineered like Slack. Governed like Discord."** | Name: **Empulz Chat** (`packages/shared/src/constants/brand.ts`, replaced KOVA). Plan v3 (27 Nov 2026): Demo Cut (Tier D) first, then P0 (Phases 0–9), P1 (10–16), P2 (17–18), P3 (19–23).

## 📖 How to Read This File
Single source of truth for tiers, decisions, architecture, schema, rules, and build progress.
- **Tiers:** **Tier D** (Demo Cut prototype, built first) | **P0** (core launch, Phases 0–9) | **P1** (Phases 10–16) | **P2** (Phases 17–18) | **P3** (Phases 19–23, scale).
- **Decision States:** **Approved** (build in phase) | **Deferred** (parked; requires explicit permission) | **On Hold** (undecided; explain cost/options first) | **Rejected** (never build).
- **Locked Product Constraints:** No audio/video calls, huddles, or screen sharing (no LiveKit/coturn); **English-only UI** (no i18n/RTL); **no monetization/billing**; **standard Unicode emoji reactions only**; **unlimited message history**.

---

## ⚠️ Known Inconsistencies (Doc vs Git History)
- **Canvas (`Approved P1`, 1 Dec 2026) vs `Phase 13.1/13.1b`:** Canvas was moved from Rejected to Approved (P1) by developer decision on Tue Dec 1 2026; backend (`13.1`, `985f167`, `0028_channel_canvases.sql`) and hardening proofs (`13.1b`) shipped, while `13.2` (realtime) & `13.3` (UI) are NOT scheduled until all remaining P0 items are done.
- **Threads (`Deferred`) vs `Phase 3.1`:** Phase 3.1 shipped in `99730f3` while Threads is listed Deferred, pending developer decision (`0016_message_threads.sql`).
- **Duplicate `Phase 12` & P1 Scope Drift:** Two `Phase 12` rows exist (`Moderation Kit` and `Polls, Saved, Reminders, Scheduled Send`); `Phase 11` shipped Saved Items/Reminders + Incoming Webhooks (`0024`–`0025`, originally Roadmap 12 & P2 18) instead of Moderation Kit; `git log` `Phase 12.1–12.3` (`a82944a`, `3ae540c`, `3314e75`, `0026`–`0027`) backfilled Group DMs & Notification Prefs/DND (originally P0 Phase 2 & 5). Phases are kept unrenumbered pending developer instruction.

## 🎯 Project Purpose & Competitor Position
Private, tenant-isolated team messaging combining Slack's workflow/integrations, Pumble's unlimited history, and Discord's bitfield/overwrite RBAC — excluding calls, billing, i18n, eDiscovery/DLP, Slack Connect, and Discord import.

---

## 🧭 Roadmap & Current Build Status
**Status (`master` @ `HEAD`, migrations `0000`–`0045`, 46 total):** Tier D (Demo Cut), P0, Path B hardening, Phase 12 Moderation & Timeout, Phase 13 Smart Workflows, Phase 14 Privacy & Orientation, Phase 15 Governance & Onboarding, Phase 16 Admin Analytics, Phase 18 Slash Commands & Block Kit, Phase 20 Slack & Pumble Importer, GIF Picker, and Phase 22 AI Summaries & Search Synthesis complete.
- **Current Phase:** `Pre-Production & Operational Checklist Items` (Warm Paper UI migration in progress on branch `ui/warm-paper-migration`)
- **Next Phase:** `Production Release & Atomic Git Commits`
- **UI Migration Note:** Audio/video calling is planned; the mic/headphone/mute buttons in the sidebar footer are intentionally kept as visual placeholders for it during the Warm Paper UI migration.
- **Execution order:**
  1. **Current Execution Queue:** Complete! (Phase 18 & Phase 20 shipped).
  2. **Post-Build High-Impact Queue:** Complete! (GIF Picker & Phase 22 AI Summaries shipped).
  3. **Pre-Production & Operational Queue:** Unhide `offline-reconnect-banner`, Sentry live error logging verification, DB PITR backup & restore drill, Google OAuth public app verification, and structured Git unfreeze & clean atomic commits.

| Phase | Tier | Focus | Status | Evidence / Unpaid P0 Backlog Notes |
|---|---|---|---|---|
| **Demo Cut (`DC-0..7`) + Stretch (`DC-S1..S4b`)** | Tier D | Auth/Workspace/Messaging/UX Lite, GitHub, GCal, `Cmd+K`, FTS, GH Feed, Local Upload | ✅ | `45edb28`..`2ff870d`, `7776564`..`9d9cf14`, `0000`–`0011` |
| **Phase 0 (`0.6–0.7`)** | P0 | CI automation (`ci.yml`, `ci:local`), OpenAPI 3.1 `/docs` *(Sentry/OTel pending)* | ✅ | `b393d86`, `e16b190` |
| **Phase 1 (`1.1–1.4`)** | P0 | Verify email, reset pw, sessions, change pw, audit viewer *(2FA, passkeys, Turnstile, HIBP backlog)* | ✅ | `674232b`..`9521ed4`, `0012`–`0013` |
| **Phase 2 (`2.1–2.2`)** | P0 | Email invites, channel archive/topic/kick *(bitfield/overwrites backlog; MPIM in 12.1)* | ✅ | `2e5ecc4`, `009e71b`, `0014`–`0015` |
| **Phase 3 (`3.1–3.3`)** | P0 | Threads (`3.1` anomaly), pins (`3.2`), `@channel`/`@here` (`3.3`) *(`seq`, 5s undo, edit UI backlog)* | ✅ | `99730f3`..`465082c`, `0016`–`0017` |
| **Phase 4 (`4.1–4.2`)** | P0 | Web Push (`4.1`), offline outbox & `?after=` (`4.2`) *(virtual scroll, TipTap, delta-sync backlog)* | ✅ | `58c53c6`, `ef62e4a`, `0018` |
| **Phase 5** | P0 | `STORAGE_DRIVER=local\|s3` (S3/R2), `TRUST_PROXY`, rate limits *(45s push suppression backlog; Prefs/DND in 12.2)* | ✅ | `721290f` |
| **Phase 6 & UI Remap (`R1–R6`)** | P0 | `prod-check.sh`, `smoke-test.ts`, full Tailwind v4 4-zone UI redesign *(generic unfurler, AV/EXIF quarantine backlog)* | ✅ | `614e636`, `29031ba`..`6f8a734` |
| **Phase 7 (`7.1–7.2`)** | P0 | Operators (`in:`, `from:`, `has:`, `before:`/`after:`), `pg_trgm`, ACL pre-filter, search UI | ✅ | `b6469d1`, `0912ec9`, `0019` |
| **Phase 8** | P0 | Google Drive previews (Drive API v3 + OG fallback) *(public app verification & Picker open)* | ✅ | `de43507`, `0020` |
| **Phase 9** | P0 | GDPR data export (`24h`), password-verified account deletion/anonymization, Tier P0 sign-off | ✅ | `924d3a1`, `0021` |
| **Phase 10 (`10.1–10.3`)** | P1 | Categories, announcement/slow mode, custom roles, `@role` mentions, `role_requests` queue *(auto-join/user-groups partial)* | ✅ | `71b2e7d`..`d943199`, `0022`–`0023` |
| **Phase 11 (`11.1–11.3`)** | P1 | Saved items, BullMQ reminders, incoming webhooks engine + UI *(replaces Roadmap P11 scope)* | ✅ | `ebfc5dd`..`f55f970`, `0024`–`0025` |
| **Phase 12 (`12.1–12.3`) [Backfilled from git log]** | P0/P1 | Group DMs / MPIM (`12.1`), channel notification prefs & DND engine (`12.2`), Web UI (`12.3`) | ✅ | `a82944a`, `3ae540c`, `3314e75`, `0026`–`0027` |
| **Phase 12 (Roadmap)** | P1 | Moderation Kit (granular slow mode, channel freeze, message reporting, mod queue; mute/timeout/AutoMod remaining) | 🔄 | Partial |
| **Phase 12 (Roadmap dup)** | P1 | Polls & Scheduled Send (native polls, scheduled messages, reminders) | ✅ | `0035`–`0036` |
| **Google Calendar (`0037`) & Deployment** | P1 | User-level Google Calendar OAuth2, event sync, early reminders, daily digest, settings/banner UI; Deployment: `apps/web` (Vercel) + `apps/api` & `apps/worker` (Railway) + Supabase (Postgres + S3) + Upstash Redis *(currently in-memory shim)* | ✅ | `0037`, `82ab807`, `748eb14` |
| **Phase 13** | P1 | Channel Canvas realtime/UI (`13.2`/`13.3`), keyword highlight alerts (`0038`), work-hour notification schedules & quiet hours, Out-of-Office DM auto-reply & GCal OOO sync | ✅ | `0028`, `0038` |
| **Phase 14** | P1 | Ephemeral & one-time view secret messages (`0039`), cross-channel message forwarding & quote cards, personal security access log & session management, channel briefs (`0039`) | ✅ | `0039` |
| **Path B Hardening** | P0/P1 | Live `features/meetings/` wiring to `0037` GCal APIs, DB `audit_logs` append-only immutability proof (`42501`), 45s desktop-active push suppression engine | ✅ | `audit-logs-immutability.int.test.ts`, `push-suppression.int.test.ts` |
| **Phase 15** | P1 | Workspace Onboarding, Email-Domain Auto-Join (`email_domain_rules`), Invite Allowlist (`invite_allowlist`), Guest Expiry Dates (`0040`) | ✅ | `0040`, `domain-governance.int.test.ts`, `onboarding.int.test.ts` |
| **Phase 16** | P1 | Nightly Admin Analytics (`analytics_daily_rollups`) & Lightweight Workspace Analytics Dashboard | ✅ | `0041`, `analytics.int.test.ts` |
| **Phase 12 Backfill** | P1 | User Timeout / Mute actions with role hierarchy enforcement (`0042`) | ✅ | `0042`, `member-timeout.int.test.ts` |
| **Phase 18** | P2 | Slash Commands, Block Kit interactive message cards & `/mcp` *(Incoming Webhooks shipped in `11.2`)* | ✅ | `0043`, `slash-commands.int.test.ts` |
| **Phase 20** | P3 | Slack & Pumble Workspace Importer | ✅ | `0044`, `workspace-importer.int.test.ts` |
| **GIF Picker** | P1 | Privacy-proxied Giphy/Tenor GIF picker with Valkey cache, curated fallback & composer popover | ✅ | `gif-picker.int.test.ts` |
| **Phase 22** | P3 | AI Summaries ("Catch me up") & Search Synthesis | ✅ | `0045`, `ai-summaries.int.test.ts` |
| **Phase 17 & Remaining P3 (`19`, `21`, `23`)** | P2/P3 | **17:** Visual workflow builder; **19:** Tauri+Flutter+FCM/APNs; **21:** Meilisearch/Centrifugo/Citus/EKM; **23:** File text search | ⬜ | Not started |
| Deferred / On Hold | — | Deferred (`🅿️`) needs explicit permission; On Hold (`⏸️`) needs developer decision first | 🅿️/⏸️ | See tables below |

### Remaining P0 (build next)
*Build order: to be decided by developer. Finish all remaining Tier P0 items below before starting any P1 work.*

| Item | Module | Origin Phase | Status |
|---|---|---|---|
| TOTP 2FA + hashed recovery codes | M1 Identity/Security | Phase 1 | done |
| WebAuthn passkeys | M1 Identity/Security | Phase 1 | done |
| Cloudflare Turnstile | M1 Identity/Security | Phase 1 | done |
| HIBP (k-anonymity) breached-password check | M1 Identity/Security | Phase 1 | done |
| Disposable-email domain blocking | M1 Identity/Security | Phase 1 | done |
| Discord-grade permission bitfield + channel/category overwrites + eviction on permission change | M2 Channels/DMs | Phase 2 | done |
| Per-channel monotonic `seq` + `channel_events` log | M3 Messaging/Reactions | Phase 3 | done (`0029`) |
| 5s undo send | M3 Messaging/Reactions | Phase 3 | done (`undo-send.ts`) |
| Edit history UI (`message_edits` history viewer) | M3 Messaging/Reactions | Phase 3 | done (`MessageList`) |
| TipTap rich composer (`body_blocks JSONB`) | M4 Composer/Feed | Phase 4 | done (Markdown string) |
| Virtualized feed (`@tanstack/react-virtual`) | M4 Composer/Feed | Phase 4 | done |
| Local cache delta-sync | M4 Composer/Feed | Phase 4 | done |
| Mark as unread / jump to first unread / jump to date / Unreads view | M4 Composer/Feed | Phase 4 | done (`WorkspaceShell` / `MessageList`) |
| Generic SSRF-hardened URL unfurler | M6 Files/Unfurls | Phase 6 | done |
| AV scan + EXIF strip + WebP thumbnail quarantine worker | M6 Files/Unfurls | Phase 6 | done |
| 45s desktop-active push suppression | M5 Presence/Notifs | Phase 5 | done (`push-suppression.int.test.ts`) |
| DB `audit_logs` immutability test | M1 / Infra | Phase 1 | done (`audit-logs-immutability.int.test.ts`) |
| GDPR data export + 30-day account deletion | M1 Identity/Lifecycle | Phase 9 | done (`0034`) |
| Google Calendar integration (`0037` OAuth2, sync, reminders) | M8 Integrations | P1 (`0037`) | done |
| Real backend wiring for `features/meetings/` (Migration `0037` live APIs) | M8 Integrations | P1 (`0037`) | done |
| Google public-app verification decision + Google Picker (Open Item 7) | M8 Integrations | Phase 8 | not started |
| OpenTelemetry + Sentry/GlitchTip runtime error tracking | M1 / Infra | Phase 0.6 | done |
| Automated backups with PITR + restore drill | M1 / Infra | Phase 9 | unverified |

---

## 💳 Demo Debt & Architectural Invariants
*Collapsed as proven paid: Email auto-verify (`0012`), password reset (`0013`), audit viewer (`9521ed4`), email invites (`0014`), Group DMs/Prefs/DND (`0026`–`0027`), 2FA/passkeys/Turnstile/HIBP (`0030`–`0031`), Discord bitfield/overwrites (`0033`), `seq`/`channel_events` (`0029`), 5s undo + edit history UI, `@tanstack/react-virtual` + TipTap + delta-sync, AV/EXIF quarantine (`0032`) + generic unfurler, and OTel/Sentry. Remaining invariants & minor shortcuts:*

| Shortcut / Remaining Invariant | Status / Target |
|---|---|
| 45s smart push suppression | Verified (`push-suppression.int.test.ts`) |
| Google Calendar in test-user mode; no public app verification or Drive Picker | Phase 8 / Open Item 7 |
| No automated PITR backups drill | Phase 9 ops verification |
| WS ticket `{userId, sessionId}` (workspace checked at subscribe time, not handshake) | DC-3 design |
| Signup returns 409 on existing email | Phase 1 enumeration hardening |
| `sessions` & `users` have no RLS (account-level token/email lookups, app-filtered) | Minimal `empulz_app` grants |
| Invite links lack email-domain auto-join; private channel member add is direct | Phase 2 / Phase 15 |
| Soft-deleted messages clear body (`''`), return `body: null`, retain `message_edits` | Phase 3+ purge policy |
| Edit & delete (`PATCH`/`DELETE`) allowed in archived channels | Phase 3+ immutability hardening |
| In-memory WS registry; best-effort Pub/Sub catch-up; 60s positive channel-membership cache | `channel_events` replay covers gaps |
| Mention counters not decremented on delete; `POST /read` recompute capped at `100`; `/presence` caps `500` members | Phase 5 scale polish |
| No backfill of `#general` for pre-existing dev workspaces | Demo Cut dev data note |

**Do Not Paint Into a Corner:** Keep UUIDv7 PKs on all tables; `FORCE ROW LEVEL SECURITY`; `client_msg_id` idempotency; dormant thread columns; parameterized `set_config('app.current_workspace_id', $1, true)` (never from client headers/query/body — derive only from verified JWT/session + DB membership check); and single permission seam (`canAccessChannel` / `requireRole`).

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
P1 work starts only after P0 sign-off (developer decision).
1. Channel categories, default/auto-join channels, announcement channels, slow mode, user groups via roles, **role requests**
2. Moderation kit: report message, mute, timeout, ban/kick, word filters, invite/link spam rules
3. Native polls (anonymous option, closes at deadline), saved items, reminders, scheduled send
4. *(mid-P1)* Keyword highlight alerts, notification schedules (work hours), **out-of-office auto-reply** (syncs with status emoji + Google Calendar)
5. Ephemeral/self-destructing messages + one-time-view secrets, personal access log, message forwarding + shared-message cards, channel brief
6. Onboarding flows + events, email-domain auto-join, invite allowlist, guest expiry dates
7. *(end of P1)* Simple admin analytics
8. Channel Canvas (markdown-lite, versioned) — approved by developer
9. GIF Picker (Tenor/Giphy with privacy proxy) — moved from Deferred to Approved (Post-Build High-Impact Queue)

### P2
- Visual workflow builder (starts P2; e.g. join → welcome DM → assign role)
- Bots/webhooks/Block Kit/MCP carried from v1 (confirm first)

### P3
- Tauri desktop + Flutter mobile, push delivery
- Import from Slack and Pumble only
- Scale path (Meilisearch/Typesense, Centrifugo, partitioning, EKM)
- AI summaries + AI/semantic search
- File content search (PDF/DOCX/TXT; OCR optional) — *"do I really need this?"*

## 🅿️ DEFERRED (Approved Idea, Parked — **Explicit Permission Required Before Any Work**)

> AI agents: do **not** build, scaffold, or "prepare" these. Ask the developer first. Each stays at the very end of the roadmap, after everything else.

| # | Item | Notes |
|---|---|---|
| 1 | **Threads** (drawer UI, reply UX, thread inbox, follow/unfollow) | The `messages` table keeps dormant columns `parent_message_id`, `reply_count`, `latest_reply_at` from v1 so no later migration is needed. **No thread API or UI until permission.** Zone 4 drawer is still built for other content (details, profile, search results). |
| 2 | **Custom emoji** for reactions | Only Unicode emoji until permission |
| 3 | **Notification load score** | Show users channels joined vs actually read; suggest muting/leaving; suggest archiving dead channels |
| 4 | **Ping etiquette hints** | Gentle warning when someone's `@channel`/`@here`/`@everyone` use is very high. **Admins/owners/top leaders exempt.** Cap set very high. *(Assumption: "channel usage" = broadcast ping usage; confirm when starting.)* |
| 5 | **Read-only external share links** | Share content with outsiders via expiring link, no guest seat |
| 6 | **Catch-me-up digest** | One ACL-safe digest per channel after vacation/DND instead of hundreds of unreads. Rule-based version cheap; AI version pairs with P3 AI work (scheduled in Post-Build High-Impact Queue under Phase 22) |
| 7 | **Expert finder** | Absolute last item of the whole roadmap |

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
~~Docs / Lists~~
~~Meeting recording, public app marketplace~~
~~Message read receipts per message~~ *(was in v1 P2; not carried — confirm if wanted)*

---

## 🧩 Domain Model, UI Shell & Specs

- **Domain Model:** Workspace (`workspace_id` hard RLS boundary); Unified `channels` (`public|private|dm|mpim`); Discord roles (`bigint` bitfield, hierarchy, overwrites); Persistent `messages` (`user|system`, dormant thread cols until permitted); HTTP POST -> Postgres -> Valkey Pub/Sub -> WS push (never broadcast unpersisted messages).
- **UI/UX 4-Zone Architecture:**
  - **Zone 1 Rail (~64px):** workspace switcher, create/join, avatar + status menu.
  - **Zone 2 Sidebar (240–280px):** Unreads, Mentions & Activity, collapsible categories, channels (bold=unread, red pill=mentions), DMs w/ presence dots.
  - **Zone 3 Main Viewport:** header (name, topic, pins, members, `Cmd+K`), virtualized feed (dividers, grouping, Markdown/code, unfurls, reactions, `(edited)`/`Forwarded`), rich composer (TipTap, mentions, slash menu, emoji picker, upload, typing strip, undo toast).
  - **Zone 4 Context Drawer (360–420px):** channel details/members/files, user profile card, search results (without unmounting feed). Light/dark, keyboard nav, focus rings, `prefers-reduced-motion`.
- **Roles & Permissions Spec (P0 / Phase 2):** Tables `roles`, `member_roles`, `channel_permission_overwrites` (`channel|category`). Bitfield (`bigint`): View Channel, Send Messages, Send in Announcement Channels, Read History, Add Reactions, Attach Files, Embed Links, Mention `@here`/`@channel`, Mention `@everyone`, Mention Roles, Manage Messages/Channels/Roles/Members, Kick, Ban, Timeout, Create Invites, Create Polls, Manage Webhooks, View Audit Log, Manage Workspace, **Administrator** (bypasses all). Rules: `@everyone` base; **Owner** immutable/transferable (delete/transfer/export); `position` hierarchy restricts create/edit/assign/grant to strictly below caller; **Moderator** template; **Guests** restricted single/multi channels, no dangerous perms; Overwrite order: Admin/Owner -> `@everyone` -> OR roles -> category overwrites (`@everyone`->roles->member) -> channel overwrites (`@everyone`->roles->member, explicit member wins). Valkey permission cache `(workspace_id, user_id, channel_id)` keyed by `permissions_version`; bump + `ctrl` WS eviction + search-ACL invalidation + audit log on changes. **Role requests (P1):** `role_requests` mod queue.
- **Broadcast Mentions Spec (P0 / Phase 3):** `@here` (online & non-DND channel members), `@channel` (channel members), `@everyone` (workspace except guests), `@role-name` (`MENTION_ROLES` or mentionable). Requires `MENTION_HERE_CHANNEL` / `MENTION_EVERYONE` / `MENTION_ROLES`; confirm dialog above workspace threshold (default 50); `~3/10m` per-user limit; per-channel suppress; **DND always respected**; `mention_flags` on message + BullMQ worker fan-out; announcement overwrites can restrict.
- **Integration Notes (P0, Phase 8):** GitHub (issue/PR/commit unfurls, optional repo feed, AES-256-GCM); Google Calendar (availability/status, test-user mode vs Google public verification); Google Drive (**link cards + Google Picker** limited scope, avoid restricted full-Drive scope); all `oauth_connections` encrypted, revocable, audit-logged. Excluded: Jira, Linear, GitLab, Figma.

## 🧱 Module Scope & Engineering Playbook
- **M1 Identity/Security:** D (Argon2id, JWT 15m, rotating `HttpOnly` refresh cookie, `sessions`, Valkey rate limit, dev auto-verify only, WS 30s `GETDEL`, display-name/initials avatar, workspace CRUD/invite/member list, Owner/Admin/Member seam, audit logs, Zod strict), P0 (verify/reset/2FA/recovery/passkeys/Turnstile/HIBP/disposable-email/custom roles/multi-layer limits/active sessions+revoke/audit hardening/export+delete), P1 (domain auto-join, allowlist, guest expiry, access log), P3/On Hold (OAuth social login Google/GitHub undecided, SSO/SCIM).
- **M2 Channels/DMs:** D (`public`/`private`/`dm` via `dm_hash`, create/archive/topic/join/leave/evict/system msg), P0 (overwrites, `mpim`, pins, invites, perm eviction), P1 (categories, auto-join, announcement, slow mode, channel brief).
- **M3 Messaging/Reactions:** D (persist-first, UUIDv7, `client_msg_id`, WS fan-out, optimistic sending/sent/failed+retry, edit/soft-delete/reactions/`@user`, jittered backoff + 15s ping/pong, `after=last_id`+refetch, write limit), P0 (`seq`+`channel_events`, 5s undo, `message_edits`/`message_versions`, broadcasts/role mentions, full system msgs), P1 (forwarding/cards, ephemeral/one-time, scheduled, saved, reminders, polls), Deferred (threads, custom emoji, GIF).
- **M4 Composer/Feed:** D (unread bold+pill no `COUNT(*)`, mark read, AST markdown, emoji picker, textarea, dividers/grouping, load older, a11y), P0 (TipTap `body_blocks`+`plain_text`, `@`/`#`/`/` autocomplete, code blocks, `@tanstack/react-virtual`, delta-sync cache, `Cmd+K`, full a11y).
- **M5 Presence/Notifs:** D (Valkey ZSET dots, `1 emit/3s` typing), P0 (DND, prefs, 45s push suppression, fan-out), P1 (keywords, schedules, OOO), P3 (VAPID, FCM, APNs); no notification emails.
- **M6 Files/Unfurls:** D (`api.github.com` allowlist), P0 (SSRF unfurler, direct-to-R2 presigned PUT `quarantine/`, quotas, magic-byte/AV/EXIF/WebP->`ready/`, signed downloads).
- **M7 Search:** D (FTS stretch), P0 (`Cmd+K` global operators, FTS+`pg_trgm`, ACL pre-filter), P3 (Meilisearch, file-content, AI; no ephemeral).
- **M8 Integrations:** D (GitHub OAuth/unfurls, GCal `freeBusy` "In a meeting"), P0 (Drive Picker/cards, GH repo feed, GCal OOO/verification).
- **M9 Governance (P1):** Moderation kit, polls, onboarding, workspace events, role requests, categories.
- **M10 Automation (P2):** Visual workflow builder; bots/webhooks/Block Kit/MCP (confirm).

| Engineering Challenge | Mandatory Mitigation |
|---|---|
| **Thundering Herd** | Lazy bootstrap, Valkey cache, jittered exponential backoff `1s–30s` (+0–50% jitter) |
| **Zombie Sockets** | App `ping`/`pong` every 15s; 2 missed pongs -> force reconnect |
| **Duplicate Messages / Clock Skew** | Server **UUIDv7** + client `client_msg_id` (`UNIQUE(channel_id, client_msg_id)`) |
| **Offline Sync (New Messages)** | Client stores `last_seen_id`; reconnect -> `GET /channels/:id/messages?after=` |
| **Offline Sync (Edits/Deletes/Reactions/Members)** | Monotonic per-channel `seq` + `channel_events` (30d retention), `UPDATE channels SET last_seq = last_seq + 1`; gap > retention -> full refetch |
| **Stale Permissions** | `permissions_version` bump + Valkey revoke control channel + WS unsubscribe + search-ACL invalidation |
| **O(N²) Presence Explosion** | Ephemeral Valkey ZSET per user + viewport-based subscriptions; 0 SQL writes |
| **Slow Pagination / Scroll Jump** | Keyset pagination `(channel_id, id DESC)` (no `OFFSET`); `@tanstack/react-virtual` + `useLayoutEffect` |
| **Notification Fatigue** | Delay & Verify: 45s BullMQ delay, drop push if already read |
| **Broadcast Mention Storms** | Flag-on-message (`mention_flags`) + worker fan-out + confirm dialog + per-user rate limit |
| **Media Egress Exhaustion** | Direct-to-R2 presigned PUT + async worker (no Node proxying) |
| **Private Search Leakage** | Hard pre-filter ACL with cached authorized `channel_ids` |
| **Ephemeral / One-Time Leaks** | Excluded from search, forward, cache, unfurl, notification previews; worker-purged; no screenshot promises |
| **Signup Abuse / Credential Stuffing** | Turnstile + disposable-email blocklist + HIBP k-anonymity + auth rate limits |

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

## 🛠️ Tech Stack & Banned Patterns

| Layer | Locked Choice (2026) |
|---|---|
| **Runtime / Monorepo** | Node.js 24 LTS (`.nvmrc` + `engines`), pnpm workspaces (`apps/web`, `apps/api`, `apps/worker`, `packages/shared`) |
| **Frontend** | React 19 + TypeScript + Vite, Tailwind CSS v4 (`@theme`), Radix/shadcn + `lucide-react`, Zustand, TanStack Query, `@tanstack/react-virtual`, TipTap |
| **Backend / Realtime** | Fastify 5 + TS + `ws` + Valkey Pub/Sub (Centrifugo at P3 scale), Zod 4 |
| **DB / Cache / Queue** | PostgreSQL 18 + Drizzle ORM + PgBouncer (`uuidv7()`, RLS, JSONB, GIN FTS, `pg_trgm`); Valkey + BullMQ |
| **Storage / Search / Auth** | Cloudflare R2 (`STORAGE_DRIVER=local\|s3`, `.storage/` dev); FTS + `pg_trgm` (-> Meilisearch P3); `argon2`, `otplib`, `@simplewebauthn/server`+`/browser`, Turnstile, HIBP |
| **Email / Ops / Local** | Mailpit (dev SMTP `1025`/`8025`), Nodemailer / prod TBD; `pino`, OpenTelemetry, Sentry/GlitchTip, WAL-G/pgBackRest PITR; Docker Compose (`5433` Postgres, `6380` Valkey) |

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

## 🗄️ Architecture, Database Schema & Setup
- **Write & Realtime Flow:** Client HTTPS REST (`/api/v1/*`) + presigned R2/local PUT -> Fastify pipeline -> Postgres persist (`UUIDv7`, `client_msg_id`) -> Audit log + Valkey Pub/Sub -> `ws` Gateway fan-out (`ctrl:membership`, `ctrl:session`, `ctrl:user`); BullMQ (`apps/worker`) runs unfurls, GCal sync, email delivery, push, exports, scheduled reminders.
- **P0 Core & v2 Tables (1–27):** `workspaces`, `users`, `sessions`, `workspace_members`, `channels` (`public|private|dm|mpim`, `dm_hash`, `category_id`, `is_announcement`, `slow_mode_seconds`, `is_group_dm`), `channel_members`, `messages` (dormant `parent_message_id`/`reply_count`/`latest_reply_at`; P1 cols), `message_reactions`, `files`/`attachments`, `link_unfurls` (`generic|github|gdrive`), `notifications`/`push_subscriptions`, `audit_logs` (append-only), `roles`, `member_roles`, `channel_permission_overwrites`, `pins`, `invites`/`workspace_invites`, `message_edits`, `channel_events`, `user_settings`, `mentions`/`message_mentions`, `email_verification_tokens`, `password_reset_tokens`, `mfa_totp`, `mfa_recovery_codes`, `passkey_credentials`, `oauth_connections`, `data_export_jobs`/`account_deletion_requests`.
- **P1+ Tables (awareness + shipped `0022–0028`):** `channel_categories`, `role_requests`, `saved_messages` (`0024`), `message_reminders` (`0024`), `incoming_webhooks` (`0025`), `channel_notification_preferences` (`0027`), `channel_canvases`/`canvas_versions` (`0028`), plus planned `reports`, `moderation_actions`, `automod_rules`, `polls`, `poll_options`, `poll_votes`, `scheduled_messages`, `keyword_alerts`, `notification_schedules`, `out_of_office`, `onboarding_flows`, `workspace_events`, `email_domain_rules`, `invite_allowlist`, `channel_briefs`, `analytics_daily_rollups`, `workflows`, `workflow_runs`.
- **Mandatory Indexes:**
```sql
CREATE INDEX idx_messages_channel_feed ON messages (channel_id, id DESC) WHERE deleted_at IS NULL;
-- (channel_id, seq) is PK of channel_events
CREATE INDEX idx_messages_fts ON messages USING GIN (search_tsv);
CREATE INDEX idx_messages_trgm ON messages USING GIN (plain_text gin_trgm_ops);
CREATE INDEX idx_audit_workspace_time ON audit_logs (workspace_id, id DESC);
CREATE INDEX idx_audit_target ON audit_logs (target_type, target_id, id DESC);
CREATE INDEX idx_audit_actor ON audit_logs (actor_id, id DESC);
CREATE INDEX idx_member_roles_user ON member_roles (workspace_id, user_id);
CREATE INDEX idx_overwrites_target ON channel_permission_overwrites (target_type, target_id);
```
- **Sharding Ladder:** `0→100K` (primary + read replica + PgBouncer + strict RLS) -> `100K→2M` (`messages` partitions by `workspace_id`/`created_at`) -> Enterprise (Citus by `workspace_id`).
- **Setup & Env:** `nvm use && pnpm install && docker compose up -d && pnpm db:migrate && pnpm db:seed:demo && pnpm ci:local` (`check`, `test:integration`, `build`, `demo:verify`, `test:smoke`). Key envs: `DATABASE_URL`, `DATABASE_MIGRATION_URL`, `VALKEY_URL`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `APP_ENCRYPTION_KEY`, `WEB_ORIGIN`, `STORAGE_DRIVER`, `S3_*`, `TRUST_PROXY`, `SMTP_*`/`EMAIL_FROM`, `GITHUB_*`, `GOOGLE_*`, `TURNSTILE_*`, `WEBAUTHN_*`, `SENTRY_DSN`, `VITE_API_URL`/`VITE_WS_URL`.

---

## 📝 Session Log & Open Items
*Current Phase: Phase 18 (Slash Commands, Block Kit Interactive Message Cards & /mcp). Next Phase: Phase 20 (Slack/Pumble Import) -> Post-Build High-Impact Queue (GIF Picker -> Phase 22 AI Summaries & Semantic Search).*
- **Foundation, Demo Cut & P0 (`0.1–9`, `DC-1..S4b`, `R1–R6`):** Core auth/RLS (`0000`–`0003`), workspaces/channels/DMs (`0004`–`0005`), messaging/WS/unread/GitHub/GCal/FTS/uploads (`0006`–`0011`), CI + OpenAPI `/docs`, email verify/reset/sessions/audit (`0012`–`0013`), invites & lifecycle (`0014`–`0015`), threads (`0016` anomaly), pins/mentions/push/outbox (`0017`–`0018`), S3/R2 & rate limits, 4-zone Tailwind v4 UI (`29031ba`..`6f8a734`), search operators + `pg_trgm` (`0019`), Drive previews (`0020`), GDPR export/delete (`0021`), plus P0 gaps `0029`–`0034` (`seq`/`channel_events`, TOTP 2FA, passkeys, media quarantine, Discord-grade permissions, data exports/deletion).
- **P1 Shipped (`10–12`, `13.1/13.1b`, `0035`–`0037`):** Categories, roles/requests (`0022`–`0023`), saved items/reminders & webhooks (`0024`–`0025`), Group DMs/Prefs/DND (`0026`–`0027`), Channel Canvas backend (`0028`, `13.2`/`13.3` gated on P0), Polls & Scheduled Send (`0035`–`0036`), Google Calendar sync (`0037`), and Login Demo (`f202054`, `e27da2c`, flag-gated `LOGIN_DEMO_ENABLED`).
- **Deploy & Bugfix Pass (Thu Dec 3 2026 — `d680f7b`, `a267d3a`, `82ab807`, `748eb14`, `b40e462`):**
  - Excluded tests from API Docker build (`apps/api/tsconfig.build.json`, `Dockerfile.api`, `apps/api/package.json`) and fixed `web-push` ESM import (`apps/worker/src/push-worker.ts`).
  - Migrated deploy manifests from Fly.io to Railway (`railway.api.json`, `railway.worker.json`); added `PinnedMeetingDrawer`, GCal sound/silent toggle (`google-calendar-settings.tsx`), and `.agents/skills/gravitas`.
  - Fixed `apps/api/src/db/migrate-prod.ts` (`uuidv7()` SQL polyfill + `empulz_app` role auto-creation on fresh Supabase DBs), updated `railway.api.json` start command, and added `serializeLogData()` in `apps/worker/src/index.ts`.
- **Redis Bypass & Meeting Banner Port (Fri Dec 4 2026 — `a8546ac`):**
  - **In-memory Valkey shim:** Added `createMemoryValkeyClient()` (`apps/api/src/realtime/memory-valkey.ts`), switched `apps/api/src/server.ts` to it, disabled BullMQ dispatchers in `apps/api/src/app.ts` and all 14 BullMQ workers/crons in `apps/worker/src/index.ts` (idle keepalive + `SIGTERM`/`SIGINT`), and made `VALKEY_URL` optional in `packages/shared/src/env/schema.ts`. Verified via `pnpm format && pnpm check` + `tsx` smoke tests.
  - **Upcoming Meeting UI (`apps/web`):** Ported `apps/web/src/features/meetings/` (`MeetingBanner`, `SnoozeMenu`, `MeetingChannelHeader`, `PreviewTools`, `useUpcomingMeeting`, `meetingService`, `meetingTypes`, `meetingConfig`), wired `PreviewTools` (`routes.tsx`), `Meetings` section + `Google Meet` row + red unread badge (`channel-sidebar.tsx`), `/w/:workspaceId/c/google-meet` route (`workspace-shell.tsx`), single shared `<MeetingBanner />` mount replacing `<PinnedMeetingDrawer />` mount (`channel-area.tsx`, keeping `pinned-meeting-drawer.tsx` & `calendar-api.ts` intact), theme-token styles (`index.css`), and 5 tests (`meeting-banner-feature.test.tsx`). Verified independent (`58` test files / `183` tests, `typecheck`, `vite build`, ESLint `0` errors). *(Future backend `TODO`s in `meetingService.ts` & `useUpcomingMeeting.ts`.)*
  - **Offline/Reconnecting Banner Hidden for Demo:** Guarded `offline-reconnect-banner` in `apps/web/src/views/workspace-shell.tsx` with `import.meta.env.MODE === "test"` so it stays hidden in dev/demo builds while preserving `offline-sync.test.tsx` coverage. **Must unhide before final build.**
  - **Responsive Optimization Pass (UI-only):** Responsive optimization pass for phone/tablet/laptop (UI-only, no features changed).
- **Higher-Ups Demo Delivery & Responsive UI Finalization (Sun Dec 6 2026):**
  - *Current Phase:* `P0 Verification & P1 Resumption (Full Production Build)` | *Next Phase:* `Verify 45s desktop push suppression, Audit log immutability proof, and connect Meeting Banner to Migration 0037 live APIs`.
  - Successfully presented live 5-minute enterprise walkthrough (2x2 Persona switcher, 5s Undo Send, Google Calendar pinned drawer, Discord-grade RBAC, Channel freeze & slow mode, system health `/health/readyz`).
  - Responsive 4-Zone shell pass completed for Mobile (`<640px`), Tablet (`640–1023px`), and Desktop (`≥1024px`) with dynamic viewport (`100dvh`), safe-area insets, and overlay drawers (plus light-mode workspace rail token alignment, Login Demo poll support, and Google Calendar OAuth env/error-redirect fixes).
  - Project focus has shifted from Demo Cut presentation to Core Production Hardening & P1 feature delivery.
- **Developer Roadmap Decision & Milestone Alignment (Sun Dec 6 2026):**
  - *Current Phase:* `P1 Resumption (Phase 15: Onboarding, Domain Auto-Join, Allowlist & Guest Expiry)` | *Next Phase:* `Phase 16 (Admin Analytics) -> Phase 12 (Timeout/Mute) -> Phase 18 (Slash Commands/Block Kit) -> Phase 20 (Slack/Pumble Import)`.
  - Locked the remaining execution queue: Phase 15 (`0040`) → Phase 16 → Phase 12 Timeout/Mute backfill → Phase 18 (Slash Commands, Block Kit & `/mcp`) → Phase 20 (Slack & Pumble Importer).
  - Promoted **GIF Picker (Tenor/Giphy with privacy proxy)** from Deferred (`🅿️`) to Approved in the Post-Build High-Impact Queue alongside Phase 22 (AI Summaries "Catch me up" & Semantic Search).
  - Locked Pre-Production Operational Queue: unhide `offline-reconnect-banner`, Sentry live error logging verification, DB PITR backup & restore drill, Google OAuth public app verification, and structured Git unfreeze with atomic commits.
- **Phase 15 Governance & Onboarding Complete (Mon Dec 7 2026):**
  - *Current Phase:* `Phase 16 (Admin Analytics)` | *Next Phase:* `Phase 12 (Timeout/Mute) -> Phase 18 (Slash Commands/Block Kit) -> Phase 20 (Slack/Pumble Import)`.
  - Shipped Migration `0040_phase15_governance_and_onboarding.sql` (41 total migrations `0000`–`0040`), `email_domain_rules` auto-join engine, `invite_allowlist` enforcement (`403 INVITE_EMAIL_NOT_ALLOWLISTED`), `guest_expires_at` + hourly `guest-expiry-worker.ts`, governance & onboarding REST endpoints, Web UI (`DomainRulesCard`, `InviteAllowlistCard`, guest expiry badge/picker, `OnboardingChecklistCard`), and integration tests (`domain-governance.int.test.ts`, `onboarding.int.test.ts`). Verified via full monorepo suite (`63/63` integration files, `261/261` tests).
- **Phase 16 Admin Analytics Complete (Mon Dec 7 2026):**
  - *Current Phase:* `Phase 12 Backfill (User Timeout / Mute)` | *Next Phase:* `Phase 18 (Slash Commands/Block Kit) -> Phase 20 (Slack/Pumble Import)`.
  - Shipped Migration `0041_phase16_admin_analytics.sql` (42 total migrations `0000`–`0041`), `analytics_daily_rollups` + `compute_daily_analytics_rollup()`, `rollup-service.ts`, nightly `analytics-worker.ts` (`0 1 * * *`), `GET /analytics/overview` & `POST /analytics/refresh`, `AnalyticsDashboard` UI tab, and `analytics.int.test.ts` (`64/64` integration files, `264/264` tests).
- **Phase 12 Backfill: User Timeout / Mute Complete (Mon Dec 7 2026):**
  - *Current Phase:* `Phase 18 (Slash Commands, Block Kit & /mcp)` | *Next Phase:* `Phase 20 (Slack/Pumble Import)`.
  - Shipped Migration `0042_phase12_user_timeout.sql` (43 total migrations `0000`–`0042`), `TIMEOUT_MEMBERS` permission bit, `POST /members/:memberId/timeout` & `GET /moderation/history` with role hierarchy (`403 ROLE_HIERARCHY_VIOLATION`), `403 USER_IS_TIMED_OUT` guards on messages/reactions/uploads, `TimeoutMemberModal`, timed-out composer banner, and `member-timeout.int.test.ts` (`65/65` integration files, `268/268` tests).

### Open Items (Need Developer Input)
1. **Ping etiquette hints** — confirm heavy `@channel/@here/@everyone` threshold when Deferred item #5 starts.
2. **Phase 18 (Slash commands, Block Kit, `/mcp`)** — confirm scope (incoming webhooks shipped in `11.2`).
3. **Transactional email provider** — choose prod provider (Mailpit + Nodemailer SMTP in dev/CI).
4. **Social login (Google/GitHub sign-in)** — unscheduled; **Workspace "require 2FA"** — optional P1 candidate.
5. **EKM / envelope encryption (P3)** & **per-message read receipts** — confirm status.
6. **Google verification (Open Item 7)** — test-user mode vs public-app verification + Drive Picker; **GCal scope** (`calendar.freebusy` vs `calendar.events.readonly`).
*(Resolved in prior phases: account deletion anonymizes, `.storage/` + S3 presigned uploads, nullable `audit_logs.workspace_id` with dual RLS.)*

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
| Canonical Profile Route | `/api/v1/me` (`GET` and `PATCH`), not `/api/v1/auth/me` | Single canonical user profile route used by `apps/web` and `apps/api` |
| RLS Tenant Context | **Two GUCs (`app.current_workspace_id`, `app.current_user_id`) via parameterized `set_config(is_local=true)`; `FORCE RLS`** | Core multi-tenant security architecture |
| Account-level Audit Logs & Sessions | **`audit_logs.workspace_id` nullable with dual RLS; `sessions` is account-level** | Tenant isolation for workspace logs, user isolation for auth logs |
| Execution Order (Dec 2026) | **Complete all remaining P0 gaps before further P1 work.** | Prevents P1 scope drift before core P0 ops/verification gaps close |
| Channel Canvas Approval | **Approved P1 (`0028`, markdown-lite, max 100k chars, no DMs). `13.2`/`13.3` after P0.** | Backend (`13.1`/`13.1b`) retained; UI deferred until P0 sign-off |
| Repo, Push & Author Policy | **Public GitHub `origin` (`Tauqeer7Khan/Empulz-Chat`), auto-push hook, no force push, keep `tauquir061@gmail.com`** | Developer decisions (1 Dec 2026) |
| Reference Folders Policy | **`ui-ux-example/` deleted; `implement-meeting-reminder-banner/` is reference-only and never imported** | Keeps repo build independent of prototype folders |
| Login Demo Policy | **Removable, flag-gated (`LOGIN_DEMO_ENABLED`, default `false`), single Owner Test Login ("Test Login"), no known passwords** | Isolated test login without weakening production auth |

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
16. **Push only to origin (`https://github.com/Tauqeer7Khan/Empulz-Chat`, public).** A post-commit hook auto-pushes after each commit. Never force push, never push to other remotes, never push tags, never put tokens in URLs.
17. **Demo Cut shortcuts must be recorded in the Demo Debt table.** Security non-negotiables still apply in the Demo Cut: RLS, Argon2id, Zod, Origin check, WS ticket, encrypted OAuth tokens, no raw HTML rendering, no OFFSET on messages.
18. **Commit messages:** one short lowercase line, plain words, max ~60 chars, say what changed. No emojis, no feat(scope) templates, no Co-authored-by or any AI-tool mention. Author stays the git config user.

## ✅ Verification & Security Checklist
**P0 Remaining / Unverified Proofs:**
- [ ] **Unhide `offline-reconnect-banner` in `apps/web/src/views/workspace-shell.tsx` before final build** *(temporarily hidden for demo via `import.meta.env.MODE === "test"` guard)*
- [x] 45s active-desktop push suppression verification (`apps/api/src/tests/push-suppression.int.test.ts`)
- [x] DB `audit_logs` immutability test (`apps/api/src/tests/audit-logs-immutability.int.test.ts`)
- [x] Meetings feature (`apps/web/src/features/meetings/`) wired to live Migration `0037` Google Calendar APIs
- [x] Full monorepo verification (`pnpm format`, `pnpm check`, `pnpm test:integration` — 65/65 files & 268/268 tests, `pnpm build`, `pnpm test:smoke`)
- [ ] Sentry live error logging verification
- [ ] Database PITR backup & restore drill
- [ ] Google OAuth public app verification (+ Drive Picker decision)
- [ ] Structured Git unfreeze & clean atomic commits creation

**P1 Additions:**
- [ ] Moderation hierarchy enforcement; one-time message purge + index/notif exclusion; broadcast confirm + rate limit; anonymous polls leak zero voter IDs

### Removal checklist (delete before final production)
- Delete isolated folders: `apps/api/src/login-demo/` (`personas.ts`, `routes.ts`, `guard.ts`, `png-diagram.ts`, `seed.ts`, `reset.ts`) and `apps/web/src/login-demo/` (`api.ts`, `LoginDemoPanel.tsx`, `LoginDemoPanel.test.tsx`)
- Find all minimal shared touch points with `git grep "LOGIN-DEMO"` and remove them
- Remove env flags `LOGIN_DEMO_ENABLED` and `LOGIN_DEMO_ALLOW_PRODUCTION` from `packages/shared/src/env/schema.ts`, `packages/shared/src/env/schema.test.ts`, and `.env.example`
- Remove `app.ts` registration & config guard lines marked `LOGIN-DEMO (removable)`
- Remove `"auth.login_demo"` from `apps/api/src/auth/audit.ts` (marked `LOGIN-DEMO (removable)`)
- Remove blocked-action guard `preHandler` & import lines marked `LOGIN-DEMO (removable)` in `apps/api/src/auth/routes.ts`, `apps/api/src/workspaces/routes.ts`, `apps/api/src/integrations/github-routes.ts`, and `apps/api/src/integrations/google-routes.ts`
- Remove `<LoginDemoPanel />` import & JSX lines in `apps/web/src/views/login-view.tsx` and the `vi.mock` block in `apps/web/src/tests/auth-flow.test.tsx` (all marked `LOGIN-DEMO (removable)`)
- Run `pnpm login-demo:reset` first (deletes demo workspaces, demo `.storage/` files, and all sessions of `@empulz-demo.invalid` users), then remove `login-demo:seed` and `login-demo:reset` scripts from `package.json` and `apps/api/package.json`
- Remove Login Demo tests (`apps/api/src/tests/login-demo.int.test.ts`, `apps/api/src/tests/login-demo-seed.int.test.ts`, `apps/api/src/tests/login-demo-guard.int.test.ts`, and `apps/web/src/login-demo/LoginDemoPanel.test.tsx`)

## 📅 Google Calendar Integration — COMPLETE
- **Status:** ✅ **COMPLETE** (Migration `0037_google_calendar_integrations.sql`, 38 total migrations `0000`–`0037`)
- **Capabilities:** Encrypted OAuth2 refresh/access token storage (`AES-256-GCM`), incremental Google Calendar v3 event sync, conference link extraction (Meet/Zoom/Teams), BullMQ early meeting reminders (`calendar_early_reminders`) with configurable lead time & sound/silent toggle, daily schedule digest DMs (`calendar_daily_digest`), Settings UI, and collapsible `PinnedMeetingDrawer` (`apps/web/src/components/workspace/pinned-meeting-drawer.tsx`) with Join/Mute/Remind 5m Before actions, Web Audio chime (`playMeetingChime`), and 10-minute auto-dismissal *(currently unmounted in `ChannelArea` in favor of `MeetingBanner` for easy revert; `pinned-meeting-drawer.tsx` and `calendar-api.ts` remain intact)*.

## 🚀 Deployment Architecture Guide (Vercel + Railway + Supabase + Upstash)

### Architecture Topology
- **Frontend (`apps/web`):** Deployed on **Vercel** as a static Vite SPA (`apps/web/vercel.json` rewrites all routes to `/index.html`).
- **API & WebSocket Server (`empulz-api`):** Deployed on **Railway** (`railway.api.json` + `Dockerfile.api`) binding `0.0.0.0:${PORT:-3000}`, with `/health/readyz` healthcheck, `COOKIE_CROSS_DOMAIN=true`, and `TRUST_PROXY=true` (default in production).
- **Background Worker (`empulz-worker`):** Deployed on **Railway** (`railway.worker.json` + `Dockerfile.worker`) with no public HTTP ports, running BullMQ processors with low-overhead polling (`drainDelay: 5` seconds, `stalledInterval: 60000` ms).
- **PostgreSQL & Object Storage:** **Supabase** PostgreSQL (Pooler for `DATABASE_URL`, Direct Port 5432 / Session mode for `DATABASE_MIGRATION_URL`) + **Supabase Storage S3** (`https://<project-ref>.supabase.co/storage/v1/s3`, `forcePathStyle: true`).
- **Redis / Valkey & Queues:** **Upstash Redis** (`rediss://...` with automatic `tls: { rejectUnauthorized: false }` in `packages/shared/src/redis.ts`). *(Temporarily bypassed in runtime via `createMemoryValkeyClient()` in `apps/api/src/realtime/memory-valkey.ts` and idle worker mode in `apps/worker/src/index.ts` after Upstash free-tier 500k request limit was reached.)*

### Deployment Steps (Railway + Vercel)
1. **Database Migrations:** Run `pnpm --filter @empulz/api db:migrate:prod` with `DATABASE_MIGRATION_URL` pointing to Supabase direct/session PostgreSQL (automatically runs in `Dockerfile.api` startup when `DATABASE_MIGRATION_URL` is set).
2. **Backend on Railway (`empulz-api` & `empulz-worker`):**
   - Create two Railway services from the GitHub repo:
     - `empulz-api` using `railway.api.json` (`Dockerfile.api`, `/health/readyz` probe).
     - `empulz-worker` using `railway.worker.json` (`Dockerfile.worker`, no public domain/port).
   - Set shared/service environment variables in Railway Variables tab (`NODE_ENV=production`, `DATABASE_URL`, `DATABASE_MIGRATION_URL`, `VALKEY_URL`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `APP_ENCRYPTION_KEY`, `WEB_ORIGIN`, `CORS_ORIGIN`, `COOKIE_CROSS_DOMAIN=true`, `TRUST_PROXY=true`, `STORAGE_DRIVER=s3`, `S3_*`, `GOOGLE_*`).
3. **Frontend on Vercel:**
   - Root Directory: `apps/web`, Build Command: `pnpm build`, Output Directory: `dist`.
   - Set `VITE_API_URL=https://<your-api-service>.up.railway.app/api/v1` and `VITE_WS_URL=wss://<your-api-service>.up.railway.app/api/ws`.

### Key Environment Variables

| Service | Variable | Purpose |
|---|---|---|
| API | `HOST`, `PORT`, `TRUST_PROXY` | Dynamic Railway port (`PORT`, default `3000` in prod), `0.0.0.0` bind, `TRUST_PROXY=true` in prod |
| API | `CORS_ORIGIN` | Comma-separated allowed origins (supports wildcards e.g. `https://*.vercel.app`) |
| API | `COOKIE_CROSS_DOMAIN` | `true` sets `SameSite=None; Secure` on refresh cookies for cross-origin Vercel + Railway |
| API / Worker | `VALKEY_URL` | Upstash `rediss://...` TLS URL (auto-configures `tls: { rejectUnauthorized: false }`) |
| API / Migration | `DATABASE_MIGRATION_URL` | Supabase direct PostgreSQL connection (Port 5432 / session mode) for `db:migrate:prod` |
| API / Worker | `STORAGE_DRIVER`, `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | Supabase S3-compatible storage (`https://<project-ref>.supabase.co/storage/v1/s3`) |
| Web (Vercel) | `VITE_API_URL`, `VITE_WS_URL` | Public Railway API & WebSocket URLs |

## 👤 Author

**Tauqeer Khan**
- [GitHub](https://github.com/Tauqeer7Khan)
