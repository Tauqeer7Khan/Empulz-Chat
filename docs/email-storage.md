# Email Transport & Object Storage Guide

## 1. Outbound Email (`EMAIL_PROVIDER`)

`apps/worker/src/email-worker.ts` selects the outbound mail transport from `EMAIL_PROVIDER`:

- **`smtp` (default)**: Uses `nodemailer` over unauthenticated SMTP (`MAILPIT_HOST`, `MAILPIT_SMTP_PORT`), intended for local Mailpit development.
- **`resend`**: Uses native `fetch("https://api.resend.com/emails", ...)` with a 10-second `AbortSignal` timeout.
  - Required env vars in production: `EMAIL_PROVIDER=resend`, `RESEND_API_KEY`, and `EMAIL_FROM` (must be non-empty and must not end in `.local`).

### Failure & Retry Semantics
- **HTTP `429`, `5xx`, network errors, and timeouts**: Throw a standard `Error` so BullMQ retries with exponential backoff.
- **Other HTTP `4xx` (e.g., `400`, `422`)**: Throw BullMQ `UnrecoverableError` so invalid payloads fail immediately without burning retries.
- **Logging**: Only the job ID and HTTP status code are logged/thrown; `RESEND_API_KEY`, recipient email addresses, subjects, tokens, and HTML bodies are never logged.

### Testing Real Email Delivery (Once Keys Exist)
1. Verify your sending domain in Resend and set `EMAIL_PROVIDER=resend`, `RESEND_API_KEY`, and `EMAIL_FROM=noreply@<your-verified-domain>`.
2. Start `apps/api` and `apps/worker` against local/staging Valkey.
3. Trigger `POST /api/v1/auth/signup` with a test email address you own and confirm the verification email arrives from `EMAIL_FROM`.

---

## 2. Object Storage (`STORAGE_DRIVER`)

- **`local` (default)**: Writes files under local disk (ephemeral on Render/Railway; logs a startup warning in production).
- **`s3`**: Uses `@aws-sdk/client-s3` (`apps/api/src/storage/s3-storage.ts`) with Cloudflare R2, Supabase Storage S3, or AWS S3.
  - Required env vars when `STORAGE_DRIVER=s3`: `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`.
  - Optional env vars: `S3_ENDPOINT`, `S3_REGION` (defaults to `auto`), `S3_FORCE_PATH_STYLE` (boolean, defaults to `false`; custom `S3_ENDPOINT`s default to path-style unless overridden, and `requestChecksumCalculation: "WHEN_REQUIRED"` is set for R2/S3-compatible compatibility).

### Browser Upload & Download Flow
- **Uploads**: The browser requests `POST /api/v1/workspaces/:workspaceId/attachments/presign` and receives a presigned `PutObjectCommand` URL, then `PUT`s the file **directly to the bucket**.
- **Downloads**: The browser requests `GET /api/v1/storage/files/:storageKey`; after auth and quarantine checks, the API responds with a **`302` redirect** to a presigned `GetObjectCommand` URL, and the browser downloads **directly from the bucket**.

### Required Bucket CORS Rules (Cloudflare R2 / Supabase S3)
Configure CORS on your bucket so browser direct `PUT` and `GET` requests succeed:
- **Allowed Origins**: Your `WEB_ORIGIN` (e.g., `https://<your-app>.vercel.app`, plus `http://localhost:5173` for dev)
- **Allowed Methods**: `GET`, `PUT`, `HEAD`
- **Allowed Headers**: `Content-Type`, `Content-Length`, `x-amz-*` (or `*`)
- **Exposed Headers**: `ETag`
