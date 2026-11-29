# 🔌 Empulz Chat Integrations & Environment Setup Guide

> **Audience:** Developer (Local & Production Setup)  
> **Scope:** Complete environment variables, OAuth callback URLs, Web Push VAPID keys, Storage drivers, Email/SMTP, and verification procedures matching `packages/shared/src/env/schema.ts`.

---

## Table of Contents

1. [Architecture Overview & Ports](#1-architecture-overview--ports)
2. [Security Secrets Generation](#2-security-secrets-generation)
3. [Web Push Notifications (VAPID)](#3-web-push-notifications-vapid)
4. [GitHub Integration](#4-github-integration)
5. [Google Calendar & Google Drive Integration](#5-google-calendar--google-drive-integration)
6. [Storage Engine: Local vs S3 / Cloudflare R2](#6-storage-engine-local-vs-s3--cloudflare-r2)
7. [Email & SMTP: Mailpit vs Production](#7-email--smtp-mailpit-vs-production)
8. [Environment Variables Reference (`.env`)](#8-environment-variables-reference-env)
9. [Verification & Pre-Demo Checklist](#9-verification--pre-demo-checklist)

---

## 1. Architecture Overview & Ports

Empulz Chat runs as a TypeScript monorepo with the following local service topology:

| Service                | Port(s)         | Role                                                                                                                               | Config / Source                          |
| ---------------------- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| **Fastify API**        | `4000`          | REST `/api/v1/*`, `/health`, `/ready`, and WebSocket `/ws`                                                                         | `PORT=4000` (`apps/api/src/config.ts`)   |
| **Vite Web UI**        | `5173`          | React SPA; proxies `/api` and `/api/ws` to `http://localhost:4000`                                                                 | `apps/web/vite.config.ts`                |
| **PostgreSQL 18**      | `5433`          | Primary relational DB with RLS (`empulz_app` + migration role)                                                                     | `DATABASE_URL`, `DATABASE_MIGRATION_URL` |
| **Valkey 8.1**         | `6380`          | Redis-compatible pub/sub, rate limiting, presence, BullMQ queues                                                                   | `VALKEY_URL`                             |
| **Mailpit (Dev SMTP)** | `1025` / `8025` | Local SMTP capture (`1025`) & web inbox UI (`http://localhost:8025`)                                                               | `MAILPIT_HOST`, `MAILPIT_SMTP_PORT`      |
| **Background Worker**  | —               | BullMQ consumers (`email_delivery`, `push_notifications`, `github-unfurl`, `gdrive-unfurl`, `google-calendar-sync`, `data_export`) | `apps/worker/src/index.ts`               |

---

## 2. Security Secrets Generation

Before implementing authentication (DC-1) and token encryption (DC-5/DC-6), generate cryptographically secure random secrets using standard OpenSSL tooling.

### 1.1 Secrets to Generate

| Secret               | Purpose                                                                                                | Requirement                                                         | Generation Command        |
| -------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------- | ------------------------- |
| `APP_ENCRYPTION_KEY` | AES-256-GCM encryption of OAuth tokens and secrets stored at rest in PostgreSQL (`oauth_connections`). | Exactly 32 random bytes (256 bits), Base64-encoded (44 characters). | `openssl rand -base64 32` |
| `JWT_ACCESS_SECRET`  | Signing short-lived JWT access tokens (15-minute lifespan).                                            | High-entropy random secret (32+ bytes), Base64-encoded.             | `openssl rand -base64 32` |
| `JWT_REFRESH_SECRET` | Signing rotating refresh tokens stored in HttpOnly cookies.                                            | High-entropy random secret (32+ bytes), Base64-encoded.             | `openssl rand -base64 32` |

### 1.2 Generation Commands

Run each command in your terminal:

```bash
# 1. AES-256-GCM Master Encryption Key (32 bytes Base64)
openssl rand -base64 32

# 2. JWT Access Secret
openssl rand -base64 32

# 3. JWT Refresh Secret
openssl rand -base64 32
```

### 1.3 Security Rules

- **Destination:** Store these values exclusively in your local `.env` file at the repository root.
- **Never Commit:** `.env` is git-ignored. Never stage, commit, or share these values.
- **Production Note:** In a production environment, `APP_ENCRYPTION_KEY` would be managed by a Key Management Service (AWS KMS, Google Cloud KMS, or HashiCorp Vault) rather than a static environment variable.

---

## 3. Web Push Notifications (VAPID)

Browser offline push notifications use Web Push VAPID keys. In development (`NODE_ENV !== "production"`), built-in dev fallback VAPID keys are used if unset; in production (`NODE_ENV=production`), `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` are strictly required at boot.

### 3.1 Generate VAPID Keys

```bash
npx web-push generate-vapid-keys
```

### 3.2 Configure `.env`

Add to root `.env` (and `apps/api/.env` if used):

```env
VAPID_PUBLIC_KEY="<generated_public_key>"
VAPID_PRIVATE_KEY="<generated_private_key>"
VAPID_SUBJECT="mailto:admin@empulz.local"
```

Add the public key to `apps/web/.env`:

```env
VITE_VAPID_PUBLIC_KEY="<generated_public_key>"
```

---

## 4. GitHub Integration

### 4.1 Our Requirement

In DC-5, Empulz Chat unfurls GitHub issue, pull request, commit, and repository links pasted into channels or direct messages:

- **Public repositories:** Metadata fetched unauthenticated or via application/user credentials.
- **Private repositories:** Metadata fetched strictly using the **connected user's token** (if the user has access to that private repository).
- **Security:** Read-only access, least-privilege, and user-revocable at any time.

---

### 2.2 GitHub App vs. OAuth App Comparison

| Feature                          | OAuth App                                                                                                                                                                 | GitHub App (Recommended)                                                                                                                              |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Permission Granularity**       | Coarse-grained. Accessing private repos requires the `repo` scope, which grants **full read AND write** access to all code, commit statuses, webhooks, and pull requests. | **Fine-grained**. Can request strictly **Read-only** permissions on specific sub-resources (`Contents: Read`, `Issues: Read`, `Pull requests: Read`). |
| **Principle of Least Privilege** | ❌ Violates least privilege. Demands write access even though our app only unfurls links.                                                                                 | ✅ Enforces least privilege. User is informed the app has read-only access.                                                                           |
| **User Access Tokens**           | Non-expiring by default (unless expiring tokens beta is toggled in app settings).                                                                                         | **8-hour expiration** by default (`ghu_...` token), accompanied by a **6-month rotating refresh token** (`ghr_...`).                                  |
| **Token Refresh Mechanism**      | Not applicable by default.                                                                                                                                                | Built-in refresh flow via `POST https://github.com/login/oauth/access_token` (`grant_type=refresh_token`). Returns rotated refresh token.             |
| **User Expiration Opt-out**      | N/A                                                                                                                                                                       | **Yes**: Can opt out of user token expiration in GitHub App settings ("Optional Features"), making tokens non-expiring for local dev simplicity.      |
| **User Revocation**              | User can revoke in `Settings > Applications > Authorized OAuth Apps`.                                                                                                     | User can revoke in `Settings > Applications > Authorized GitHub Apps`.                                                                                |
| **Rate Limits**                  | Authenticated: 5,000 requests/hour per user.                                                                                                                              | Authenticated user-to-server: 5,000 requests/hour per user.                                                                                           |

### 2.3 Recommendation

**Use a GitHub App.**  
Requesting the broad `repo` scope of an OAuth App grants write permissions to all of a user's private code repositories, which represents an unacceptable security risk. A GitHub App allows us to request strictly **Read-only** permissions for repository contents, issues, and pull requests.

### 2.4 Token Expiry & Refresh Implications

- **Default Behavior:** GitHub App user-to-server tokens expire after **8 hours**. The response includes a `refresh_token` (valid for 6 months, single-use, rotating).
- **Handling in DC-5:** When a user's token expires, the backend will exchange the refresh token for a new token pair.
- **Local Dev Shortcut:** In the GitHub App settings under **Optional Features**, you can opt out of user-to-server token expiration to prevent tokens from expiring during initial development and demo testing.

### 2.5 Unauthenticated Rate Limits for Public Links

- Public link unfurling without a user token calls the public GitHub REST API (`https://api.github.com/...`).
- **Unauthenticated limit:** Strictly **60 requests per hour per IP address**.
- If multiple developers or automated test runs share an outbound IP, this limit can be exhausted rapidly.
- _Mitigation:_ For public repos, when an authenticated user's token is available, the backend should prefer using the authenticated client (5,000 requests/hour) or cache unfurl results in the `link_unfurls` table.

---

### 2.6 Step-by-Step GitHub App Registration

1. **Navigate to GitHub App Creation:**
   - Log into your GitHub account.
   - Go to **Settings** > **Developer settings** > **GitHub Apps** > **New GitHub App** (Direct URL: `https://github.com/settings/apps/new`).

2. **Basic Information:**
   - **GitHub App name:** `Empulz Chat Dev (<your-username>)` _(Names must be globally unique across GitHub)_.
   - **Homepage URL:** `http://localhost:5173`

3. **Identifying and Authorizing Users:**
   - **Callback URL:** `http://localhost:4000/api/v1/integrations/github/callback`
   - **Request user authorization (OAuth) during installation:** Checked.
   - **Expire user authorization tokens:** Checked by default (8-hour expiry). _(Optional: uncheck if you want non-expiring tokens for dev)._

4. **Post Installation:**
   - **Setup URL:** Leave blank.
   - **Redirect on update:** Leave unchecked.

5. **Webhook:**
   - **Active:** **Uncheck this box**. _(Disable webhooks. The demo cut only performs link unfurls; inbound webhook feeds are a post-demo stretch item)._

6. **Permissions (Repository Permissions ONLY):**
   Set the following three permissions to **Read-only**; leave all others as **No access**:
   - `Contents`: **Read-only** _(Needed to read repo metadata and commit details)_
   - `Issues`: **Read-only** _(Needed to read issue title, number, state, and body snippet)_
   - `Pull requests`: **Read-only** _(Needed to read PR title, number, state, and branch info)_
   - _Account permissions / Organization permissions:_ Leave all as **No access**.

7. **Installation Availability:**
   - Under "Where can this GitHub App be installed?", select: **Only on this account**.

8. **Create and Collect Credentials:**
   - Click **Create GitHub App** (or **Register application** if using a standard OAuth App).
   - Copy the **Client ID** (e.g., `Iv1.abc123xyz`). Set this as `GITHUB_CLIENT_ID` in `.env`.
   - Under "Client secrets", click **Generate a new client secret**. Copy the generated secret immediately. Set this as `GITHUB_CLIENT_SECRET` in `.env`.
   - Set `GITHUB_REDIRECT_URI="http://localhost:4000/api/v1/integrations/github/callback"`.
   - **Private keys:** **Do NOT generate or download a private key (`.pem`)**. Private keys are only required for Server-to-Server App installation tokens. For user-to-server OAuth link unfurls, only `Client ID` + `Client Secret` are used.

---

## 5. Google Calendar & Google Drive Integration

### 5.1 Our Requirement

Empulz Chat uses Google Cloud APIs for two features:

- **Google Calendar Sync:** A BullMQ repeatable worker job queries `freeBusy` availability for connected users. During a meeting, presence updates to `"In a meeting"` (`📅`) on `workspace_members` without overriding manual custom statuses.
- **Google Drive Link Previews:** Links matching `drive.google.com/file/d/:id` or `docs.google.com/(document|spreadsheets|presentation)/d/:id` are unfurled via BullMQ (`gdrive-unfurl`). If `GOOGLE_DRIVE_API_KEY` is configured, Drive API v3 metadata is fetched; otherwise, an SSRF-safe OpenGraph fallback is used automatically.

### 5.2 Step-by-Step Google Cloud Setup

1. Open [Google Cloud Console](https://console.cloud.google.com/) and create/select a project (e.g., `Empulz Chat`).
2. Go to **APIs & Services > Library** and enable:
   - **Google Calendar API**
   - **Google Drive API**
3. Configure **OAuth consent screen** (External for testing, add your Gmail under **Test users**, and add scope `https://www.googleapis.com/auth/calendar.freebusy`).
4. Go to **Credentials > Create Credentials > OAuth client ID**:
   - Application type: **Web application**
   - Name: `Empulz Local Backend`
   - Authorized JavaScript origins: `http://localhost:5173`, `http://localhost:4000`
   - Authorized redirect URI: `http://localhost:4000/api/v1/integrations/google/callback`
   - Copy **Client ID** (`GOOGLE_CLIENT_ID`) and **Client Secret** (`GOOGLE_CLIENT_SECRET`).
5. _(Optional for Drive API v3 mode)_ Go to **Credentials > Create Credentials > API Key** and restrict it to the **Google Drive API**. Set this as `GOOGLE_DRIVE_API_KEY` in `.env`.

---

### 3.2 Scope Comparison

| Scope                                                      | Access Level                                    | Data Returned                                                                                                               | Trade-off / Decision                                                                                                                                                 |
| ---------------------------------------------------------- | ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `https://www.googleapis.com/auth/calendar.freebusy`        | Query availability only (`freebusy.query`).     | Array of busy time intervals (`start`, `end`) on requested calendars. Zero event titles, zero descriptions, zero attendees. | **Recommended (Narrowest / Least Privilege).** Exactly satisfies DC-6 requirement of detecting whether the user is in a meeting. Status is generic `"In a meeting"`. |
| `https://www.googleapis.com/auth/calendar.events.readonly` | Read events on all calendars.                   | Full event details: summary (title), description, start/end times, attendees, video meeting links.                          | **Alternative.** Allows displaying the meeting title in status (e.g. `"In a meeting: Sprint Review"`), but exposes private meeting titles to the app.                |
| `https://www.googleapis.com/auth/calendar.readonly`        | Full read access to all calendars and metadata. | Calendar list, settings, ACLs, secondary calendars, event history.                                                          | ❌ **Too broad.** Unnecessarily requests access to calendar settings and secondary calendars.                                                                        |

### 3.3 Recommendation

**Recommend `https://www.googleapis.com/auth/calendar.freebusy`.**  
The DC-6 specification explicitly calls for setting the status to `"In a meeting" + emoji`. The `freebusy.query` endpoint (`POST https://www.googleapis.com/calendar/v3/freebusy`) requires only this scope and returns busy blocks. It avoids accessing private meeting titles, which provides maximum privacy and complies with Google's least-privilege requirements.  
_(Note: If the developer confirms they want meeting titles displayed in chat, switch to `https://www.googleapis.com/auth/calendar.events.readonly`)._

---

### 3.4 Testing Mode Limits & Demo Implications

> [!WARNING] Critical Google OAuth Policy (7-Day Token Expiration)
> Google Cloud Platform enforces a strict policy for OAuth apps with User Type **External** and Publishing Status **Testing**:  
> **Offline refresh tokens automatically expire 7 days after issuance.**
>
> - If you connect your Google Calendar account during initial setup, the integration will stop working 7 days later with an `invalid_grant` error.
> - **Action Required:** You MUST re-authenticate / re-connect your Google Calendar account within 7 days of demo day (or during demo rehearsal).

Other Testing Mode characteristics:

- **Test User Cap:** Maximum of 100 test user accounts can authorize the app.
- **Unverified App Warning:** During OAuth login, Google displays an interstitial warning: _"Google hasn't verified this app"_. You must click **Advanced** > **Go to Empulz Chat Local (unsafe)** to complete the flow. This is normal and expected for local development.

---

### 3.5 Step-by-Step Google Cloud Project Registration

1. **Create Google Cloud Project:**
   - Navigate to Google Cloud Console: `https://console.cloud.google.com/`
   - In the project selector dropdown, click **New Project**.
   - Project Name: `empulz-chat-dev`
   - Click **Create**.

2. **Enable Google Calendar API:**
   - In the sidebar, navigate to **APIs & Services** > **Library**.
   - Search for `Google Calendar API`.
   - Click on **Google Calendar API** and click **Enable**.

3. **Configure OAuth Consent Screen:**
   - In the sidebar, navigate to **APIs & Services** > **OAuth consent screen** _(Note: on newer GCP console layouts, this may appear under "Audience" or "Branding")_.
   - **User Type:** Select **External** _(allows any standard `@gmail.com` or Google Workspace account to test)_. Click **Create**.
   - **App Information:**
     - App name: `Empulz Chat Local`
     - User support email: Select your email address.
     - App logo: Leave blank.
   - **Developer Contact Information:** Enter your email address.
   - Click **Save and Continue**.

4. **Add Scopes:**
   - Under the "Scopes" step, click **Add or Remove Scopes**.
   - Filter or manually add the chosen scope:
     - Recommended: `https://www.googleapis.com/auth/calendar.freebusy`
     - _(Or `https://www.googleapis.com/auth/calendar.events.readonly` if meeting titles are desired)_.
   - Click **Update**, then click **Save and Continue**.

5. **Add Test Users (Crucial):**
   - Under the "Test users" step, click **+ ADD USERS**.
   - Enter your personal/demo Gmail address(es) that you will use during the demo.
   - Click **Add**, then click **Save and Continue**.
   - _(Only emails explicitly added here can authorize the app in Testing mode; all others receive an "Access blocked" error)_.

6. **Create OAuth Client ID Credentials:**
   - In the sidebar, navigate to **APIs & Services** > **Credentials**.
   - Click **+ CREATE CREDENTIALS** > **OAuth client ID**.
   - **Application type:** Select **Web application**.
   - **Name:** `Empulz Chat Web Client`
   - **Authorized JavaScript origins:**
     - Click **+ ADD URI**
     - Enter: `http://localhost:5173`
   - **Authorized redirect URIs:**
     - Click **+ ADD URI**
     - Enter: `http://localhost:4000/api/v1/integrations/google/callback`
   - Click **Create**.

7. **Collect Credentials:**
   - Copy the **Client ID** (e.g., `xxxxxxxxxxxx-xxxxxxxxxxxxxxxx.apps.googleusercontent.com`).
   - Copy the **Client secret** (e.g., `GOCSPX-xxxxxxxxxxxxxxxxxxxxxxxx`).
   - Set these as `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in `.env`.

---

## 6. Storage Engine: Local vs S3 / Cloudflare R2

Empulz Chat supports two storage backends via `STORAGE_DRIVER`:

- **Local (`STORAGE_DRIVER="local"`, default):** Stores attachments and GDPR export archives in `.storage/` at the repository root. Zero external credentials required.
- **Cloudflare R2 / AWS S3 (`STORAGE_DRIVER="s3"`):** Generates presigned `PutObject`/`GetObject` URLs. Requires `S3_BUCKET`, `S3_ACCESS_KEY_ID`, and `S3_SECRET_ACCESS_KEY` (plus `S3_ENDPOINT` for R2/MinIO and `S3_REGION="auto"`).

```env
# Local Dev (Default)
STORAGE_DRIVER="local"

# Production S3 / Cloudflare R2
# STORAGE_DRIVER="s3"
# S3_ENDPOINT="https://<account_id>.r2.cloudflarestorage.com"
# S3_REGION="auto"
# S3_BUCKET="empulz-attachments"
# S3_ACCESS_KEY_ID="<your_s3_access_key>"
# S3_SECRET_ACCESS_KEY="<your_s3_secret_key>"
```

---

## 7. Email & SMTP: Mailpit vs Production

- **Local Dev (Default):** Docker Compose runs Mailpit on SMTP port `1025` and Web UI `http://localhost:8025`. Configure `MAILPIT_HOST="127.0.0.1"`, `MAILPIT_SMTP_PORT=1025`, and `EMAIL_FROM="Empulz Chat <no-reply@empulz.local>"`.
- **Production SMTP:** Point `MAILPIT_HOST` / `MAILPIT_SMTP_PORT` (or a dedicated transactional provider adapter in a future release) to your relay host, and ensure `AUTO_VERIFY_EMAIL=false` when `NODE_ENV=production`.

---

## 8. Environment Variables Reference (`.env`)

Add the following variables to your local `.env` file at the repository root (and `apps/web/.env` for Vite `VITE_*` variables). Never commit `.env` files to git.

```env
# ===============================================================
# Core Server & Database
# ===============================================================
NODE_ENV="development"
PORT=4000
WEB_ORIGIN="http://localhost:5173"
DATABASE_URL="postgres://empulz_app:<password>@127.0.0.1:5433/empulz_chat"
DATABASE_MIGRATION_URL="postgres://postgres:<password>@127.0.0.1:5433/empulz_chat"
VALKEY_URL="redis://127.0.0.1:6380"

# ===============================================================
# Cryptographic & Security Secrets (openssl rand -base64 32)
# ===============================================================
APP_ENCRYPTION_KEY="<generated_32_byte_base64_string>"
JWT_ACCESS_SECRET="<generated_32_byte_base64_string>"
JWT_REFRESH_SECRET="<generated_32_byte_base64_string>"

# ===============================================================
# Email / Mailpit (Local Dev)
# ===============================================================
MAILPIT_HOST="127.0.0.1"
MAILPIT_SMTP_PORT=1025
EMAIL_FROM="Empulz Chat <no-reply@empulz.local>"

# ===============================================================
# Web Push (VAPID)
# ===============================================================
VAPID_PUBLIC_KEY="<generated_public_key>"
VAPID_PRIVATE_KEY="<generated_private_key>"
VAPID_SUBJECT="mailto:admin@empulz.local"

# ===============================================================
# GitHub Integration
# ===============================================================
GITHUB_CLIENT_ID="<your_github_client_id>"
GITHUB_CLIENT_SECRET="<your_github_client_secret>"
GITHUB_REDIRECT_URI="http://localhost:4000/api/v1/integrations/github/callback"

# ===============================================================
# Google Calendar & Drive Integration
# ===============================================================
GOOGLE_CLIENT_ID="<your_google_client_id>.apps.googleusercontent.com"
GOOGLE_CLIENT_SECRET="<your_google_client_secret>"
GOOGLE_REDIRECT_URI="http://localhost:4000/api/v1/integrations/google/callback"
GOOGLE_DRIVE_API_KEY="<optional_google_drive_api_key>"
```

And in `apps/web/.env`:

```env
VITE_VAPID_PUBLIC_KEY="<generated_public_key>"
```

---

## 9. Verification & Pre-Demo Checklist

Run the automated turn-up diagnostic at any time to verify Postgres (22 migrations), Valkey, and Mailpit:

```bash
./scripts/prod-check.sh
```

Run this checklist 24 hours before demonstrating the prototype to leadership:

- [ ] **1. Google Calendar Re-Authorization:**
  - Verify when the Google Calendar account was connected. If more than 6 days have passed, disconnect and re-connect the account to ensure the refresh token is not expired under the 7-day Testing mode policy.
- [ ] **2. GitHub Token Check:**
  - Ensure the connected user has an active GitHub authorization.
- [ ] **3. Infrastructure Health:**
  - Run `docker compose ps` and confirm containers are running on their assigned host ports:
    - Postgres: `127.0.0.1:5433` (healthy)
    - Valkey: `127.0.0.1:6380` (healthy)
    - Mailpit: `127.0.0.1:1025` / `127.0.0.1:8025` (healthy)
- [ ] **4. Database Seed State:**
  - Run `pnpm db:seed` to ensure demo users, public/private channels, and initial messages exist.
- [ ] **5. Start Background Servers:**
  - Run `pnpm dev` (starts Fastify API on port 4000 and Vite SPA on port 5173).
  - Verify `/status` on `http://localhost:5173/status` reports both Database and Valkey as "Operational".
- [ ] **6. Two-Browser Preparation:**
  - Open **Browser 1 (e.g., Google Chrome)**: Log in as User A (Workspace Admin / Connected User with GitHub + Google Calendar).
  - Open **Browser 2 (e.g., Firefox or Chrome Incognito)**: Log in as User B (Workspace Member).
- [ ] **7. Calendar Event Staging:**
  - Create a calendar event on User A's Google Calendar starting 2 minutes before the demo.
  - Verify User A's presence indicator updates to "In a meeting" `📅` in User B's sidebar.
- [ ] **8. GitHub Link Staging:**
  - Prepare a known GitHub issue or PR link (public or private to User A).
  - Paste the link into a shared channel from User A, and confirm the unfurl preview card renders in User B's viewport.

---

## 6. Verification & Accuracy Audit

Every technical detail in this guide was audited against official provider documentation:

| Provider   | Technical Fact                                          | Accuracy Status | Notes & Sources                                                                                                                                  |
| ---------- | ------------------------------------------------------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Google** | 7-day refresh token expiration in Testing mode          | **VERIFIED**    | Officially documented in Google Identity OAuth 2.0 Policies. Unverified apps in External/Testing expire offline tokens after 168 hours.          |
| **Google** | 100 test user account cap in Testing mode               | **VERIFIED**    | Officially documented in Google Cloud Console OAuth consent screen documentation.                                                                |
| **Google** | `freebusy.query` endpoint and structure                 | **VERIFIED**    | `POST https://www.googleapis.com/calendar/v3/freeBusy` returns `{ calendars: { [id]: { busy: [...] } } }`. Does not return event titles.         |
| **Google** | `calendar.events.readonly` vs `calendar.freebusy`       | **VERIFIED**    | `calendar.freebusy` is availability only; `calendar.events.readonly` exposes event details and attendees.                                        |
| **GitHub** | User-to-server token 8-hour lifespan                    | **VERIFIED**    | GitHub Apps issue user tokens (`ghu_...`) with an 8-hour TTL when token expiration is active.                                                    |
| **GitHub** | Refresh token 6-month lifespan with single-use rotation | **VERIFIED**    | Officially documented in GitHub Apps user-to-server token expiration guide. Refresh endpoint returns new access and refresh token pair.          |
| **GitHub** | Opt-out of expiring user tokens                         | **VERIFIED**    | GitHub Apps settings > "Optional Features" > "User-to-server token expiration" allows opting out for local dev.                                  |
| **GitHub** | Unauthenticated REST API rate limit (60 req/hr per IP)  | **VERIFIED**    | Officially documented in GitHub REST API rate limit documentation. Authenticated limit is 5,000 req/hr.                                          |
| **GitHub** | Private Key requirement                                 | **VERIFIED**    | Private keys (`.pem`) are strictly for Server-to-Server app installations (JWT auth). User OAuth flows require only Client ID and Client Secret. |
| **GCP UI** | Menu navigation label changes                           | _Minor UI note_ | Google occasionally renames "OAuth consent screen" to "Audience" or "Branding" depending on GCP console updates.                                 |
