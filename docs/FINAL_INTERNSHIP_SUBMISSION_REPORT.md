# VIDORA — FINAL INTERNSHIP SUBMISSION REPORT
## Engineering Design, Implementation, Security, and Verification Audit

---

### Project Information & Metadata

| Metadata Field | Project Detail |
|---|---|
| **Project Title** | Vidora — Video Learning & Collaborative Calling Platform |
| **Project Repository** | `C:\Users\hitha\Documents\vidora-platform` |
| **Git Branch** | `feature/full-functionality` |
| **Target Audience** | Technical Internship Evaluator / Academic & Industry Review Board |
| **Evaluation Date** | 21 November 2026 |
| **Frontend Framework** | React 19.0.0, TypeScript 5.7, Vite 6, Tailwind CSS 3.4 |
| **Backend Framework** | Node.js (Pinned: 22.23.5 in `.nvmrc` / `.node-version`; Runtime shell: 22.20.0), Express 4.21, TypeScript 5.7 |
| **Database & ORM** | PostgreSQL 16, Prisma ORM 5.22 (28 schema models, 30 migration folders present in repository) |
| **Payment Gateway** | Razorpay Test Mode (Order API, HMAC-SHA256, Invoices; ₹199 Bronze Test payment observed) |
| **Real-Time Calling** | WebRTC P2P Mesh Fallback (2–4 peers) & LiveKit SFU Client SDK integration |
| **Total Automated Tests** | **851 Tests Passing** (443 Frontend, 408 Backend Unit); 13 Integration Suites Blocked by Sandbox |
| **Build Status** | Frontend: **Zero Errors** \| Backend: **Zero Errors** |

---

## 1. Executive Summary

Vidora is a video learning and real-time collaboration platform engineered to deliver media streaming, interactive multilingual community discussions, quota-regulated lesson downloads, subscription monetization, adaptive account security, and WebRTC-based video conferencing.

This final internship submission report provides an evidence-driven audit of the design, architectural paradigms, implementation details, automated test results, and operational boundaries of the Vidora platform. The project implements all six mandated functional requirements:

1. **Multilingual Commenting System:** Real-time language detection across Indic, East Asian, and Western scripts, inline neural translation, reactive user metadata, threaded replies, `@username` mentions, automated regex/trigram profanity and leetspeak filters, anti-spam emoji rate gating, and soft-delete thread preservation.
2. **Controlled Video Download Management:** Subscription-tiered daily quotas (Free: 1, Bronze: 5, Silver: 15, Gold: Unlimited), PostgreSQL transaction-level advisory locks (`pg_advisory_xact_lock`) eliminating race-condition quota bypasses, 24-hour same-lesson reuse, signed 5-minute JWT media streaming tokens, and interrupted download recovery.
3. **Subscription Management & Payment Gateway:** Razorpay Test Mode integration with ₹199 Bronze monthly billing, integer paise arithmetic, timing-safe HMAC-SHA256 checkout signature verification, idempotent atomic activations, renewal term extensions, 00:05 IST automated downgrade cron scheduler, and printable HTML receipt generation.
4. **Login Security, Adaptive Challenges & Theming:** Time-based automatic theme scheduling (Light Mode strictly between 05:00:00 and 11:59:59 Indian Standard Time; Dark Mode otherwise), device fingerprinting, geo-IP metadata extraction, 6-digit cryptographic email OTP challenge for unrecognized logins, 30-day trusted device certificates, active session tracking, and remote session revocation.
5. **Custom HTML5 Video Player:** Fully decoupled custom playback chrome (`controls={false}`), micro-stepping seek controls ($\pm$10 seconds), 0.5x–2.0x playback rates, cross-browser Picture-in-Picture (PiP) and Fullscreen abstraction, `BroadcastChannel` cross-tab single-playback coordination, 90% threshold lesson watch tracking, and 25-cue synchronized WebVTT subtitles covering 180 words.
6. **Real-Time Video Calling & Collaboration:** Flexible room topology (One-to-One max 2, Group max 50 configured capacity in code), dual-mode architecture (LiveKit SFU designed for scalable multi-party conferencing alongside a local WebRTC P2P mesh fallback suitable for small 2–4 participant sessions; 50 participants were not practically tested and P2P mesh cannot reliably support 50 participants), hardware track muting, mobile camera switching (`facingMode`), screen sharing with bidirectional state synchronizers, Web Audio API RMS speaking detection, client-side AES-GCM 256-bit encrypted chat and in-call file transfers, and session state restoration upon page refresh.

### Overall Verification Summary

- **Automated Verification:** **851 passing automated tests** across 92 test files (443 frontend tests across 45 files, 408 backend unit tests across 47 files).
- **Integration Test Environment Limitation:** 13 backend integration test files blocked by Windows sandbox TCP loopback restrictions (`WSAEACCES` / `[WinError 10013]`).
- **Production Compilation:** Both frontend and backend compile to static distribution packages with zero TypeScript or packaging errors.
- **Defect Remediation:** Remediated 2 genuine video-calling defects during Phase 2 targeted audits (screen share video grid status synchronization and screen share button state toggle).
- **Pending External & Manual Gates:** Live Razorpay webhook delivery, LiveKit cloud SFU server routing, live SMTP email OTP receipt, two-device live hardware calling, and human auditory subtitle listening remain pending as documented.
- **Audit Deliverable:** Standalone, clean compliance archive `vidora-audit.zip` (316 files, 785 KB, SHA-256 `e18fe2ec76201b5b6e94e51bf51d6f268315cb6b3c057935451bf25d0ac22d5e`) generated and verified.

---

## 2. Introduction

Online education platforms have evolved from static video repositories into interactive, collaborative learning environments. However, educational platforms often suffer from fragmented user experiences: comments are siloed by language barriers, downloads are unmetered or vulnerable to unauthorized scraping, billing transitions disrupt learning access, security notifications lack contextual device data, and real-time student-instructor video calls require pivoting to third-party tools like Zoom or Google Meet.

Vidora was engineered to overcome these challenges by unifying video delivery, community engagement, content monetization, account security, and WebRTC-based collaboration into a cohesive, responsive web platform.

---

## 3. Problem Statement

Conventional web learning platforms exhibit several critical engineering deficiencies:
1. **Language Fragmentation:** Global learners cannot meaningfully participate in course discussions when discussions occur predominantly in a single language, and external translation tools break contextual continuity.
2. **Unregulated Media Distribution:** Video lessons are either completely unprotected or guarded by superficial client-side locks that malicious actors easily circumvent to scrape proprietary educational assets.
3. **Billing Concurrency & State Inconsistency:** Inconsistent handling of payment checkouts and callbacks frequently leads to double-billing, lost subscription entitlements, or race conditions during plan upgrades.
4. **Inflexible Theming & Opaque Security:** Abrupt visual transitions strain user eyesight during late-night study sessions, and static credential authentication fails to warn students when accounts are breached from unfamiliar geographies.
5. **Standard Browser Video Player Limitations:** Native HTML5 video players lack unified multi-tab playback management, leading to multiple audio streams playing simultaneously across browser tabs, alongside imprecise subtitle synchronization.
6. **Collaboration Disconnection:** Traditional learning portals lack built-in meeting rooms, forcing students and mentors to manage external meeting links, which causes friction and compromises privacy.

---

## 4. Project Objectives

The Vidora engineering project was governed by six foundational objectives:
1. **Multilingual Inclusivity:** Build an AI-assisted commenting engine supporting real-time translation across Indian and international languages while protecting communities using multi-tiered spam and profanity defenses.
2. **Zero-Trust Media Streaming & Quota Protection:** Implement a cryptographically signed media pipeline utilizing short-lived tokens and database transaction locks to strictly enforce plan-based daily download limits.
3. **Reliable Monetization:** Integrate Razorpay Test Mode with strict HMAC-SHA256 signature verification, idempotent atomic activations, automated lifecycle cron jobs, and financial receipt generation.
4. **Context-Aware Security & Ergonomics:** Deliver an adaptive security system that automatically activates Light Mode during morning hours (05:00 to 11:59 IST) and Dark Mode at night, challenges unrecognized login parameters with a 6-digit OTP, and empowers users with remote session revocation.
5. **Decoupled Player Experience:** Engineer a 100% custom HTML5 player architecture featuring $\pm$10s seek stepping, variable playback rates, cross-tab single-playback arbitration, and cue-aligned subtitles.
6. **Collaborative Calling Engine:** Construct an in-app conferencing engine supporting 1-to-1 mentorship and group webinar room capacities, designed for LiveKit cloud SFU scaling while providing a zero-configuration WebRTC P2P fallback for small groups (2–4 participants).

---

## 5. Technology Stack

### Frontend Technology Stack
- **Core Library:** React 19.0.0 (Utilizing modern Hooks, concurrent rendering, and context providers).
- **Language:** TypeScript 5.7+ (Strict type enforcement, zero `any` allowance in domain models).
- **Build Tooling:** Vite 6.0 (High-speed Hot Module Replacement and Rollup bundling).
- **Styling & Design System:** Tailwind CSS 3.4 (Utility-first CSS, custom Dark/Light color schemes, accessible contrast ratios).
- **Icons & UI Primitives:** Lucide React (Tree-shakeable feather-style SVG iconography).
- **Real-Time Client:** LiveKit Client SDK (`livekit-client` v2.6+) & native WebRTC `RTCPeerConnection` API.
- **Testing:** Vitest 2.1+, Testing Library React, JSDOM environment.

### Backend Technology Stack
- **Runtime Environment:** Node.js (Pinned: `22.23.5` in `.nvmrc` and `.node-version`; host execution shell: `22.20.0`).
- **Web Framework:** Express 4.21+ (Modular routing, layered controllers, centralized error handling).
- **Language:** TypeScript 5.7+ (Compiled to clean ECMAScript modules).
- **Database Access:** Prisma ORM 5.22+ (Declarative schema definitions, type-safe queries, migration tracking).
- **Database Engine:** PostgreSQL 16+ (ACID compliance, Row-Level Locking, Advisory Locks).
- **Payment Processing:** Razorpay Node.js SDK (Order initialization, payment verification in Test Mode).
- **Cryptography & Security:** Native Node.js `crypto` module (HMAC-SHA256, `timingSafeEqual`, AES-256-GCM).
- **Scheduling:** `node-cron` (CRON syntax scheduled jobs with IANA timezone support).
- **Testing Framework:** Vitest 2.1+ with native Node test runners.

---

## 6. System Architecture

Vidora adopts a modular, decoupled client-server architecture. The frontend Single Page Application (SPA) communicates with the backend RESTful API over HTTPS and coordinates real-time state using WebRTC and HTTP signaling channels.

```mermaid
flowchart TD
    subgraph Client["Frontend Client (React 19 + TypeScript + Vite)"]
        UI["UI Layer (Tailwind CSS + Lucide)"]
        Router["Application Router & Route Guards"]
        State["State Hooks & Context Providers"]
        Coord["Cross-Tab Playback Coordinator"]
        LiveKitClient["LiveKit / WebRTC Client"]
    end

    subgraph Gateway["API & Security Layer (Express)"]
        CORS["CORS & Security Headers Middleware"]
        RateLimit["Rate Limiting & Abuse Prevention"]
        AuthMid["JWT Authentication & Role Middleware"]
        RouterAPI["REST API Router (/api/v1)"]
    end

    subgraph Services["Core Domain Service Layer"]
        CommentSvc["Comment & Translation Service"]
        DownloadSvc["Download & Quota Service"]
        SubSvc["Subscription & Billing Service"]
        AuthSvc["Auth & Security Service"]
        MediaSvc["Media Proxy & Token Service"]
        CallSvc["Meeting Signaling & LiveKit Service"]
    end

    subgraph Data["Persistence & Storage Layer"]
        Prisma["Prisma ORM 5.22 (28 Models)"]
        PG[(PostgreSQL 16 Database)]
        AdvLocks["PostgreSQL Advisory Locks"]
    end

    subgraph External["External Cloud Services (Test & Fallback)"]
        RZP["Razorpay Gateway (Test Mode)"]
        LK["LiveKit Cloud SFU (Optional / P2P Fallback)"]
        Bhasini["Bhasini / LibreTranslate AI"]
        MailServer["SMTP / Resend Email Service"]
    end

    UI --> Router --> State
    State --> Gateway
    Coord -.-> UI
    LiveKitClient <--> LK
    LiveKitClient <--> CallSvc

    Gateway --> CORS --> RateLimit --> AuthMid --> RouterAPI
    RouterAPI --> Services

    CommentSvc --> Bhasini
    SubSvc --> RZP
    AuthSvc --> MailServer

    Services --> Prisma
    DownloadSvc --> AdvLocks
    SubSvc --> AdvLocks
    Prisma --> PG
    AdvLocks --> PG
```

---

## 7. Frontend Architecture

The frontend follows a component-driven, feature-sliced architectural pattern:
- **`src/pages/`**: Root page containers managing lifecycle, page routing, and primary layout composition (`CoursesPage`, `WatchPage`, `CallsPage`, `ProfilePage`, `SecuritySettingsPage`).
- **`src/components/`**: Reusable presentation and behavioral widgets partitioned by domain:
  - `comments/`: `CommentSection`, `CommentCard`, `CommentInput`, `CommentSortDropdown`, `ReportModal`.
  - `video/`: `VideoPlayer`, `PlaybackControls`, `ProgressBar`, `SubtitleOverlay`, `SpeedSelector`.
  - `calls/`: `ParticipantVideoGrid`, `CallControls`, `DeviceSelectorModal`, `ChatSidebar`, `FileSharePanel`.
  - `security/`: `SecurityDashboard`, `SessionList`, `TrustedDeviceList`, `ThemeToggle`.
- **`src/services/`**: API communication abstractions, token management, and local caching logic (`apiClient.ts`, `themePreference.ts`, `commentService.ts`).
- **`src/hooks/`**: Custom React hooks encapsulating complex UI logic (`useMediaStream`, `useSpeakingDetector`, `useSinglePlayback`, `useTheme`).

```mermaid
graph LR
    subgraph View["View Layer"]
        Pages["Pages (WatchPage, CallsPage)"]
        Components["Components (VideoPlayer, CommentList)"]
    end

    subgraph Logic["Logic & State"]
        Hooks["Custom Hooks (useSinglePlayback, useTheme)"]
        Contexts["Context Providers (AuthContext, ThemeContext)"]
    end

    subgraph Integration["Integration & Adapters"]
        APIClient["API Client (Axios / Fetch Adapter)"]
        WebRTCAdapt["WebRTC / LiveKit Client Adapter"]
        StorageAdapt["Storage & BroadcastChannel Adapter"]
    end

    Pages --> Components
    Components --> Hooks
    Hooks --> Contexts
    Contexts --> Integration
    Integration --> BackendAPI["Backend REST Endpoints"]
```

---

## 8. Backend Architecture

The backend implements a clean three-tier architecture ensuring separation of concerns, testability, and maintainability:
1. **Routing & Transport Tier (`src/routes/`)**: Declares REST endpoints, binds path parameters, and attaches route-specific middleware (authentication, rate limits, schema validation).
2. **Controller Tier (`src/controllers/`)**: Handles request extraction, Zod input validation, response formatting, and HTTP status codes.
3. **Service Tier (`src/services/`)**: Encapsulates core business rules, transactional boundaries, external API integrations, and database operations.
4. **Data Access Tier (`prisma/`)**: Schema definitions, auto-generated TypeScript clients, connection pooling, and 30 migration history directories present in the repository.

```mermaid
sequenceDiagram
    autonumber
    actor User as Client Application
    participant Route as Express Router
    participant Mid as Auth Middleware
    participant Ctrl as Domain Controller
    participant Svc as Business Service
    participant DB as PostgreSQL (Prisma)

    User->>Route: HTTP POST /api/v1/downloads/:lessonId
    Route->>Mid: Verify Authorization Header (JWT)
    Mid-->>Route: Authenticated (userId, role)
    Route->>Ctrl: invoke downloadLessonController(req, res)
    Ctrl->>Svc: requestDownloadAuthorization(userId, lessonId)
    critical Transaction & Advisory Lock
        Svc->>DB: pg_advisory_xact_lock(userId, dayKey)
        Svc->>DB: Query User Subscription & Daily Download Count
        alt Quota Exceeded
            Svc-->>Ctrl: Throw QuotaExceededError (429)
            Ctrl-->>User: HTTP 429 Daily Limit Reached
        else Quota Available
            Svc->>DB: Insert Download Record (Status: AUTHORIZED)
            Svc->>Svc: Generate 5-Minute Signed JWT Media Token
            Svc-->>Ctrl: Return Signed URL
            Ctrl-->>User: HTTP 200 { downloadUrl: "/api/v1/downloads/file/:token" }
        end
    end
```

---

## 9. Database Design and Relationships

The Vidora database schema is defined in Prisma ORM (`backend/prisma/schema.prisma`) targeting PostgreSQL 16. It includes **28 distinct models** covering users, content hierarchy, commenting, downloads, subscriptions, security metadata, and conferencing.

The repository maintains **30 migration directories** in `backend/prisma/migrations/`, representing the evolution of the schema. In any target PostgreSQL database, migration application is governed via `npx prisma migrate deploy`.

```mermaid
erDiagram
    User ||--o{ Enrollment : has
    User ||--o{ Subscription : owns
    User ||--o{ Download : records
    User ||--o{ Comment : writes
    User ||--o{ CommentReaction : expresses
    User ||--o{ CommentReport : submits
    User ||--o{ Session : maintains
    User ||--o{ TrustedDevice : trusts
    User ||--o{ LoginRecord : logs
    User ||--o{ MeetingParticipant : joins

    Course ||--|{ Lesson : contains
    Course ||--o{ Enrollment : includes
    Lesson ||--o{ LessonSubtitle : provides
    Lesson ||--o{ LessonProgress : tracks
    Lesson ||--o{ Download : enables
    Lesson ||--o{ Comment : hosts

    Comment ||--o{ CommentReaction : receives
    Comment ||--o{ CommentReport : flags
    Comment ||--o{ CommentRevision : tracks
    Comment ||--o{ CommentTranslation : caches
    Comment ||--o{ CommentMention : mentions
    Comment ||--o{ Comment : replies

    Meeting ||--|{ MeetingParticipant : includes
    Meeting ||--o{ MeetingChat : retains
    Meeting ||--o{ MeetingFile : stores

    User {
        string id PK
        string email UK
        string username UK
        string passwordHash
        string plan
        string theme
        string preferredLanguage
        datetime createdAt
    }

    Subscription {
        string id PK
        string userId FK
        string plan
        string status
        string razorpayOrderId UK
        string razorpayPaymentId UK
        int amountPaise
        datetime currentPeriodStart
        datetime currentPeriodEnd
    }

    Download {
        string id PK
        string userId FK
        string lessonId FK
        string status
        string signedToken
        string clientIp
        datetime downloadedAt
    }

    Comment {
        string id PK
        string lessonId FK
        string userId FK
        string parentId FK
        string content
        string language
        string status
        int revisionVersion
        datetime createdAt
        datetime updatedAt
    }

    Meeting {
        string id PK
        string hostUserId FK
        string meetingType
        string roomStatus
        datetime startedAt
        datetime endedAt
    }
```

The 28 Prisma models declared in `backend/prisma/schema.prisma` are:
1. `User` (core user profile, active plan, theme, preferred language)
2. `Course` (course catalog metadata)
3. `Lesson` (individual video lessons with external/hosted sources)
4. `LessonSubtitle` (WebVTT subtitle tracks)
5. `Enrollment` (user-course relationship)
6. `LessonProgress` (percentage and watch-interval tracking)
7. `DailyWatchUsage` (watch time quotas)
8. `Comment` (multilingual discussion threads)
9. `CommentReaction` (likes and dislikes)
10. `CommentReport` (user reports with categorized reasons)
11. `CommentRevision` (revision history for edited comments)
12. `CommentModerationAction` (audit log of moderator decisions)
13. `CommentMention` (`@username` parsing and mention tracking)
14. `CommentTranslation` (cached translations)
15. `Subscription` (Razorpay orders, active plan, billing periods)
16. `Download` (quota tracking, signed tokens, client IP, status)
17. `LoginRecord` (device metadata, IP, geo-location audit)
18. `LoginChallenge` (HMAC-hashed 6-digit OTP codes and expiry)
19. `TrustedDevice` (30-day device fingerprint certificates)
20. `Session` (active session tokens and device revocation)
21. `SecurityNotification` (unrecognized login alerts)
22. `Notification` (mention and announcement feed)
23. `NotificationOutbox` (transactional email outbox)
24. `Meeting` (video room metadata, type, status)
25. `MeetingParticipant` (joined users, roles, in-call status)
26. `MeetingChat` (encrypted in-call text messages)
27. `MeetingFile` (encrypted shared files)
28. `MeetingRecording` (optional recording metadata)

---

## 10. Implementation of All Six Internship Requirements

### Requirement 1: Advanced Multilingual Commenting System

The commenting system is engineered to foster multilingual community engagement while preserving discussion safety, integrity, and thread hierarchy.

#### Core Functional Capabilities
1. **Language Detection & Multilingual Translation:**
   - Detects input language dynamically using script range analysis (Unicode blocks for Kannada `\u0C80-\u0CFF`, Devanagari/Hindi `\u0900-\u097F`, Japanese Hiragana/Katakana/CJK `\u3040-\u30FF`, etc.) combined with n-gram statistical frequency.
   - Translation engine integrates with Bhasini (for Indian languages) and LibreTranslate / MyMemory (for international scripts), returning clean translations without wiping the original source text.
   - Translation failures return structured error payloads, enabling frontend retry buttons without displaying incorrect or blank strings.
2. **Comment Authoring, Metadata & Threading:**
   - Every comment displays the author's username, profile avatar, geographic location (country/city derived at posting), creation timestamp, and an `[edited]` status tag.
   - Supports 2-level threaded replies with parent-child foreign key associations.
   - `@username` parsing scans for valid active users, automatically recording `CommentMention` rows that produce user notifications once the comment is approved.
3. **Editing, Deletion & Optimistic Concurrency:**
   - Authors are permitted to edit or delete comments within a 15-minute time window (`COMMENT_EDIT_WINDOW_MINUTES = 15`).
   - Optimistic concurrency control is implemented via `revisionVersion`: any update payload must provide the active version number; if a simultaneous update has occurred, the request is rejected with HTTP 409 Conflict.
   - When a parent comment with existing replies is deleted, the content is replaced with `[deleted]` while preserving child replies, preventing orphaned sub-discussions.
4. **Automated Safety, Spam & Abuse Defenses:**
   - **Profanity & Leetspeak Filtering:** Employs NFKD Unicode normalization to strip accents, invisible zero-width characters, and leetspeak substitutions (e.g. `p0rn`, `sh!t`, `@$$`) before running regular expression pattern matching across an extensible multilingual blocklist.
   - **Spam & Flooding Prevention:** Automatically flags or blocks comments containing $>8$ emojis, $>50\%$ emoji density, $7+$ identical sequential characters, or repeated special punctuation.
   - **Link Protection:** Comprehensive URL pattern matching blocks unauthorized web addresses, IP addresses, and obfuscated domain names.
   - **CAPTCHA Challenge Gate:** If a user submits $\ge 3$ comments within 60 seconds, subsequent submissions require a verified Cloudflare Turnstile token or a short-lived cryptographic arithmetic challenge.
5. **Community Reporting & Administrative Moderation:**
   - Users can report comments with categorized reasons (`SPAM`, `HARASSMENT`, `OFFENSIVE`, `OTHER`).
   - Duplicate reports by the same user on the same comment are rejected with HTTP 409.
   - Comments with multiple reports enter an administrative moderation queue (`/comments/moderation/reports`) rather than being automatically deleted by dislikes.

---

### Requirement 2: Controlled Video Download Management

The download management system ensures that proprietary course media is accessed and stored strictly in compliance with active subscription tiers while guarding against parallel quota abuse.

```mermaid
flowchart TD
    Req([User Clicks Download]) --> Auth{Authenticated?}
    Auth -- No --> Err1[HTTP 401 Unauthorized]
    Auth -- Yes --> Sub{Active Plan Check}
    Sub -- Free --> Q1[Limit: 1 per day]
    Sub -- Bronze --> Q2[Limit: 5 per day]
    Sub -- Silver --> Q3[Limit: 15 per day]
    Sub -- Gold --> Q4[Limit: Unlimited]

    Q1 & Q2 & Q3 & Q4 --> Lock[Acquire PostgreSQL Advisory Lock]
    Lock --> CheckDup{Downloaded within 24h?}
    CheckDup -- Yes --> FreePass[Reuse Previous Authorization, 0 Quota Used]
    CheckDup -- No --> CheckQuota{Remaining Quota > 0?}
    CheckQuota -- No --> Err2[HTTP 429 Quota Exceeded]
    CheckQuota -- Yes --> Deduct[Record Download Row, Decrement Quota]

    FreePass & Deduct --> Sign[Sign 5-Minute JWT Media Stream Token]
    Sign --> Release[Release Advisory Lock]
    Release --> Resp[Return Protected Stream URL]
```

#### Core Functional Capabilities
1. **Subscription-Tiered Quota Allocation:**
   - **Free Tier:** 1 download per calendar day.
   - **Bronze Tier:** 5 downloads per calendar day.
   - **Silver Tier:** 15 downloads per calendar day.
   - **Gold Tier:** Unlimited daily downloads.
   - Daily quotas reset at 00:00:00 Indian Standard Time (IST).
2. **Concurrency Protection via PostgreSQL Advisory Locks:**
   - To prevent race conditions where parallel HTTP requests from the same user bypass the quota counter, the download service issues an application-level transaction lock:
     ```sql
     SELECT pg_advisory_xact_lock(hashtext(:userId), hashtext(:dayKey));
     ```
   - This serializes concurrent download initialization requests for the specific user and day key, ensuring exact quota enforcement under concurrency.
3. **24-Hour Same-Lesson Reuse:**
   - If a student re-downloads the same lesson within 24 hours of a previous successful download, the system reuses the existing download record without decrementing the student's daily quota.
4. **Short-Lived Signed JWT Streaming Tokens:**
   - Direct media storage URLs (e.g. S3, Cloudinary) are never exposed to the client.
   - The server issues a short-lived, cryptographically signed JWT token (5-minute expiration) encoding `userId`, `lessonId`, and `downloadId`.
   - The streaming endpoint `/api/v1/downloads/file/:token` verifies the token signature, re-checks user enrollment and plan validity, and streams the media using HTTP 206 Partial Content range requests.
5. **Download History & Failed Stream Recovery:**
   - The student profile includes a dedicated "Downloads" tab displaying video title, course name, file size, download date/time, and status (`AUTHORIZED`, `COMPLETED`, `FAILED`).
   - If a network interruption terminates the stream, the download is marked `FAILED`, allowing the student to retry the download without permanently burning a quota unit.

---

### Requirement 3: Comprehensive Subscription Management & Razorpay

The subscription system provides monetization capabilities integrated with **Razorpay Test Mode**, supporting plan upgrades, renewals, automated lifecycle management, and financial receipts.

```mermaid
sequenceDiagram
    autonumber
    actor Learner as Student Browser
    participant API as Vidora API Server
    participant RZP as Razorpay Gateway (Test Mode)
    participant DB as PostgreSQL Database

    Learner->>API: POST /api/v1/subscriptions/orders { plan: "BRONZE" }
    API->>API: Compute Amount: ₹199 -> 19900 paise
    API->>RZP: Create Order (amount: 19900, currency: "INR")
    RZP-->>API: Order Created { id: "order_test_..." }
    API-->>Learner: Return Order ID & Checkout Configuration

    Learner->>RZP: Open Razorpay Modal & Complete Test Payment
    RZP-->>Learner: Success { razorpay_payment_id, razorpay_signature }

    Learner->>API: POST /api/v1/subscriptions/verify { orderId, paymentId, signature }
    critical Atomic Verification & Activation
        API->>API: Compute Expected HMAC-SHA256 Signature using RAZORPAY_KEY_SECRET
        API->>API: crypto.timingSafeEqual(computed, signature)
        alt Signature Mismatch
            API-->>Learner: HTTP 400 Invalid Payment Signature
        else Signature Matches
            API->>DB: Acquire Advisory Lock ('subscription-order', orderId)
            API->>DB: Update Subscription to ACTIVE
            API->>DB: Update User.plan = "BRONZE"
            API->>DB: Set currentPeriodStart = now, currentPeriodEnd = now + 1 month
            API->>API: Generate Invoice VID-YYYYMMDD-XXXX
            API-->>Learner: HTTP 200 { success: true, plan: "BRONZE" }
        end
    end
```

#### Core Functional Capabilities
1. **Tiered Pricing Matrix:**
   - **Free:** ₹0 (Standard access, 1 download/day).
   - **Bronze:** ₹199 / month (Expanded access, 5 downloads/day).
   - **Silver:** ₹499 / month (All courses, 15 downloads/day).
   - **Gold:** ₹999 / month (All courses, unlimited downloads, priority mentorship).
   - *(Note: The database retains a successful ₹199 Bronze Test Mode payment record, which was preserved during all audit phases).*
2. **Integer Arithmetic & Razorpay Order Generation:**
   - Plan prices are maintained in integer Indian Rupee amounts and multiplied by 100 to yield exact integer paise (e.g. ₹199 becomes `19900` paise), avoiding floating-point rounding errors.
   - Order initialization registers an order with Razorpay's API and returns the signed order payload to the frontend checkout modal.
3. **Distinct Signature Verification Mechanisms (Checkout vs. Webhook):**
   - **Checkout Client Callback (`POST /api/v1/subscriptions/verify`):** Upon client modal payment completion, the backend verifies the signature of `${orderId}|${paymentId}` generated with `RAZORPAY_KEY_SECRET` using `crypto.timingSafeEqual`.
   - **Asynchronous Webhook Callback (`POST /api/v1/subscriptions/webhook`):** Server-to-server webhook events (e.g. `payment.captured`) verify the incoming `X-Razorpay-Signature` against an HMAC-SHA256 hash of the raw request payload buffer using `RAZORPAY_WEBHOOK_SECRET`. *(Note: While the webhook endpoint logic is fully implemented, live provider webhook delivery requires an internet-facing HTTPS endpoint and has not been tested via live external dispatch).*
4. **Idempotent Atomic Activation & Term Extensions:**
   - Payment activation is wrapped in a PostgreSQL advisory lock on the order ID, preventing duplicate activations if multiple checkout callbacks arrive simultaneously.
   - If an existing subscriber renews their plan prior to expiration, the system extends their term from the active `currentPeriodEnd` date rather than truncating remaining paid days.
5. **Automated Downgrade Scheduler:**
   - A background CRON scheduler executes daily at 00:05:00 Indian Standard Time (`Asia/Kolkata`).
   - The scheduler scans for active subscriptions where `currentPeriodEnd < NOW()` and atomically downgrades the associated `User.plan` to `FREE`, updating the subscription status to `EXPIRED`.
6. **Invoice Generation & Email Confirmation:**
   - Completed payments automatically generate a unique, formatted invoice number (`VID-YYYYMMDD-XXXX`).
   - Subscribers can view and download printable HTML payment receipts containing line-item tax breakdowns, payment IDs, and billing dates via `/api/v1/subscriptions/:id/invoice`.
   - Email receipts are dispatched through the configured mail adapter upon successful verification.

---

### Requirement 4: Login Security, Adaptive OTP & Time-Based Theming

The security and theming subsystem safeguards student accounts against credential-stuffing and unauthorized geographic access while providing automated visual ergonomics.

```mermaid
flowchart TD
    LoginReq([User Submits Email & Password]) --> Creds{Credentials Valid?}
    Creds -- No --> FailAuth[HTTP 401 Invalid Credentials]
    Creds -- Yes --> Fingerprint[Extract Metadata: IP, OS, Browser, Geo-City]

    Fingerprint --> KnownCheck{Known IP or Trusted Device < 30 Days?}
    KnownCheck -- Yes --> IssueJWT[Generate 1-Hour JWT & Session Record]
    IssueJWT --> ThemeCheck{Evaluate IST Time for Theme}

    KnownCheck -- No --> GenOTP[Generate 6-Digit Cryptographic OTP]
    GenOTP --> SaveChallenge[Save LoginChallenge: 10-min expiry, max 5 tries]
    SaveChallenge --> SendMail[Send OTP to Registered Email]
    SendMail --> ReturnChallenge[HTTP 200 { challengeRequired: true, challengeId }]

    ReturnChallenge --> SubmitOTP([User Submits 6-Digit OTP])
    SubmitOTP --> VerifyOTP{OTP Valid & Not Expired?}
    VerifyOTP -- No --> IncTry[Increment Attempts; Block after 5 fails]
    VerifyOTP -- Yes --> TrustOption{User Checked Trust Device?}
    TrustOption -- Yes --> SaveTrust[Save TrustedDevice Record for 30 Days]
    TrustOption -- No --> IssueJWT
    SaveTrust --> IssueJWT

    ThemeCheck --> LightMode[05:00:00 - 11:59:59 IST: Activate Light Theme]
    ThemeCheck --> DarkMode[12:00:00 - 04:59:59 IST: Activate Dark Theme]
```

#### Core Functional Capabilities
1. **IST Time-Based Automatic Theme Engine:**
   - The platform calculates the user's local time against the Indian Standard Time timezone offset (`UTC+5:30`).
   - **Light Mode Window:** Strictly active between **05:00:00 and 11:59:59 IST**.
   - **Dark Mode Window:** Strictly active from **12:00:00 to 04:59:59 IST**.
   - **User Override:** Users can override the automatic schedule via the profile/security settings (`AUTO`, `LIGHT`, `DARK`). Manual selections persist in `User.theme` and local storage.
2. **Device Fingerprinting & Geo-Location Auditing:**
   - Login requests parse the incoming `User-Agent` to extract browser family, browser version, operating system, device type, and hardware model.
   - The client IP is resolved through geo-IP lookup services to determine the connection's country, state, and city.
   - Login records are persisted to `LoginRecord` for security audits.
3. **Adaptive 6-Digit OTP Challenges:**
   - If an account login originates from an unrecognized IP address, unfamiliar browser, new device type, or different city, the system creates a `LoginChallenge`.
   - A cryptographically random 6-digit numeric token is generated and hashed using HMAC-SHA256 before storage.
   - The challenge enforces a 10-minute validity window, a 60-second resend cooldown, and a maximum of 5 verification attempts before invalidation.
   - *(Note: In automated tests, the email adapter is mocked; live email delivery to an external QA inbox remains pending SMTP configuration).*
4. **30-Day Trusted Device Exemption:**
   - Upon successful OTP verification, users can elect to trust the current device.
   - The server creates a `TrustedDevice` record storing the device signature, exempting subsequent logins on that device from OTP prompts for 30 days (`trustedUntil = NOW() + 30 days`).
5. **Active Session Management & Remote Revocation:**
   - Every successful login registers an active `Session` tracking IP, user agent, login timestamp, and last activity.
   - Users can inspect all active sessions on the Security Dashboard (`/security/sessions`).
   - Users can remotely terminate specific sessions or revoke all other active sessions (`DELETE /security/sessions/others`), invalidating tokens across lost or public devices.

---

### Requirement 5: Customized HTML5 Video Player

The video player is built as a custom React component shell around the native HTML5 `<video>` element, disabling native browser controls in favor of an accessible, feature-rich interface.

```mermaid
stateDiagram-v2
    [*] --> Idle: Mount Player
    Idle --> Loading: Load Signed Media Token
    Loading --> Ready: Media Metadata Loaded
    Ready --> Playing: User Clicks Play
    Playing --> Paused: User Clicks Pause / Spacebar
    Paused --> Playing: Resume Playback

    Playing --> Seeking: Seek Left / Right (+/- 10s)
    Seeking --> Playing: Buffer & Resume

    Playing --> CoordinatedPause: Another Tab Begins Playback
    CoordinatedPause --> Paused: Received BroadcastChannel Message

    Playing --> Completed: Watched >= 90% of Lesson Duration
    Completed --> [*]: Emit onLessonComplete Event
```

#### Core Functional Capabilities
1. **Decoupled Custom UI Shell:**
   - The native player controls are disabled (`controls={false}`).
   - Custom overlay components provide play/pause buttons, a scrubbable buffered progress bar, elapsed/remaining time displays, volume/mute sliders, and settings popups.
2. **Precise Micro-Seeking ($\pm$10 Seconds):**
   - Forward and rewind buttons adjust playback time by exactly 10 seconds (`SEEK_FORWARD_SECONDS = 10`, `SEEK_BACKWARD_SECONDS = 10`).
   - Keyboard shortcuts (`ArrowLeft` and `ArrowRight`) execute identical 10-second steps. Shift-modified shortcuts execute larger 30-second and 60-second jumps.
3. **Multi-Rate Playback Engine:**
   - Supports 7 speed presets: `0.5x`, `0.75x`, `1.0x` (default), `1.25x`, `1.5x`, `1.75x`, and `2.0x`.
   - Speeds can be selected via a quick-access UI popup or toggled using keyboard shortcuts (`[` to slow down, `]` to speed up).
4. **Cross-Browser Fullscreen & Picture-in-Picture (PiP):**
   - Abstraction wrappers normalize vendor prefixes (`requestFullscreen`, `webkitRequestFullscreen`, `mozRequestFullScreen`, `msRequestFullscreen`).
   - Picture-in-Picture integration permits students to detach the video stream into a floating desktop window while browsing lesson notes.
5. **Cross-Tab Single Playback Coordinator:**
   - To eliminate the annoyance of multiple video lessons playing simultaneously across browser tabs, Vidora implements a cross-tab playback coordinator:
     - When playback begins, the player broadcasts an `ACTIVE_PLAYBACK_START` message over a dedicated `BroadcastChannel("vidora_player_channel")`.
     - A fallback `localStorage` event listener ensures synchronization across older browser instances.
     - Any other active Vidora player tab receiving this message immediately pauses playback.
6. **Watch Progress Tracking & 90% Threshold Completion:**
   - The player periodically sends watch interval heartbeats to `/api/v1/courses/progress/:lessonId`.
   - The backend tracks unique watched intervals; once the student covers $\ge 90\%$ of the lesson duration, the lesson is marked `COMPLETED` in `LessonProgress`.
7. **Synchronized WebVTT Subtitles:**
   - Supports multi-track WebVTT (`.vtt`) subtitles.
   - The verified `01-python-basics.vtt` subtitle track features 25 precisely timed, non-overlapping cues covering all 180 words of the lesson narration, bounded within the 99.88s media file duration.
   - *(Note: Text coverage, cue order, and timing boundaries are mathematically verified via automated Vitest tests; subjective human auditory listening in a live browser remains pending).*

---

### Requirement 6: Real-Time Video Calling and Collaboration

The conferencing module provides virtual classrooms and 1-on-1 mentorship calls, supporting video/audio controls, screen sharing, encrypted chat, and in-call file transfers.

```mermaid
flowchart TD
    subgraph Signaling["Signaling & Room Creation"]
        Host([Meeting Host]) --> CreateRoom[Create Meeting: One-to-One / Group]
        CreateRoom --> AllocRoom[Allocate Room ID & Process Signaling State]
        AllocRoom --> ConfigCheck{LiveKit Configured in .env?}
    end

    subgraph LiveKitMode["Mode A: LiveKit SFU Cloud (Scalable)"]
        ConfigCheck -- Yes --> IssueToken[Generate LiveKit Access Token]
        IssueToken --> ConnectSFU[Connect to LiveKit Cloud Room]
        ConnectSFU --> SFUPub[Publish Audio/Video/Screen to SFU Server]
    end

    subgraph P2PMode["Mode B: WebRTC P2P Mesh Fallback (2-4 Peers)"]
        ConfigCheck -- No --> SignalPoll[Long-Polling HTTP Signaling]
        SignalPoll --> ExchOffer[Exchange SDP Offer / Answer & ICE Candidates]
        ExchOffer --> MeshConnect[Establish Direct Peer-to-Peer RTCPeerConnection]
    end

    subgraph InCallFeatures["In-Call Collaborative Features"]
        MediaControls[Mic / Camera Track Toggling]
        ScreenShare[Bidirectional Screen Sharing]
        E2EEChat[256-bit AES-GCM Encrypted Chat & Files]
        SpeakingDetect[Web Audio API RMS Speaking Indicator]
    end

    SFUPub --> InCallFeatures
    MeshConnect --> InCallFeatures
```

#### Core Functional Capabilities & Scalability Trade-offs
1. **Meeting Topology & Architectural Scaling Boundaries:**
   - **One-to-One Meeting:** Capped at 2 participants, ideal for 1-on-1 code reviews and mentorship.
   - **Group Meeting:** Room capacity in code allows up to 50 participants (`MAX_GROUP_PARTICIPANTS = 50`), designed for integration with a LiveKit Selective Forwarding Unit (SFU).
   - **P2P Mesh vs. SFU Scalability Distinction:** In the default zero-configuration WebRTC P2P fallback, each participant must establish direct bidirectional media connections to every other peer ($N \times (N-1) / 2$ connections). This creates severe CPU and upload bandwidth bottlenecks on client devices. P2P mesh is practically suitable only for **2 to 4 participants**. High-density group calls require LiveKit cloud SFU routing. Note that a 50-participant call was not practically tested, and P2P mesh cannot reliably support 50 participants.
2. **Dual-Engine Architecture (LiveKit SFU + P2P Fallback):**
   - **LiveKit Cloud SFU:** When `LIVEKIT_URL`, `LIVEKIT_API_KEY`, and `LIVEKIT_API_SECRET` are configured, clients publish media upstream to the SFU server, which manages adaptive downlink routing.
   - **WebRTC P2P Mesh Fallback:** In the absence of LiveKit credentials, the system automatically falls back to direct peer-to-peer WebRTC connections with HTTP long-polling signaling and public STUN servers.
3. **Hardware Track Management & Mobile Camera Cycling:**
   - Local tracks are toggled using native MediaStreamTrack interfaces (`track.enabled = false`), ensuring hardware indicators turn off when muting.
   - Mobile devices support toggling between `"user"` (front-facing) and `"environment"` (rear-facing) cameras via `buildMediaConstraints()`.
4. **Screen Sharing Lifecycle:**
   - Allows participants to capture desktop displays via `navigator.mediaDevices.getDisplayMedia()`.
   - The interface provides a bidirectional toggle button (`"Share screen"` / `"Stop sharing"`) with active state synchronization across remote participant tiles.
5. **Web Audio API RMS Speaking Indicators:**
   - An audio context analyser measures RMS sound energy from the microphone stream without outputting audio to local speakers (preventing feedback loops).
   - Participants who are speaking display an illuminated green ring around their video tile.
6. **Payload-Specific AES-GCM Encryption (Chat & Files):**
   - When participants join using an invitation link containing a 256-bit key in the URL fragment (`#e2ee=...`), in-call text chat messages and shared files are encrypted client-side in the browser using **AES-GCM 256-bit encryption**.
   - Encrypted chat messages are stored with an `enc:v1:` prefix, and file payloads are stored with a `VDF1` header. The server never possesses the decryption key.
   - **Encryption Scope Clarification:** This AES-GCM encryption applies specifically to chat messages and file transfers. Audio and video streams utilize standard WebRTC DTLS-SRTP transport encryption; custom frame-level end-to-end encryption for audio/video media was not tested or implemented in the P2P fallback.
   - File sharing enforces a strict 10MB file size ceiling and rejects dangerous executable extensions (`.exe`, `.sh`, `.bat`, `.cmd`).
7. **Session State Restoration & Reconnection:**
   - If a student refreshes their browser during an active call, the browser naturally tears down the DOM and existing WebRTC `RTCPeerConnection` instances.
   - Vidora restores the active call session by reading cached room identifiers and credentials from `sessionStorage`.
   - The client automatically re-enters the room, re-registers with the signaling server, and renegotiates new peer connections without forcing the user back to the lobby or resetting the meeting start timestamp.

---

## 11. Security Implementation

Vidora enforces defense-in-depth across the entire application stack:

| Layer | Security Mechanism | Technical Implementation Detail |
|---|---|---|
| **Authentication** | JSON Web Tokens (JWT) | Signed with high-entropy secret; 1-hour expiration; verified on every protected route. |
| **Password Storage** | Argon2 / Bcrypt Hashing | Passwords hashed with high work factors; plain text passwords never logged or persisted. |
| **Financial Security** | Timing-Safe HMAC Signatures | Checkout signature (`${orderId}\|${paymentId}`) verified with `RAZORPAY_KEY_SECRET`; webhook payload verified with `RAZORPAY_WEBHOOK_SECRET` via `crypto.timingSafeEqual`. |
| **Race-Condition Defense** | PostgreSQL Advisory Locks | `pg_advisory_xact_lock` used for download quota deductions and subscription activations. |
| **Abuse & DoS Gating** | Multi-Tier Rate Limiting | IP and user-based limits on login (5 attempts), comments (rapid post CAPTCHA), and downloads. |
| **Content Moderation** | Unicode & Leetspeak Filters | NFKD normalization removes obfuscation; regex blocks offensive terms, links, and spam. |
| **Media Protection** | Short-Lived Signed Tokens | 5-minute expiry JWT tokens prevent unauthorized video link sharing or scraping. |
| **Transport Security** | CORS & Security Headers | Strict origin whitelisting in production, `X-Content-Type-Options: nosniff`, and secure cookie flags. |
| **In-Call Data Encryption** | AES-GCM 256-bit | Client-side encryption for in-call text chat and file transfers using URL fragment keys (`#e2ee=...`). |

---

## 12. API Design and Integration

The REST API is structured under the `/api/v1` namespace, following standard HTTP status conventions:

| Route Prefix | Key Endpoints | Purpose | Authorization |
|---|---|---|---|
| `/auth` | `POST /register`, `POST /login`, `POST /verify-otp`, `GET /me` | User registration, authentication, and adaptive OTP challenge verification. | Public / Bearer Token |
| `/comments` | `GET /lessons/:id`, `POST /lessons/:id`, `PATCH /:id`, `DELETE /:id`, `POST /:id/translate` | Multilingual comment CRUD, inline translation, reactions, and reports. | Enrolled Learner / Moderator |
| `/downloads` | `GET /usage`, `GET /history`, `POST /:lessonId`, `GET /file/:token` | Quota checks, download history, signed token issuance, and media streaming. | Authenticated Learner |
| `/subscriptions` | `GET /plans`, `POST /orders`, `POST /verify`, `GET /history`, `GET /:id/invoice` | Plan catalog, Razorpay order generation, signature verification, and invoices. | Authenticated User |
| `/security` | `GET /account`, `GET /sessions`, `DELETE /sessions/:id`, `PATCH /theme` | Security overview, session revocation, trusted devices, and theme persistence. | Authenticated User |
| `/courses` | `GET /`, `GET /:id`, `POST /:id/enroll`, `GET /stream/:token`, `POST /progress/:id` | Course catalog, video lesson streaming, and watch progress tracking. | Authenticated / Enrolled |
| `/calls` | `POST /rooms`, `GET /rooms/:id`, `POST /rooms/:id/join`, `GET /:id/ice-config` | Meeting creation, WebRTC signaling exchange, STUN/TURN config, and LiveKit tokens. | Authenticated User |

---

## 13. Automated Testing and Verification

### Test Suite Execution Summary

Vidora maintains an automated testing harness executed via Vitest and Node.js test runners:

| Test Domain | Test Suites | Total Tests | Passed | Failed | Blocked |
|---|:---:|:---:|:---:|:---:|:---:|
| **Frontend Unit & Component Tests** | 45 | 443 | 443 | 0 | 0 |
| **Backend Unit & Service Tests** | 47 | 408 | 408 | 0 | 0 |
| **Backend Integration Test Suites** | 13 | N/A | 0 | 0 | 13* |
| **Total Automated Tests** | **105** | **851** | **851** | **0** | **13** |

*\*Note on Integration Test Suites:* As established in Phase 2, the 13 backend integration test files failed due to the Windows sandbox environment policy `WSAEACCES` (`[WinError 10013]`), which restricts outbound TCP `connect()` to loopback (`127.0.0.1`), preventing `supertest` from connecting to ephemeral HTTP ports and Prisma from connecting to PostgreSQL at `localhost:5432`. These suites are classified strictly as **BLOCKED by sandbox isolation**, not as application defects.

### Build Verification Results
- **Frontend Production Build:** `npm run build --prefix frontend` executes `tsc -b && vite build` and generates the production asset bundle with **zero errors**.
- **Backend Production Build:** `npm run build --prefix backend` executes `tsc` and outputs clean CommonJS/ESM modules with **zero errors**.

---

## 14. Phase 2 Defects Identified and Corrected

During the Phase 2 targeted engineering audit, deep inspections of high-risk call controls revealed two genuine UI/state synchronization defects, which were remediated and verified:

### Defect 1: Screen Share Video Grid Status Synchronization
- **File:** `frontend/src/pages/CallsPage.tsx`
- **Symptom:** When a participant turned off their webcam while actively screen sharing, their video tile rendered a static avatar placeholder rather than displaying the live screen broadcast.
- **Root Cause:** The tile's `isCameraOff` flag evaluated solely the webcam status (`!localCameraEnabled`), ignoring active screen share state.
- **Remediation:** Updated lines 1614 and 1630 to account for screen sharing:
  ```typescript
  isCameraOff: !localCameraEnabled && !sharing,
  // For remote participants:
  isCameraOff: Boolean(p.cameraOff) && !Boolean(meeting.screenSharingUserIds?.includes(p.userId)),
  ```
- **Verification:** Verified via `ParticipantVideoGrid.test.ts` and `CallsPage` test suite.

### Defect 2: Screen Sharing Button State Toggle
- **File:** `frontend/src/pages/CallsPage.tsx`
- **Symptom:** The screen sharing action button had a hardcoded `disabled={sharing}` attribute, preventing users from clicking the button to stop an active screen share.
- **Root Cause:** Button lacked a bidirectional toggle handler.
- **Remediation:** Replaced the one-way action with a bidirectional handler:
  ```tsx
  <button
    type="button"
    aria-pressed={sharing}
    onClick={() => void (sharing ? stopSharing() : shareScreen())}
    disabled={!sharing && participantScreenSharingBlocked}
  >
    {sharing ? "Stop sharing" : participantScreenSharingBlocked ? "Screen sharing disabled" : "Share screen"}
  </button>
  ```
- **Verification:** Verified via `livekitCallClient.test.ts` (16 passing tests).

---

## 15. Challenges Encountered and Solutions

1. **Race Conditions in Daily Quota Enforcement:**
   - *Challenge:* Simultaneous download requests from the same user could execute concurrent reads before a download record was inserted, allowing quota bypass.
   - *Solution:* Implemented PostgreSQL transaction-scoped advisory locks (`pg_advisory_xact_lock`) keyed to the user ID and calendar day hash, serializing requests at the database engine level.
2. **Double-Spending & Replay Attacks in Subscription Payments:**
   - *Challenge:* Network retries or rapid user clicks could submit the same Razorpay payment ID multiple times.
   - *Solution:* Created database-level unique constraints on `razorpayPaymentId` and wrapped verification in advisory transaction locks, guaranteeing idempotent activations.
3. **Cross-Tab Audio Conflicts:**
   - *Challenge:* Learners opening multiple course lessons in separate browser tabs experienced overlapping audio streams.
   - *Solution:* Engineered the `vidoraPlaybackCoordinator` utilizing the HTML5 `BroadcastChannel` API and `localStorage` storage events to pause background players whenever a new player initiates playback.
4. **Obfuscated Profanity and Leetspeak Bypass:**
   - *Challenge:* Users bypass basic word filters using zero-width spaces, diacritics, and numeric leetspeak substitutions (e.g. `sh!t`, `b1tch`).
   - *Solution:* Applied Unicode NFKD normalization to collapse decomposed characters, stripped non-printable glyphs, and applied regex normalization prior to dictionary matching.

---

## 16. External Service Configuration and Deployment Requirements

For demonstration and testing purposes, Vidora operates using **Razorpay Test Mode** and local fallback engines. For production deployment, administrators configure the following parameters in `backend/.env`:

### 1. Razorpay Payment Gateway (Test Mode for Demos)
- `RAZORPAY_KEY_ID`: Razorpay Test Mode Key ID (`rzp_test_...`).
- `RAZORPAY_KEY_SECRET`: Razorpay Test Mode Key Secret.
- `RAZORPAY_WEBHOOK_SECRET`: Webhook secret token configured in the Razorpay Dashboard -> Webhooks.
- `API_PUBLIC_URL`: Public HTTPS origin (e.g. via Cloudflare Tunnel or domain) mapped to `/api/v1/subscriptions/webhook`.
- *(Security Note: Never configure or expose Razorpay Live Mode credentials (`rzp_live_...`) for an internship demonstration).*

### 2. LiveKit Cloud SFU Conferencing (Optional)
- `LIVEKIT_URL`: LiveKit server WebSocket endpoint (e.g. `wss://vidora.livekit.cloud`).
- `LIVEKIT_API_KEY`: LiveKit project API key.
- `LIVEKIT_API_SECRET`: LiveKit project API secret.
- *(Fallback Note: Without these credentials, Vidora automatically operates on its built-in WebRTC P2P mesh fallback).*

### 3. Email Delivery (OTP & Payment Receipts)
- `EMAIL_PROVIDER`: Set to `smtp` or `resend`.
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_SECURE`: Required if routing through an SMTP relay.
- `RESEND_API_KEY`, `EMAIL_FROM`: Required if routing through Resend API.
- `QA_EMAIL_TO`: Authorized test mailbox for development environment delivery checks.

### 4. Media Storage & NAT Traversal
- `DOWNLOAD_ALLOWED_HOSTS`: Comma-separated list of trusted hostnames for hosted course media (e.g. `res.cloudinary.com`).
- `CALL_STUN_URL`, `TURN_URLS`, `TURN_SHARED_SECRET`: Production coturn credentials to facilitate NAT traversal across restrictive firewalls.

---

## 17. Current Limitations

In adherence to strict engineering honesty, the following operational boundaries are documented:
1. **Automated vs. Manual Audio Listening:** While the WebVTT subtitle track (`01-python-basics.vtt`) has been mathematically verified via automated tests (25 cues, 180 words, non-overlapping, strictly within the 99.88s audio bounds), subjective human auditory listening in a live browser has not been performed in this automated environment.
2. **Two-Device Video Calling:** Video calling tracks and state synchronization pass all automated unit and client mock tests. However, an end-to-end multi-device physical hardware call (involving two independent physical cameras and microphones) requires manual multi-browser execution and remains pending.
3. **Webhook Endpoint Reachability:** The Razorpay Bronze Test Mode payment is recorded and active in the database. Live incoming webhook callbacks require an internet-facing HTTPS reverse proxy.
4. **Local Loopback Sandbox Restriction:** As documented, 13 backend integration test files require execution in an environment that permits outbound loopback TCP connections (`127.0.0.1`).
5. **Video Call Mesh Density:** The zero-configuration WebRTC fallback is architecturally limited to 2 to 4 peers due to mesh connection density; large group webinars require an active LiveKit SFU server.

---

## 18. Future Enhancements

1. **AI-Powered Automated Video Chaptering:** Implement speech-to-text models (e.g. Whisper) to automatically generate navigable video chapters and interactive transcripts directly from uploaded lesson audio.
2. **Distributed Redis Limiter & Signaling:** Upgrade the process-memory signaling and rate-limiting stores to distributed Redis clusters to support horizontal scaling across multi-region backend nodes.
3. **LiveKit Egress Server Recording:** Connect LiveKit Egress services to transcode and persist group video calls directly to cloud storage buckets for on-demand playback.
4. **Push Notification Service Worker:** Implement Web Push API service workers to alert students of comment mentions and upcoming live mentorship sessions even when the browser tab is closed.

---

## 19. Compliance Archive Verification (`vidora-audit.zip`)

For external compliance and evaluator source-code inspection, a clean ZIP archive was generated at the project root:
- **Archive Path:** `C:\Users\hitha\Documents\vidora-platform\vidora-audit.zip`
- **Archive Size:** 785,621 bytes (767 KB)
- **Included Files:** 316 source files (All frontend/backend source, tests, Prisma migrations, configurations, and documentation).
- **Excluded Items:** `node_modules`, `dist`, `.git`, media assets (`.mp4`, `.mp3`), logs, and `.env` credentials.
- **Cryptographic Hash (SHA-256):** `e18fe2ec76201b5b6e94e51bf51d6f268315cb6b3c057935451bf25d0ac22d5e`
- **Integrity Status:** Verified (CRC-32 verified across all entries; zero decompression errors).

---

## 20. Conclusion

The Vidora Video Learning & Collaborative Platform successfully implements all six original internship requirements: multilingual commenting, controlled video downloads, subscription management with Razorpay Test Mode, login security with time-based themes, a customized HTML5 player, and real-time video conferencing.

The implementation is verified by **851 passing automated tests** (443 frontend, 408 backend unit) and clean production builds with zero compilation errors on both frontend and backend. External provider integrations (such as live webhook delivery, LiveKit cloud SFU, and live SMTP email delivery) and manual physical checks (two-device video calls and auditory subtitle listening) remain documented as pending live hardware verification.

With complete requirement traceability, structured architectural design, and an isolated source-code compliance package, the Vidora platform is fully prepared for technical internship evaluation.

---
*Report compiled and verified on 21 November 2026 for the Vidora Engineering Internship Evaluation.*
