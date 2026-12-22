# Render Deployment & Cutover Guide

## 1. Pre-Cutover Checklist

1. **Back up Supabase Postgres** before running any migration:
   ```bash
   pg_dump "$DATABASE_MIGRATION_URL" --format=custom --no-owner --no-acl -f empulz-backup-$(date +%Y%m%d).dump
   ```
2. **Export existing Railway env vars** from the Railway dashboard/CLI (`railway variables`) so you can paste them into Render (`sync: false` secrets).
3. **Check for existing local uploads**: if the previous deployment used `STORAGE_DRIVER=local` (the default), copy any files in `.storage/` into your S3/R2/Supabase bucket before cutting over.

## 2. Run the New Index Migration Once

`DATABASE_MIGRATION_URL` is intentionally omitted from `render.yaml` so `Dockerfile.api` does not run `migrate-prod.ts` on every cold start. Apply `0046_cron_query_indexes.sql` once deliberately from a trusted shell:

```bash
DATABASE_MIGRATION_URL="<supabase-owner-url>" pnpm --filter @empulz/api db:migrate:prod
```

## 3. ₹0 Stack Wiring Guide

### Vercel (`apps/web`)
Update the frontend environment variables in Vercel and redeploy:
- `VITE_API_URL=https://<your-render-api>.onrender.com/api/v1`
- `VITE_WS_URL=wss://<your-render-api>.onrender.com/api/ws`
- `VITE_VAPID_PUBLIC_KEY=<your-vapid-public-key>`

### Object Storage (Supabase S3 / Cloudflare R2)
Set on `empulz-api` (and `empulz-worker` when enabled):
- `STORAGE_DRIVER=s3`
- `S3_ENDPOINT` (e.g. `https://<project-ref>.supabase.co/storage/v1/s3` or R2 endpoint)
- `S3_REGION` (`auto` for R2, or your Supabase region)
- `S3_BUCKET`
- `S3_ACCESS_KEY_ID`
- `S3_SECRET_ACCESS_KEY`
- `S3_FORCE_PATH_STYLE=true` (recommended for Supabase S3 / MinIO; optional for R2)

### Email (Resend Free Tier)
Set on `empulz-api` (and `empulz-worker` when enabled):
- `EMAIL_PROVIDER=resend`
- `RESEND_API_KEY`
- `EMAIL_FROM` (verified domain/sender in Resend)

> **Important (`USE_MEMORY_VALKEY=true` stopgap mode)**: While running API-only without `empulz-valkey` and `empulz-worker`, BullMQ queues are disabled. Queued emails (verification, password reset, workspace invites) and recurring cron jobs will **not** execute until the paid `empulz-valkey` + `empulz-worker` services are enabled and `USE_MEMORY_VALKEY` is flipped to `"false"`.

### URL & OAuth Updates
Update these to match your Vercel & Render URLs:
- `WEB_ORIGIN=https://<your-vercel-domain>` (and `CORS_ORIGIN` if multiple origins)
- `COOKIE_CROSS_DOMAIN=true` (required when Vercel frontend and Render API are on different domains)
- `GOOGLE_REDIRECT_URI=https://<your-render-api>.onrender.com/api/v1/integrations/google/callback` (and add to Google Cloud Console)
- `GITHUB_REDIRECT_URI=https://<your-render-api>.onrender.com/api/v1/integrations/github/callback` (and add to GitHub OAuth App)
- Any incoming webhook URLs pointing to the old Railway domain.

## 4. Post-Deploy Smoke Test Checklist

1. `GET https://<your-render-api>.onrender.com/health/livez` returns `200 { "status": "alive" }`.
2. Open the Vercel web app and **log in** (verifies CORS, `COOKIE_CROSS_DOMAIN=true`, and DB connectivity).
3. Confirm **WebSocket connects** (`wss://<your-render-api>/api/ws`, green/connected state).
4. **Send a message** in a channel and verify real-time delivery.
5. **Upload a file** and verify presigned S3/R2 upload + download works.
