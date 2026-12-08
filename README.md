# Vidora — Secure Video Streaming Platform

A full-stack video learning and real-time collaboration platform featuring adaptive MP4 course streaming, quota-controlled downloads, multilingual moderated discussions, Razorpay Test Mode subscriptions, adaptive OTP/session security, and WebRTC/LiveKit video calling.

## Features
- **Courses & Custom HTML5 Video Player**: Catalog search, course enrollment, plan-gated course access, custom playback controls (0.5x–2.0x speed, ±10s seek, keyboard shortcuts, Picture-in-Picture, fullscreen), WebVTT subtitles, resolution selection, single-tab playback coordination, watch-time tracking, and completion persistence.
- **Controlled Downloads & Quotas**: Tiered daily/monthly download limits serialized via PostgreSQL advisory locks (`pg_advisory_xact_lock`), duplicate-window reuse, signed download tokens, and audit history.
- **Subscriptions & Payments**: Free, Bronze, Silver, and Gold tiers with Monthly, Quarterly (10% discount), and Yearly (20% discount) billing via Razorpay Standard Checkout (Test Mode), timing-safe HMAC-SHA256 verification, and scheduled IST expiry checks.
- **Multilingual Comments & Moderation**: Nested replies, `@username` mentions, reactions, inline translation, Unicode normalization, profanity/spam/link filtering, conditional Turnstile or DB-backed arithmetic CAPTCHA, 7-reason reporting, and `ADMIN` moderation/report queues.
- **Account Security & Theming**: bcrypt password hashing, JWT + database `Session` verification, 6-digit email OTP verification for new browsers/IPs/devices, 30-day trusted devices, remote session revocation, and automatic IST Light/Dark theme switching (`AUTO`/`LIGHT`/`DARK`).
- **Real-Time Calls & Collaboration**: One-to-one and group calls over LiveKit SFU or WebRTC P2P mesh via authenticated WebSockets (`/api/v1/calls/ws`), mobile front/rear camera switching, screen sharing, E2EE in-call chat and encrypted file sharing, and moderator host controls.

## Technology
- Frontend: React 19, TypeScript, Vite, LiveKit Client, WebRTC
- Backend: Node.js 22, Express 5, TypeScript, WebSockets (`ws`), Razorpay SDK, Nodemailer
- Database: PostgreSQL, Prisma ORM 6

## Architecture
- **Frontend (`frontend/`)**: Single-page application compiled to static assets (`frontend/dist/`) served by Vercel with SPA rewrites (`frontend/vercel.json`). Communicates with the backend over HTTPS REST (`/api/v1/*`), range-requested media streams, and WebSockets (`wss://<backend>/api/v1/calls/ws`).
- **Backend (`backend/`)**: Stateful Express + WebSocket (`ws`) Node.js server deployed on Render with `node-cron` background jobs (`00:05` IST subscription expiry checks and notification delivery) and local/proxied media streaming.
- **Data Tier (`backend/prisma/`)**: PostgreSQL / Neon schema managed with Prisma migrations (`backend/prisma/migrations/`), using advisory locks for download quotas and subscription state transitions.

## Development
Use Node 22.23.5 as the recommended development runtime (`.nvmrc` and
`.node-version` pin this version; the package engine minimum is Node 22.22.0).
On Windows, if the installed versioned Node directory is not first on PATH,
prepend it in the current PowerShell terminal before running npm commands:

```powershell
$node22 = Join-Path $env:LOCALAPPDATA 'Programs\node-v22.23.5-win-x64'
$env:PATH = "$node22;$env:PATH"
node --version  # expected: v22.23.5
```

See the project documentation in the docs directory.

### Local Setup Instructions
1. **Install dependencies** from the repository root:
   ```bash
   npm install
   ```
2. **Create environment files** from templates (never commit `.env` files):
   - Copy `backend/.env.example` to `backend/.env` and set `DATABASE_URL` to a local development PostgreSQL database, a 32+ character `JWT_SECRET`, and optional provider keys. Do not put a production connection in this local file.
   - Copy `frontend/.env.example` to `frontend/.env` (`VITE_API_BASE_URL=http://localhost:5000/api/v1`).
3. **Prepare the database & Prisma client**:
   ```bash
   npm exec --workspace=backend -- prisma generate
   npm exec --workspace=backend -- prisma migrate deploy
   npm run seed --workspace=backend
   ```
4. **Start local development servers** (frontend on `http://localhost:5173`, backend on `http://localhost:5000`):
   ```bash
   npm run dev
   ```

### Database Setup & Migrations
- Validate schema from the repository root: `npm exec --workspace=backend -- prisma validate`
- Apply migrations to the local development database only after checking `backend/.env`: `npm exec --workspace=backend -- prisma migrate deploy`
- Seed baseline catalog (`3` published courses, `9` lessons, idempotent): `npm run seed --workspace=backend`
- Database-backed tests must use a dedicated, disposable loopback PostgreSQL cluster. Never point any test command at a development, shared, or production database. `NODE_ENV=test`, a database name containing `test`, and `localhost` by themselves do not prove that a database is disposable.
  - These guarded suites require `VIDORA_ALLOW_DB_INTEGRATION_TESTS=1` and the suite-specific marker set to `1`: `account-security-stage3.integration.test.ts` (`VIDORA_ACCOUNT_SECURITY_TEST_DB_DISPOSABLE`), `call-management.test.ts` (`VIDORA_CALL_MANAGEMENT_TEST_DB_DISPOSABLE`), `call-collaboration.test.ts` (`VIDORA_CALL_COLLABORATION_TEST_DB_DISPOSABLE`), `subscriptions-downloads.integration.test.ts` (`VIDORA_SUBSCRIPTIONS_DOWNLOADS_TEST_DB_DISPOSABLE`), `demo-plan-switching.test.ts` (`VIDORA_DEMO_PLAN_SWITCHING_TEST_DB_DISPOSABLE`), `login-security-phase2.test.ts` (`VIDORA_LOGIN_SECURITY_PHASE2_TEST_DB_DISPOSABLE`), `session-management.test.ts` (`VIDORA_SESSION_MANAGEMENT_TEST_DB_DISPOSABLE`), `security-alerts.test.ts` (`VIDORA_SECURITY_ALERTS_TEST_DB_DISPOSABLE`), `stream-token-replay.test.ts` (`VIDORA_STREAM_TOKEN_REPLAY_TEST_DB_DISPOSABLE`), `comment-captcha-shared.integration.test.ts` (`VIDORA_COMMENT_CAPTCHA_TEST_DB_DISPOSABLE`), and `subscription-postgres-concurrency.integration.test.ts` (`VIDORA_SUBSCRIPTION_POSTGRES_CONCURRENCY_TEST_DB_DISPOSABLE`).
  - For a single suite, also provide `DATABASE_URL`, `VIDORA_PG_TEST_DB`, `VIDORA_PG_TEST_PORT`, and `VIDORA_PG_TEST_DATA_DIR`. The database name must use that suite's dedicated prefix followed by at least 8 lowercase letters or digits. The URL must use `127.0.0.1`, the PostgreSQL user `postgres` with no password, and `schema=public`. The data directory must exactly match that unique cluster under the system temporary directory. The CAPTCHA shared-storage test also accepts its existing `VIDORA_COMMENT_CAPTCHA_TEST_DB`, `VIDORA_COMMENT_CAPTCHA_TEST_PORT`, and `VIDORA_COMMENT_CAPTCHA_TEST_DATA_DIR` identity values; if provided, they must match the shared identity.
  - Guarded suites validate configuration before importing Prisma, then check the connected database name, address, port, and data directory with a read-only query before loading application services or registering tests and cleanup hooks. A suite skips only when no disposable-test setup was requested. Partial or invalid setup fails closed. Run one database-backed suite at a time with its matching disposable database.
  - **Full backend test command status:** `npm test --workspace=backend` runs every test file. It is not safe to run while a normal database URL can be loaded because the protected `password-management.test.ts` and `release-qa.integration.test.ts` suites still have direct database access without these guards. Do not run the full command until those suites are guarded or safely excluded in a separately reviewed change. Other unit suites mock Prisma and do not use a database.

### Build & Test Commands
- **Frontend build (`tsc -b && vite build`)**: `npm run build --workspace=frontend`
- **Backend build (`tsc`)**: `npm run build --workspace=backend`
- **Full workspace build**: `npm run build`
- **Frontend test suite (`vitest run`)**: `npm test --workspace=frontend`
- **Backend test suite (`vitest run`)**: `npm test --workspace=backend`

### Required & Optional Environment Variables (Names Only)
Refer to `.env.example`, `backend/.env.example`, `frontend/.env.example`, and [External Service Setup](docs/engineering/EXTERNAL_SERVICE_SETUP.md) for templates and provider behavior:
- **Backend core**: `PORT`, `NODE_ENV`, `DATABASE_URL`, `JWT_SECRET`, `FRONTEND_URL`, `API_PUBLIC_URL`, `TRUST_PROXY`, `TRUSTED_DEVICE_DAYS`
- **Email / OTP**: `EMAIL_PROVIDER`, `EMAIL_FROM`, `SUPPORT_EMAIL`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `RESEND_API_KEY`, `GOOGLE_APPS_SCRIPT_URL`, `GOOGLE_APPS_SCRIPT_SECRET`, `DEV_OTP_ENABLED`
- **Payments (Razorpay Test Mode)**: `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_CHECKOUT_CONFIG_ID`, `RAZORPAY_WEBHOOK_SECRET`, `DEMO_PAYMENTS_ENABLED`
- **Real-time calling**: `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, `CALL_STUN_URL`, `TURN_URLS`, `TURN_SHARED_SECRET`, `CLOUDFLARE_TURN_TOKEN_ID`, `CLOUDFLARE_TURN_API_TOKEN`, `METERED_TURN_DOMAIN`, `METERED_TURN_CREDENTIAL_API_KEY`, `METERED_TURN_QUERY_KEY_APPROVED`, `API_PUBLIC_URL`, `CALL_PARTICIPANT_TIMEOUT_MS`
- **Media & quotas**: `DOWNLOAD_ALLOWED_HOSTS`, `VIDORA_PREFER_LOCAL_MEDIA`, `FFMPEG_PATH`, `LESSON_COMPLETION_THRESHOLD_PERCENT`, `DAILY_WATCH_MINUTES_FREE`, `DAILY_WATCH_MINUTES_BRONZE`, `DAILY_WATCH_MINUTES_SILVER`, `DAILY_WATCH_MINUTES_GOLD`
- **Moderation, translation & security**: `TURNSTILE_SECRET_KEY`, `TRANSLATION_API_URL`, `TRANSLATION_API_KEY`, `TRANSLATION_PROVIDER`, `TRANSLATION_MODEL`, `BHASINI_API_KEY`, `TRANSLATION_MYMEMORY_EMAIL`, `COMMENT_BLOCKED_TERMS`, `COMMENT_SPAM_TERMS`, `GEOLOCATION_API_URL`, `GEOLOCATION_API_KEY`
- **Frontend public build variables (`frontend/`)**: `VITE_API_BASE_URL`, `VITE_TURNSTILE_SITE_KEY`, `VITE_STUN_URL`, `VITE_COMMENT_MODERATOR_EMAILS`

## Deployment Architecture
- **Frontend (Vercel)**: Build root `frontend`, command `npm run build`, output `dist`, SPA fallback configured in `frontend/vercel.json`, `VITE_API_BASE_URL` pointing to the deployed HTTPS Render `/api/v1` endpoint.
- **Backend (Render)**: Persistent Node 22 Web Service (required for `ws` WebSockets and cron jobs) with root directory `backend`, build command `npm ci --include=dev && npm exec -- prisma generate && npm run build`, start command `npm start`, `NODE_ENV=production`, and `FRONTEND_URL` set to the exact HTTPS Vercel origin. The build generates Prisma Client but does not apply database migrations.
- **PostgreSQL (Neon)**: Requires unpooled direct TCP support for `prisma migrate deploy` and advisory locks (`pg_advisory_xact_lock`).

### Production migrations (separate operator action)

Production migrations are not part of the Render build or start command. Before
applying one, review the pending SQL in `backend/prisma/migrations/` and the
matching Prisma schema change, then create and confirm a restorable backup or
Neon recovery point for the intended production database.

Run the migration as a deliberate one-off operation from the Render Shell for
the production backend service (working directory `backend`). First verify in
the Render dashboard that this service's `DATABASE_URL` points to the intended
production Neon project and database, using its direct/unpooled connection.
Do not use a local `.env`, preview database, pooled URL, or a connection copied
from another environment. Check the migration status, review the output, and
then apply only after the backup and target are confirmed:

```bash
npm exec -- prisma migrate status
npm exec -- prisma migrate deploy
```

## Subscription Plans
| Plan | Monthly (INR) | Daily Downloads | Monthly Downloads | Daily Watch Limit (IST Reset) | Max Adaptive Quality |
|---|---:|---:|---:|---|---|
| **Free** | ₹0 | 1 | 30 | 120 minutes | 480p |
| **Bronze** | ₹199 | 5 | 150 | 240 minutes | 720p |
| **Silver** | ₹399 | 15 | 450 | 480 minutes | 1080p |
| **Gold** | ₹699 | Unlimited | Unlimited | Unlimited | 1080p |

Paid plans also offer **Quarterly** (10% discount) and **Yearly** (20% discount) options with manual renewal and invoice receipt generation (see [Subscriptions & Razorpay Status](docs/engineering/subscriptions-razorpay.md)).

## Security & Privacy Highlights
- `helmet` security headers (HSTS, `nosniff`, cross-origin resource policy) and strict single-origin HTTPS CORS enforcement in production ([backend/src/config/cors.ts](backend/src/config/cors.ts)).
- Password hashing with `bcryptjs`, database-backed sessions (`Session` revocation + expiry checks), 6-digit OTP verification on unrecognized devices/IPs, 30-day `TrustedDevice` tokens, and rate limiting across auth, comments, calls, and receipts.
- Client-side AES-256-GCM encryption for in-call chat and uploaded meeting files when sharing complete invite links (`#k=...`), plus RBAC (`UserRole.ADMIN`) for comment/report/video moderation.

## Real-Time Video Calling Architecture

Vidora implements one-to-one and group call flows with LiveKit SFU support and a WebRTC peer-to-peer fallback. LiveKit and TURN require the backend credentials described in [External Service Setup](docs/engineering/EXTERNAL_SERVICE_SETUP.md); hosted calling is not verified until two-device checks pass.

### 1. Media Architecture
- **Primary Media Engine (SFU)**: When configured, the backend issues short-lived room-scoped LiveKit grants. The client enables adaptive streaming, dynacast, active speaker detection, device selection, and optional frame encryption for complete invitation links.
- **Peer-to-Peer fallback**: When LiveKit is unavailable, Vidora uses an authenticated WebRTC mesh capped at four participants. A configured SFU supports larger groups; TURN credentials are issued only when a relay is configured. Without TURN, some networks cannot connect.

### 2. Network Recovery & Session Reliability
- **Connection Recovery**: Automatic reconnect handling with exponential backoff on network interface transitions (e.g. Wi-Fi drops, Wi-Fi to cellular data switching).
- **Tab & Refresh Persistence**: Active calls are stored in browser session storage (`vidora_active_meeting`). When a user accidentally refreshes their browser tab, the application resumes the call without prompting pre-join previews or creating duplicate sessions.
- **Graceful Unload**: Page departures dispatch authenticated unload beacons (`keepalive: true` fetch) to immediately update participant status.
- **Device Lifecycle**: Dynamic hardware hotplug detection via `navigator.mediaDevices.ondevicechange`, switching to default inputs if an active microphone or webcam is disconnected.
- **Moderator Enforcement**: WebSocket upgrades and active room channels automatically reject removed/banned participants and closed meetings.

## Subscription viewing allowances

Paid access is verified from the active subscription record before course and media access is granted. The default daily viewing allowances are 2 hours for Free, 4 hours for Bronze, 8 hours for Silver, and unlimited for Gold. Configure `DAILY_WATCH_MINUTES_FREE`, `DAILY_WATCH_MINUTES_BRONZE`, `DAILY_WATCH_MINUTES_SILVER`, and `DAILY_WATCH_MINUTES_GOLD` in the backend environment to change them. Allowances reset at midnight IST and are recorded per user in PostgreSQL. Cloudinary videos use dynamic resize transformations to cap quality at 480p, 720p, or 1080p according to plan. The current local generated lessons include 720p and 480p renditions; run `npm run lesson:renditions --workspace=backend` with FFmpeg on `PATH` to generate these for new local lessons. Fixed non-Cloudinary sources without a plan-compatible rendition are blocked for plans that require downscaling. Playback is proxied through the API today; it does not reserve separate CDN capacity or guarantee faster delivery.

## External service setup

See [External Service Setup](docs/engineering/EXTERNAL_SERVICE_SETUP.md) for the credentials, webhook URL/event, and TURN/LiveKit settings needed to enable Razorpay test payments and hosted group calls. Store values in the ignored `backend/.env` file; never commit service secrets.

## Known Limitations
- **Payments & Auto-Renewal**: Integration uses Razorpay **Test Mode** (`rzp_test_*`) one-time orders with manual renewal; automated recurring mandates are disabled (see [Subscriptions & Razorpay Status](docs/engineering/subscriptions-razorpay.md)). Asynchronous `payment.captured` recovery returns `503` unless `RAZORPAY_WEBHOOK_SECRET` is configured in Render.
- **Course Media Upstream Fallback**: An earlier audit observed an HTTP `404` for the Cloudinary asset `01-introduction-to-ui-ux.mp4`. Its current availability has not been rechecked; verify the asset and deployment settings in the Cloudinary and hosting dashboards before relying on it. The repository contains local manifest/rendition assets in `backend/assets/videos/`, and local streaming proxies bytes through the Render backend without dedicated CDN caching.
- **Calling Topology & NAT Traversal**: Without configured `LIVEKIT_*` credentials, calls use WebRTC peer-to-peer mesh (best for small calls). Restrictive corporate/mobile NATs require Coturn (`TURN_URLS` and `TURN_SHARED_SECRET`).
- **Single-Instance Runtime & Cold Starts**: Call room state and in-memory rate limiters run in a single Node process (`Map`), so scaling to multiple backend replicas requires externalizing state; Render free-tier sleep causes an initial ~25–30s cold-start delay.
- **Mobile Camera Verification**: Android Chrome front/rear camera switching across LiveKit and WebRTC P2P is verified via automated unit/mock tests and desktop Edge synthetic devices, but still requires final testing on physical Android hardware.
