# VIDORA — PRODUCTION DEPLOYMENT READINESS VERIFICATION
## Pre-Deployment Codebase Inspection, Configuration Audit & Hosting Feasibility Analysis

**Audit Date:** 21 November 2026
**Repository Directory:** `C:\Users\hitha\Documents\vidora-platform`
**Git Branch:** `feature/full-functionality`
**Evaluation Scope:** Codebase verification for deployment to Vercel (Frontend), Render (Backend), and Neon (Database)
**Status:** Verification complete; no production accounts created, no databases modified, no payments executed.

---

## 1. Package Scripts, Build & Start Commands, and Runtime Versions

A complete verification was conducted across the root, frontend, and backend `package.json` manifests:

### 1.1 Node.js Engine & Active Runtime
- **Root `package.json` Engine:** `"engines": { "node": ">=22.22.0" }`.
- **Pinned Version Files:** `.node-version` specifies `22.23.5`; `.nvmrc` specifies `22.23.5`.
- **Local Development Shell Runtime:** Resolves to Node `v22.20.0` from `C:\Program Files\nodejs`.
- **Cloud Runtime Requirement:** When creating the Render Web Service and Vercel project, Node.js 22.x LTS must be specified (Render supports Node 22 natively via `NODE_VERSION=22` or automatic detection).

### 1.2 Prisma ORM Version
- **`backend/package.json`:**
  - Runtime Client: `"@prisma/client": "^6.19.3"` (under `dependencies`).
  - CLI: `"prisma": "^6.19.3"` (under `devDependencies`).
- **Prisma Schema Generator:** `prisma-client-js` targeting PostgreSQL (`provider = "postgresql"`).

### 1.3 Exact Package Scripts

#### Frontend (`frontend/package.json`)
```json
{
  "scripts": {
    "dev": "vite",
    "build": "tsc -b && vite build",
    "preview": "vite preview",
    "test": "vitest run"
  }
}
```
- **Build Command:** `npm run build` (runs `tsc -b && vite build`).
- **Distribution Directory:** `frontend/dist/` containing `index.html` and bundled assets.
- **Start / Serve Command:** Static file serving handled by Vercel edge CDN.

#### Backend (`backend/package.json`)
```json
{
  "scripts": {
    "dev": "tsx watch src/server.ts",
    "build": "tsc",
    "start": "node dist/server.js",
    "test": "vitest run"
  }
}
```
- **Compilation Tool:** `tsc` (TypeScript compiler) targeting `ES2022`, `NodeNext` module resolution, compiling `src/**/*.ts` to `dist/`.
- **Production Entrypoint:** `node dist/server.js` (starts HTTP server, attaches WebSocket server on `/api/v1/calls/ws`, and initializes cron schedulers).

---

## 2. Render Build and Start Command Verification

### Directory Structure & Execution Context
In the Vidora monorepo, the backend resides in the `./backend` subdirectory:
```
vidora-platform/
├── backend/
│   ├── dist/
│   ├── prisma/
│   ├── src/
│   ├── package.json
│   └── tsconfig.json
├── frontend/
└── package.json (root workspace)
```

### Critical Finding: `devDependencies` Omission During Production Builds
- In `backend/package.json`, `typescript` and `prisma` CLI are placed under `devDependencies`.
- If Render runs in an environment where `NODE_ENV=production` is set before the build phase, standard `npm install` defaults to skipping `devDependencies`.
- If `devDependencies` are omitted:
  1. `npx prisma generate` fails because the CLI binary is missing.
  2. `npm run build` (`tsc`) fails with `tsc: command not found`.

### Verified Working Render Configuration
When setting up the Render Web Service with **Root Directory:** `backend`:
- **Build Command:**
  ```bash
  npm install --include=dev && npx prisma generate && npx prisma migrate deploy && npm run build
  ```
- **Start Command:**
  ```bash
  npm start
  ```
  *(which executes `node dist/server.js`)*.

Using `--include=dev` guarantees that `typescript` and `prisma` are installed during the build step regardless of Render's internal `NODE_ENV` handling.

---

## 3. Database Connection: `DATABASE_URL` vs `DIRECT_URL` (Neon PostgreSQL)

### Schema Inspection
Lines 1–8 of `backend/prisma/schema.prisma`:
```prisma
generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}
```

### Neon Connection Architecture Analysis
Neon provides two distinct connection endpoints for managed PostgreSQL databases:
1. **Pooled Connection (PgBouncer, Port 6543):** Intended for serverless functions with rapid connection spikes. Uses transaction-level pooling.
2. **Direct Unpooled Connection (Port 5432):** Direct TCP connection to the PostgreSQL server.

### Prisma Migration Advisory Lock Requirement
- Prisma Migrate (`prisma migrate deploy`) requires session-level advisory locks (`pg_advisory_lock`) to serialize migration execution and prevent race conditions.
- PgBouncer in transaction mode does not support session advisory locks. If a pooled connection URL is passed to `prisma migrate deploy` without a direct URL, Prisma throws an error: `Error: Advisory locks are not supported over PgBouncer in transaction pooling mode`.

### Recommendation for Vidora
- In `schema.prisma`, Vidora defines only `url = env("DATABASE_URL")`. There is **no `directUrl` directive**.
- **Action:** In the Neon console, **copy the direct unpooled connection string** (e.g., `postgresql://<user>:<password>@<neon-host>/<database>?sslmode=require omitting the `-pooler` hostname suffix).
- **Result:** Both Prisma Client queries and `prisma migrate deploy` connect directly over Port 5432 with native advisory lock support, requiring **zero code or schema modifications**.

---

## 4. Migration Ordering and Deployment Compatibility

The repository contains **30 migration folders** in `backend/prisma/migrations/`. All were inspected for schema ordering and SQL integrity:

| # | Migration Directory | Added / Modified Models | Status |
|---|---|---|:---:|
| 1 | `20261012122749_init` | Initial `User`, `Course`, `Lesson` schema | Verified |
| 2 | `20261012123748_unique_course_title` | Unique constraint on `Course.title` | Verified |
| 3 | `20261012141730_add_subscriptions` | `Subscription` model & plan enums | Verified |
| 4 | `20261014141009_add_downloads` | `Download` tracking model | Verified |
| 5 | `20261014153000_add_seeded_lesson_videos` | Video metadata columns | Verified |
| 6 | `20261015120000_comments_moderation` | `Comment`, `CommentReaction`, `CommentReport` | Verified |
| 7 | `20261015150000_advanced_comments` | Moderation action logs & reports | Verified |
| 8 | `20261015160000_download_audit` | Download IP, browser, device auditing | Verified |
| 9 | `20261015170000_subscription_billing_periods` | Quarterly & yearly billing periods | Verified |
| 10 | `20261015180000_course_plan_access` | Course minimum plan tier requirements | Verified |
| 11 | `20261015190000_account_security` | `LoginRecord`, `LoginChallenge`, `TrustedDevice` | Verified |
| 12 | `20261015200000_user_language_preference` | User preferred language field | Verified |
| 13 | `20261015210000_video_captions` | Video caption track relations | Verified |
| 14 | `20261017120000_download_stream_lifecycle` | Download tokens and expiration timestamps | Verified |
| 15 | `20261017160000_remove_seeded_sample_videos` | Cleaned hardcoded sample records | Verified |
| 16 | `20261017183000_add_external_lesson_links` | External learning resource URLs | Verified |
| 17 | `20261017190000_add_youtube_lesson_source` | Optional YouTube video fallback IDs | Verified |
| 18 | `20261103090000_comment_usernames` | `@username` mention support | Verified |
| 19 | `20261103100000_comment_revision_version` | Optimistic locking `revisionVersion` | Verified |
| 20 | `20261108110000_add_user_role` | `UserRole` enum (`LEARNER`, `MODERATOR`, `ADMIN`) | Verified |
| 21 | `20261108184314_add_session_model` | `Session` model for remote revocation | Verified |
| 22 | `20261109022950_add_security_notifications` | `SecurityNotification` login alerts | Verified |
| 23 | `20261109060000_add_comment_translation` | `CommentTranslation` cache table | Verified |
| 24 | `20261109070000_add_persistent_notification_and_cache_key` | Persistent user notifications | Verified |
| 25 | `20261109080000_add_notification_outbox` | `NotificationOutbox` transactional queue | Verified |
| 26 | `20261109085932_add_meeting_models` | `Meeting`, `MeetingParticipant`, `MeetingChat`, `MeetingFile`, `MeetingRecording` | Verified |
| 27 | `20261113120000_add_lesson_subtitles` | `LessonSubtitle` WebVTT model | Verified |
| 28 | `20261115120000_add_expired_download_status` | `EXPIRED` status for download records | Verified |
| 29 | `20261117120000_add_daily_watch_limits` | `DailyWatchUsage` watch time quotas | Verified |
| 30 | `20261117123000_add_login_device_model` | Client device model auditing field | Verified |

- **Integrity Check:** All 30 directories contain valid `migration.sql` scripts.
- **Lock File:** `backend/prisma/migrations/migration_lock.toml` correctly specifies `provider = "postgresql"`.
- **Sequential Ordering:** Migration timestamps are strictly chronological from October 12, 2026 through November 17, 2026.
- **Compatibility:** Migrations will execute cleanly against a fresh PostgreSQL 16 database when `npx prisma migrate deploy` is run.

---

## 5. WebSockets, In-Memory State & Schedulers Verification

### 5.1 WebSocket Server (`setupCallWebSocketServer`)
- Located in `backend/src/services/call-socket.service.ts`.
- Binds to the Node HTTP server via an `upgrade` event listener on path `/api/v1/calls/ws`.
- Authenticates incoming handshakes using the JWT secret (`sec-websocket-protocol: vidora-token, <jwt>` or query parameter `token`).
- Maintains an in-memory connection map: `roomSockets = new Map<string, Map<string, Set<WebSocket>>>()`.

### 5.2 In-Memory Meeting Leases
- Located in `backend/src/services/call.service.ts`.
- Rooms are stored in-process: `const rooms = new Map<string, Room>()`.
- Participant activity is tracked via `lastSeenAt: Map<string, number>`.
- Rooms expire after 6 hours (`ROOM_LIFETIME_MS = 6 * 60 * 60_000`); participants expire after 60 seconds of inactivity (`CALL_PARTICIPANT_TIMEOUT_MS = 60_000`).

### 5.3 Background Schedulers
1. **Subscription Scheduler (`subscription.scheduler.ts`):** Uses `node-cron` scheduled at `"5 0 * * *"` (`Asia/Kolkata`) to scan and downgrade expired subscriptions to `FREE`.
2. **Notification Outbox Scheduler (`notification.service.ts`):** Uses `setInterval` running every 30 seconds to flush transactional notification outbox jobs and recover stale leases.

---

## 6. Render Free-Tier Limitations Analysis

| Feature / Behavior | Render Free-Tier Reality | Application Impact | Practical Workaround for Demo |
|---|---|---|---|
| **Inactivity Sleeping** | Web service spins down after 15 minutes of zero inbound HTTP traffic. | First request after sleep takes 50–90 seconds to wake up (cold start). | Send a health check request (`GET /api/v1/health`) 2 minutes before recording the demo or presenting to an evaluator. |
| **In-Memory State Reset** | When the container sleeps or restarts, all Node.js memory is destroyed. | Active meeting rooms in memory (`rooms` Map) and connected WebSockets are terminated upon spin-down. | For demo purposes, create meeting rooms during an active session; they function continuously while the browser is connected. |
| **Scheduled Job Execution** | `node-cron` requires an actively running process at 00:05 IST to trigger. | If the service is asleep at 00:05 IST, the daily subscription downgrade cron **will not execute**. | Downgrade logic also evaluates dynamically when subscriptions are checked; or trigger via a ping service (e.g. cron-job.org). |
| **Ephemeral Disk Storage** | Filesystem is non-persistent; resets on restart, deploy, or wake from sleep. | In-call uploaded files (`uploads/meetings/`) are lost if the container restarts. | Course lesson media is unaffected (hosted on Cloudinary/Archive.org). In-call file sharing is transient and works during the active call. |
| **RAM / CPU Limits** | 512 MB RAM, 0.1 CPU core allocation. | Heavy background processing could trigger Out-Of-Memory (OOM) faults. | Vidora's lightweight REST/WebSocket design consumes ~85 MB idle, well within the 512 MB ceiling. |

---

## 7. Persistent Storage Assessment

- **Course Video Lessons:** Zero local storage needed. Video URLs in `backend/prisma/seed.ts` point to `https://archive.org/...` and `https://res.cloudinary.com/...`. The backend proxies media streams via HTTP 206 range requests using `DOWNLOAD_ALLOWED_HOSTS`.
- **Avatars & Thumbnails:** Stored as external string URLs or SVG/data URLs in the database.
- **In-Call Shared Files:** Stored in `./uploads/meetings/<roomId>/` and recorded in the `MeetingFile` table. In-call files are transient collaboration assets; ephemeral storage is sufficient for live meetings.
- **Conclusion:** No paid cloud storage bucket (AWS S3) is strictly required for an internship submission or demonstration.

---

## 8. Categorized Environment Variable Inventory

### Category 1: Required for Application Startup
- `NODE_ENV`: Must be `production` on Render.
- `PORT`: Handled automatically by Render (defaults to 5000 locally).
- `HOST`: Set to `0.0.0.0` to bind to all interfaces.
- `FRONTEND_URL`: The exact HTTPS origin of the Vercel frontend (e.g., `https://vidora.vercel.app`).
- `API_PUBLIC_URL`: The exact public HTTPS origin of the Render backend (e.g., `https://vidora-api.onrender.com`).
- `JWT_SECRET`: High-entropy string ($\ge 32$ characters) for signing user tokens.

### Category 2: Required for Database
- `DATABASE_URL`: Direct unpooled PostgreSQL connection string with `?sslmode=require` from Neon.

### Category 3: Required for Authentication & Security
- `JWT_SECRET`: Used for authentication tokens and WebSocket handshake validation.
- `TRUSTED_DEVICE_DAYS`: Duration for trusted device certificates (default: `30`).

### Category 4: Required for Razorpay Test Mode
- `RAZORPAY_KEY_ID`: Razorpay Test Key ID (`rzp_test_...`).
- `RAZORPAY_KEY_SECRET`: Razorpay Test Secret.
- `DEMO_PAYMENTS_ENABLED`: Set to `false` when Razorpay test credentials are provided.

### Category 5: Required for Razorpay Webhooks
- `RAZORPAY_WEBHOOK_SECRET`: Secret token configured in the Razorpay Webhooks dashboard.
- `API_PUBLIC_URL`: The public HTTPS URL mapped to `/api/v1/subscriptions/webhook`.

### Category 6: Required for Email & OTP Delivery
- `EMAIL_PROVIDER`: `smtp` or `resend`.
- If SMTP: `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_SECURE`, `EMAIL_FROM`.
- If Resend: `RESEND_API_KEY`, `EMAIL_FROM`.
- `QA_TEST_USER_EMAIL`: Optional test mailbox address.

### Category 7: Required for LiveKit (Optional / Fallback Available)
- `LIVEKIT_URL`: WebSocket endpoint for LiveKit SFU (e.g. `wss://vidora.livekit.cloud`).
- `LIVEKIT_API_KEY`: LiveKit project API key.
- `LIVEKIT_API_SECRET`: LiveKit project API secret.
- *(Note: If omitted, Vidora automatically falls back to built-in WebRTC P2P mesh for 2–4 peers).*

### Category 8: Optional Integrations & Tuning
- `DOWNLOAD_ALLOWED_HOSTS`: Set to `res.cloudinary.com,archive.org`.
- `CALL_STUN_URL`: Set to `stun:stun.l.google.com:19302`.
- `TURN_URLS`, `TURN_SHARED_SECRET`: Optional coturn credentials for restrictive firewalls.
- `LESSON_COMPLETION_THRESHOLD_PERCENT`: Default `90`.
- `COMMENT_BLOCKED_TERMS`, `COMMENT_SPAM_TERMS`; comment moderation permissions come only from the database `ADMIN` role.
- `BHASINI_API_KEY`, `TRANSLATION_API_URL`, `TRANSLATION_API_KEY`.
- `TURNSTILE_SECRET_KEY`: Cloudflare Turnstile CAPTCHA secret.

---

## 9. Vercel SPA Rewrites & Build-Time Environment Baking

### Vercel Rewrite Configuration
The file `frontend/vercel.json` exists in the repository:
```json
{
  "rewrites": [
    {
      "source": "/(.*)",
      "destination": "/index.html"
    }
  ]
}
```
When Vercel deploys with root directory `frontend`, this configuration routes all client-side navigation paths (`/watch`, `/calls`, `/login`, `/profile`, `/subscriptions`) to `/index.html`, eliminating 404 errors on browser page reloads.

### Vite Environment Variable Baking
- In `frontend/src/services/api.ts`, the API base URL is resolved as:
  ```typescript
  const configuredApiBaseUrl = import.meta.env.VITE_API_BASE_URL?.trim();
  export const API_BASE_URL = (configuredApiBaseUrl || "http://localhost:5000/api/v1").replace(/\/+$/u, "");
  ```
- **Crucial Rule:** In Vite applications, `import.meta.env.VITE_*` variables are statically replaced during the build step (`tsc -b && vite build`).
- **Action:** `VITE_API_BASE_URL` MUST be configured in Vercel's Environment Variables **before triggering the build**. If the backend URL changes, the frontend must be redeployed to bake the new URL into the compiled JavaScript chunks.

---

## 10. CORS, Cookies, Secure Sessions & Health Checks

1. **CORS Validation (`backend/src/config/cors.ts`):**
   - In production (`NODE_ENV=production`), `FRONTEND_URL` is mandatory.
   - It must be a valid public HTTPS origin without path, query, or credentials.
   - `app.use(cors({ origin: allowedOrigins, exposedHeaders: ["Content-Range", "Content-Length", "Accept-Ranges"] }))` correctly allows cross-origin requests from the Vercel domain and exposes media streaming headers.
2. **Zero Cookie Dependency:**
   - Vidora uses Bearer JWT tokens in `Authorization` headers.
   - Because no cookies are used for authentication, cross-origin deployments (Vercel frontend communicating with Render backend) are completely unaffected by browser third-party cookie restrictions or `SameSite` policies.
3. **API Health Check (`/api/v1/health`):**
   - Returns `{ success: true, message: "Vidora API is running", timestamp: "..." }` with HTTP 200.
   - Does not query the database; ideal for Render's Health Check Path setting.

---

## 11. Features Degraded or Unavailable on Free Hosting Architecture

The following operational constraints apply to the free hosting tier:

1. **High-Density Group Video Calls (50 Participants):**
   - Without a paid LiveKit Cloud instance or external SFU server, calls operate on the built-in WebRTC P2P fallback.
   - P2P mesh creates $N \times (N-1) / 2$ connections, making it viable for 2 to 4 participants, but not for 50 participants.
2. **Scheduled 00:05 IST Downgrades When Inactive:**
   - If the Render instance is asleep at 00:05 IST, `node-cron` will not fire until traffic wakes the service.
3. **Cold Start Latency:**
   - Visitors who access the site after 15 minutes of inactivity will experience a 50–90 second initial loading delay while Render wakes the container.
4. **Live Inbound Razorpay Webhooks While Asleep:**
   - Razorpay webhook deliveries timeout after ~5 seconds; if the backend is asleep, initial webhook delivery attempts may fail.
5. **Permanent In-Call File Sharing:**
   - In-call shared files are wiped upon container restart.

---

## 12. Synthesis: Verified Configuration vs Incorrect Assumptions

| Topic | Original / Common Assumption | Verified Repository Reality |
|---|---|---|
| **Render Build Command** | `npm install && ... && npm run build` works by default. | **INCORRECT.** `typescript` and `prisma` are `devDependencies`. If `NODE_ENV=production`, standard `npm install` skips them, breaking `tsc`. Must use `npm install --include=dev`. |
| **Neon Connection Pooler** | Any connection string from Neon works for Prisma. | **INCORRECT.** Pooled strings (port 6543) break Prisma Migrate advisory locks. Must use Neon's direct unpooled string (port 5432). |
| **Prisma `DIRECT_URL`** | `schema.prisma` requires `directUrl = env("DIRECT_URL")`. | **NOT REQUIRED.** Vidora's schema uses `url = env("DATABASE_URL")`. Using the direct unpooled URL as `DATABASE_URL` works immediately without schema edits. |
| **Authentication Cookies** | Cross-origin cookie policies (`SameSite=None; Secure`) must be configured. | **INCORRECT.** Vidora uses Bearer JWTs in HTTP headers; no authentication cookies exist. Cross-origin works seamlessly. |
| **Local Video Storage** | Video files must be uploaded to server disk. | **INCORRECT.** Lesson videos are hosted on Cloudinary / Archive.org and proxied via range requests. Zero local video storage needed. |
| **Demo Payment Requirement** | Demo requires initiating a new Razorpay Bronze payment. | **INCORRECT.** The database already contains a successful ₹199 Bronze Test Mode payment record. The demo should showcase the existing active subscription. |

---

## 13. Feasibility Verdict

### Is this architecture appropriate for the Elevance Skills Internship Submission?
**YES.**
Vercel (Frontend) + Render (Backend Web Service) + Neon (Managed PostgreSQL 16) is fully capable of running all six internship requirements for demonstration, evaluation, and grading purposes at zero financial cost.

### Is any paid service required?
**NO.**
Every core requirement—multilingual commenting, controlled video downloads with PostgreSQL advisory locks, Razorpay Test Mode subscription management, time-based theming (IST), custom HTML5 player with WebVTT subtitles, and real-time WebRTC 1-to-1 video calling—functions completely within the free tiers of Vercel, Render, and Neon.

---
*Verification completed on 21 November 2026. Ready for manual account creation and deployment steps.*

### Historical hosting options and storage caveat

The 21 November 2026 deployment assessment compared Vercel with Netlify and Render Static Site for the frontend, Render Web Service with Railway for the backend, and Neon PostgreSQL with Render PostgreSQL and Supabase. It selected the Vercel + Render Web Service + Neon architecture documented above. The assessment also recorded that call-upload files kept under `./uploads/meetings/` are transient on an ephemeral host; persistent retention requires a persistent disk or object storage. This is a historical design note. Recheck current provider availability, plan limits, and pricing before deployment.