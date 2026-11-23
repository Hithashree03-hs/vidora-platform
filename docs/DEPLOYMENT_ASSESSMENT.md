# VIDORA — PUBLIC PRODUCTION DEPLOYMENT ASSESSMENT
## Comprehensive Readiness Audit, Hosting Architecture & Submission Blueprint

---

### Project & Submission Context

| Metadata Field | Value |
|---|---|
| **Project Title** | Vidora — Video Learning & Collaborative Platform |
| **Project Directory** | `C:\Users\hitha\Documents\vidora-platform` |
| **Repository URL** | `https://github.com/Hithashree03-hs/vidora-platform` |
| **Target Submission Portal** | Elevance Skills Internship Portal (`https://intern.elevanceskills.com`) |
| **Assessment Date** | 21 November 2026 |
| **Submission Requirements** | 1. Public Website Hosted URL<br>2. GitHub Repository URL<br>3. Active WhatsApp Contact Number<br>4. Compulsory 2–5 Minute Demo Video (MP4 / WebM / MOV) |

---

## 1. System Architecture & Component Mapping

Vidora consists of three core operational tiers, supplemented by external media and payment providers:

```mermaid
flowchart TD
    subgraph FrontendTier["1. Frontend Tier (Vercel / Global Edge CDN)"]
        SPA["React 19 + TypeScript + Vite 6"]
        CSS["Tailwind CSS 3.4 Design System"]
        LKClient["LiveKit Client + WebRTC Client"]
        ClientAuth["SessionStorage & LocalStorage Auth (Bearer JWT)"]
    end

    subgraph BackendTier["2. Backend Tier (Render Web Service / Node.js 22)"]
        Express["Express 5.3 REST API (/api/v1)"]
        WSS["WebSocket Server (/api/v1/calls/ws)"]
        Cron["node-cron Subscription & Notification Schedulers"]
        Proxy["Media Streaming Proxy & Signed Tokens"]
    end

    subgraph DataTier["3. Data Tier (Neon Managed PostgreSQL 16)"]
        Prisma["Prisma ORM 6.19 (28 Models)"]
        Migrations["30 Applied Migration Folders"]
        AdvLocks["PostgreSQL Transaction Advisory Locks"]
    end

    subgraph ExternalTier["4. External Services & Cloud APIs"]
        Razorpay["Razorpay Test Mode Gateway"]
        Cloudinary["Cloudinary / Archive.org Media CDN"]
        LiveKitCloud["LiveKit Cloud SFU (Optional / P2P Fallback)"]
        Bhasini["Bhasini / LibreTranslate AI Translation"]
        SMTP["SMTP / Resend Email Adapter"]
    end

    SPA -->|HTTPS REST API| Express
    LKClient <-->|WSS WebSockets| WSS
    LKClient <-->|Direct Media / SFU| LiveKitCloud

    Express --> Prisma
    Prisma --> AdvLocks
    AdvLocks --> Migrations

    Express --> Razorpay
    Express --> Cloudinary
    Express --> Bhasini
    Express --> SMTP
```

---

## 2. Dependency & Service Audit

### 2.1 Frontend Dependencies
- **Core:** `react` 19.1.0, `react-dom` 19.1.0.
- **Build & Compilation:** `vite` 7.1.0, `@vitejs/plugin-react` 5.0.0, `typescript` 5.8.3.
- **Real-Time Client:** `livekit-client` 2.23.0 + native browser `RTCPeerConnection` API.
- **Styling & Icons:** `tailwindcss` 3.4.17, `lucide-react` 1.16.0.
- **Client Storage:** Authentication JWT tokens stored in `sessionStorage` (`vidora-auth`) and `localStorage` (`token`); in-call meeting recovery cached in `sessionStorage`. No cookies are used for authentication.
- **Packaging:** Builds to static HTML/CSS/JS in `frontend/dist/`. Size: ~1.2 MB uncompressed (~330 KB gzipped).

### 2.2 Backend Dependencies
- **Server Runtime:** Node.js (Pinned: `22.23.5` in `.nvmrc` and `.node-version`; root `package.json` specifies engines `node: ">=22.22.0"`).
- **HTTP & Routing:** `express` 5.3.0, `cors` 2.8.6, `helmet` 8.3.0.
- **Database Access:** `prisma` & `@prisma/client` 6.19.3 targeting PostgreSQL 16.
- **Real-Time WebSockets:** `ws` 8.22.1 attached to the HTTP server for call signaling (`/api/v1/calls/ws`).
- **Payments:** `razorpay` 2.9.8.
- **Authentication & Security:** `jsonwebtoken` 9.0.3, `bcryptjs` 3.0.3, native `node:crypto`.
- **Scheduled Background Tasks:** `node-cron` 4.6.0 running daily at 00:05 IST (`Asia/Kolkata`) for subscription expiration downgrades.
- **Email Delivery:** `nodemailer` 10.4.0 (SMTP) and Resend API adapter.

### 2.3 External Service Touchpoints
1. **Database:** PostgreSQL with support for `pg_advisory_xact_lock` (required for concurrent download quotas and atomic payments).
2. **Media Sources:** Direct MP4 links hosted on allowlisted HTTPS domains (`res.cloudinary.com`, `archive.org`).
3. **Payment Processing:** Razorpay Test Mode (`rzp_test_...`).
4. **Translation Engine:** Bhasini (Indic scripts) with public translation fallbacks.
5. **Conferencing:** Built-in WebRTC P2P fallback (2–4 peers) with optional LiveKit SFU cloud integration.

---

## 3. Deployment Blockers & Prerequisites Audit

A thorough code audit revealed the following deployment constraints that must be handled during configuration:

| Category | Discovered Condition | Deployment Impact | Resolution / Required Action |
|---|---|---|---|
| **Render `npm install` devDependencies** | `prisma` and `typescript` are in `devDependencies` in `backend/package.json`. | If `NODE_ENV=production` is set during build, standard `npm install` skips devDependencies, causing `npx prisma` and `tsc` to fail. | Use `npm install --include=dev` in Render build command. |
| **Backend Statefulness** | Backend runs a WebSocket server (`ws`) and in-memory signaling store (`call.service.ts`). | **Serverless Block:** Backend CANNOT be deployed on serverless function platforms (e.g. Vercel Serverless Functions, AWS Lambda). | Must deploy backend on a persistent Node.js web service (Render, Railway, or VPS). |
| **CORS Strict Origin Validation** | In `backend/src/config/cors.ts`, when `NODE_ENV=production`, the server strictly validates `FRONTEND_URL`. | Server crashes on boot if `FRONTEND_URL` is missing, contains localhost, trailing slashes, or non-HTTPS schemes. | Must set `FRONTEND_URL` to exact production frontend HTTPS URL (e.g. `https://vidora.vercel.app`). |
| **Frontend API Base URL** | `frontend/src/services/api.ts` defaults to `http://localhost:5000/api/v1` if `VITE_API_BASE_URL` is unset. | Production frontend will attempt to connect to the user's localhost instead of the deployed backend. | Must configure `VITE_API_BASE_URL=https://<backend-host>/api/v1` at frontend build time. |
| **SPA Client-Side Routing** | React Router handles client routes (`/watch`, `/calls`, `/login`, etc.). | Refreshing or directly loading any subpage on a static host returns HTTP 404. | Configured rewrite rules in `frontend/vercel.json` (`"rewrites": [{ "source": "/(.*)", "destination": "/index.html" }]`). |
| **Database Migrations on Boot** | PostgreSQL requires 30 migration folders to be applied to create tables. | Application crashes if tables, indexes, or enums are absent. | Build script on backend must run `npx prisma migrate deploy` before launching `node dist/server.js`. |
| **Neon Connection Pooler vs Direct** | Prisma Migrate requires direct PostgreSQL connections (not transaction-pooled PgBouncer). | If a pooled URL is used without direct connection, `prisma migrate deploy` fails. | Use Neon's unpooled direct connection string as `DATABASE_URL`. |
| **Local In-Call Uploads** | `call.service.ts` writes in-call uploaded files to `./uploads/meetings/`. | On ephemeral container platforms (Render free tier), temporary call files reset upon container spin-down. | Acceptable for transient in-call files during meetings; for persistent file retention, attach persistent disk or object storage. |

---

## 4. Evaluation of Hosting Architecture Options

### 4.1 Frontend Hosting Comparison

| Provider | Suitability | Cost | Pros | Cons | Recommendation |
|---|---|---|---|---|---|
| **Vercel** | **Optimal** | Free Tier | Global Edge CDN, native Vite support, instant GitHub CI/CD, automatic SSL. | Requires `vercel.json` for SPA rewrites. | **SELECTED** |
| **Netlify** | Good | Free Tier | Fast build pipelines, automatic SSL, `_redirects` support. | Bandwidth limits on high asset transfers. | Alternative |
| **Render Static Site** | Moderate | Free Tier | Unified with Render backend. | Slower cache invalidation and global distribution compared to Vercel. | Fallback |

### 4.2 Backend Hosting Comparison

| Provider | Suitability | Cost | Pros | Cons | Recommendation |
|---|---|---|---|---|---|
| **Render Web Service** | **Optimal** | Free Tier | Supports persistent Node.js processes, native WebSockets (`ws`), automatic HTTPS, Git webhook builds. | Free tier spins down after 15 min of inactivity (50s cold start). | **SELECTED** |
| **Railway** | Good | $5/month trial | High performance, instant deployments, WebSockets. | Trial credits expire after 30 days without card. | Alternative |
| **Fly.io** | Moderate | Free / Usage | Native Docker, edge containers. | Requires CLI-driven configuration and credit card verification. | Alternative |
| **Vercel Functions** | **Incompatible** | Free | Serverless execution. | Cannot run standing WebSocket servers or in-memory signaling stores. | **REJECTED** |

### 4.3 Managed Database Comparison

| Provider | Suitability | Cost | Pros | Cons | Recommendation |
|---|---|---|---|---|---|
| **Neon PostgreSQL** | **Optimal** | Free Tier | Native PostgreSQL 16, transaction advisory lock support, instant branching, connection pooling. | Cold starts on suspended compute (1-2s). | **SELECTED** |
| **Render PostgreSQL** | Good | Free (90 days) | Co-located with Render backend, lowest latency. | Free tier database expires after 90 days. | Alternative |
| **Supabase** | Good | Free Tier | Robust PostgreSQL, advisory locks supported. | Inactivity pause after 7 days if unaccessed. | Alternative |

---

## 5. Recommended Deployment Architecture

Based on technical compatibility, cost-free operation, and reliability:

1. **Frontend Host:** **Vercel** (`https://vidora.vercel.app` or similar).
   - Root Directory: `frontend`
   - Build Command: `npm run build`
   - Output Directory: `dist`
   - Environment Variable: `VITE_API_BASE_URL=https://<render-backend-url>/api/v1`
2. **Backend Host:** **Render Web Service** (`https://vidora-api.onrender.com` or similar).
   - Root Directory: `backend`
   - Build Command: `npm install --include=dev && npx prisma generate && npx prisma migrate deploy && npm run build`
   - Start Command: `npm start` (runs `node dist/server.js`)
   - Environment: Node.js 22
3. **Database Provider:** **Neon PostgreSQL** (Serverless PostgreSQL 16 with SSL enabled).
   - Direct unpooled connection string provided as `DATABASE_URL`.
4. **Media CDN:** Cloudinary / Archive.org (via allowlisted hosts in `DOWNLOAD_ALLOWED_HOSTS`).

---

## 6. Complete Environment Variable Configuration Matrix

### 6.1 Backend Environment Variables (Render Web Service)

| Variable Name | Required | Example Production Value | Purpose |
|---|:---:|---|---|
| `NODE_ENV` | **Yes** | `production` | Enables production security and strict CORS rules. |
| `PORT` | **Yes** | `5000` *(or auto-assigned by Render)* | Port for Express and WebSocket server. |
| `HOST` | **Yes** | `0.0.0.0` | Binds to all network interfaces. |
| `DATABASE_URL` | **Yes** | `postgresql://<user>:<password>@<neon-host>/<database>?sslmode=require | Direct connection to Neon PostgreSQL instance. |
| `JWT_SECRET` | **Yes** | `d4f8b9e6c1a7e43598f12d45c6b7a8e90f123456789abcdef` | $\ge 32$-character high entropy secret for user JWTs. |
| `FRONTEND_URL` | **Yes** | `https://vidora.vercel.app` | Exact HTTPS origin of the frontend (strict CORS match). |
| `API_PUBLIC_URL` | **Yes** | `https://vidora-api.onrender.com` | Public HTTPS origin of the backend API. |
| `DOWNLOAD_ALLOWED_HOSTS` | **Yes** | `res.cloudinary.com,archive.org` | Whitelisted HTTPS hosts for lesson media streaming. |
| `RAZORPAY_KEY_ID` | Optional | `rzp_test_...` | Razorpay Test Mode Key ID for demo payments. |
| `RAZORPAY_KEY_SECRET` | Optional | `your_test_secret` | Razorpay Test Mode Secret for checkout signature checks. |
| `RAZORPAY_WEBHOOK_SECRET` | Optional | `your_webhook_secret` | Secret for asynchronous Razorpay webhook verification. |
| `EMAIL_PROVIDER` | Optional | `smtp` *(or `resend`)* | Email dispatch strategy. |
| `SMTP_HOST` | Optional | `smtp.gmail.com` | SMTP relay server. |
| `SMTP_PORT` | Optional | `465` | SMTP port (465 SSL or 587 TLS). |
| `SMTP_SECURE` | Optional | `true` | Use SSL for SMTP. |
| `SMTP_USER` | Optional | `your-email@gmail.com` | Sender account username. |
| `SMTP_PASS` | Optional | `your-app-password` | Sender app-specific password. |
| `EMAIL_FROM` | Optional | `your-email@gmail.com` | "From" address for OTP and invoices. |
| `CALL_STUN_URL` | Optional | `stun:stun.l.google.com:19302` | Public STUN server for WebRTC NAT traversal. |
| `LESSON_COMPLETION_THRESHOLD_PERCENT` | Optional | `90` | Percentage of lesson required to mark completed. |

### 6.2 Frontend Environment Variables (Vercel Build Settings)

| Variable Name | Required | Example Production Value | Purpose |
|---|:---:|---|---|
| `VITE_API_BASE_URL` | **Yes** | `https://vidora-api.onrender.com/api/v1` | Public backend endpoint for all frontend API calls. |
| `VITE_STUN_URL` | Optional | `stun:stun.l.google.com:19302` | Fallback STUN server for WebRTC calls. |
| `VITE_COMMENT_MODERATOR_EMAILS` | Optional | `moderator@vidora.com` | Account emails that receive frontend moderation UI. |

---

## 7. Step-by-Step Public Deployment Execution Plan

```mermaid
sequenceDiagram
    autonumber
    actor Dev as Developer / Submitter
    participant Git as GitHub Repository
    participant Neon as Neon PostgreSQL
    participant Render as Render Backend
    participant Vercel as Vercel Frontend

    Dev->>Neon: 1. Create Free PostgreSQL Database & Copy unpooled DATABASE_URL
    Dev->>Git: 2. Commit vercel.json (SPA rewrites) & push to origin
    Dev->>Render: 3. Create Web Service linked to GitHub repo (root: backend)
    Dev->>Render: 4. Configure Backend Environment Variables (DATABASE_URL, FRONTEND_URL, JWT_SECRET)
    Render->>Neon: Run npx prisma migrate deploy & build server
    Render-->>Dev: Backend Live at https://vidora-api.onrender.com
    Dev->>Vercel: 5. Create Project linked to GitHub repo (root: frontend)
    Dev->>Vercel: 6. Set VITE_API_BASE_URL=https://vidora-api.onrender.com/api/v1
    Vercel-->>Dev: Frontend Live at https://vidora.vercel.app
    Dev->>Render: 7. Verify FRONTEND_URL matches exact Vercel URL
    Dev->>Dev: 8. Execute End-to-End Sanity Check (Login, Stream, Download, Call)
```

---

## 8. Elevator Skills Internship Submission Checklist

| # | Submission Field | Source / Value | Verification Status |
|---|---|---|---|
| 1 | **Website Hosted URL** | `https://<your-project>.vercel.app` | To be populated after Vercel deployment. |
| 2 | **GitHub Repository URL** | `https://github.com/Hithashree03-hs/vidora-platform` | Verified public repository. |
| 3 | **Active WhatsApp Number** | Submitter's active contact number | Submitter to enter directly in portal. |
| 4 | **Compulsory Demo Video** | 2–5 Minute MP4 / WebM / MOV file | Script and presentation structure prepared in Section 9. |

---

## 9. Demo Video Outline (2–5 Minutes)

The internship portal mandates a **2 to 5-minute video demonstration**. The video showcases the 6 implemented requirements with complete engineering accuracy:

- **0:00 – 0:30 (Introduction & Architecture):** Show landing page, explain the tech stack (React 19, Express, PostgreSQL, Tailwind, WebRTC P2P).
- **0:30 – 1:15 (Multilingual Comments):** Go to a course lesson. Post a comment in English or an Indian language (Kannada/Hindi). Demonstrate the inline **Translate** button. Show user location, avatar, timestamp, and profanity filtering.
- **1:15 – 2:00 (Custom HTML5 Player):** Demonstrate custom controls shell (`controls={false}`), $\pm$10s seek buttons and arrow key stepping, multi-rate speeds (0.5x–2.0x), and synchronized WebVTT subtitles (explaining that 25 cues and 180 words are verified via automated tests).
- **2:00 – 2:45 (Video Downloads & Quotas):** Open the Downloads section in the profile. Show Free tier quota (1/day) vs active Bronze subscription (5/day) and explain how PostgreSQL advisory locks prevent race-condition bypasses.
- **2:45 – 3:30 (Subscription & Active Bronze Test Status):** Navigate to Subscriptions. Show the recorded successful **Bronze ₹199 Test Mode payment**, view the generated HTML receipt with invoice number (`VID-YYYYMMDD-XXXX`), and review the plan benefits without making another payment.
- **3:30 – 4:15 (Login Security, Theme & OTP):** Demonstrate time-based theme (Light Mode between 05:00 and 11:59 IST; Dark Mode at night) and manual override. Show Security Dashboard with active sessions and remote device revocation.
- **4:15 – 4:45 (Real-Time Video Calling):** Create a 1-to-1 meeting room. Toggle camera/microphone. Demonstrate bidirectional screen sharing, speaking indicators, and AES-GCM 256-bit encrypted in-call text chat (distinguishing it from WebRTC DTLS-SRTP media transport).
- **4:45 – 5:00 (Conclusion):** Highlight the 851 passing automated tests, clean production builds, and conclude.

---
*Assessment finalized on 21 November 2026 for Elevance Skills Internship Submission.*
