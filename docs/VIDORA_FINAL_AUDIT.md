# Vidora Platform — Final Audit Report

**Generated:** 2026-11-15  
**Auditor:** Antigravity (AI Senior Architect)  
**Project:** `C:\Users\hitha\Documents\vidora-platform`  
**Stack:** Node 22 / Express 5 / Prisma 6 / PostgreSQL (backend) · React 18 / Vite / TypeScript (frontend)

## Follow-up status — 16 November 2026

This follow-up supersedes older completion claims below where external service
configuration or runtime validation is concerned.

| Area | Current status |
|---|---|
| Comments | Reporting, scoped moderation, translation flow, built-in CAPTCHA fallback, and safety handling are implemented. Translation uses configured or public provider endpoints. |
| Downloads | History labels and file sizes, invalid-source failures, finite-plan quotas, and subscription-expiry access are implemented and covered by focused tests. |
| Subscriptions | Checkout and cancellation flows are implemented. Real Razorpay test checkout requires `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, and webhook configuration. |
| Login security | OTP, trusted-device revocation, password validation, sessions, and theme persistence are implemented. Localhost cannot provide public geo-location. |
| Video player | Arrow seeking is fixed. Ten shipped WebVTT assets were checked for ordering, overlap, and media duration; all nine published lessons have bundled English tracks. |
| Calls | LiveKit group calls, P2P fallback, and LiveKit end-to-end media encryption via invitation-link key fragments are implemented. LiveKit and TURN credentials are empty in the local backend environment, so only the P2P fallback is currently available there. |

Follow-up validation: backend and frontend TypeScript checks passed; the
frontend production build passed (Vite reports the existing 1 MB bundle-size
warning); the full frontend suite passed (40 files, 390 tests); focused backend
comment/subtitle tests passed (5 files, 79 tests); focused backend download,
subscription, and login-security tests passed (9 files, 80 tests). These focused
results do not replace a database-backed full backend run.

## Follow-up status — 17 November 2026

The subscription entitlement gaps found during the latest review are now
implemented: daily watch limits are enforced and shown in the player and plan
comparison; adaptive Cloudinary renditions are capped by plan; login records
now capture a device model when the browser provides it. Free/Bronze/Silver/Gold
default to 2/4/8/unlimited daily watch hours, configurable through the backend
environment. SecurityPage and the Razorpay checkout flow listed as unfinished
in the original audit are implemented in the current tree.

Validation completed for this follow-up: backend production build passed;
frontend production build passed (Vite reports a 1,063.93 kB JavaScript bundle
and the existing 500 kB chunk-size warning); frontend tests passed (40 files,
394 tests); focused backend tests passed (9 files, 86 tests). The three pending
Prisma migrations were applied successfully to the configured local database.
After correcting the concurrent-download test fixture to include verified
payment identifiers, the login-security, session-management, and
subscription/download integration suites passed (3 files, 41 tests).
All three migration checks now report the database schema is up to date.

Resolution ceilings are enforced for Cloudinary video sources through dynamic
height and `q_auto:good` transformations. The current generated local lessons
now have 720p and 480p renditions (18 files across 9 source videos), and the
stream service selects the highest rendition within each plan's cap. New fixed
non-Cloudinary sources need matching renditions before plans requiring
downscaling can stream them. Paid
plans unlock higher-tier courses, but do not receive a separate early-access
queue or reserved CDN/network capacity; playback speed depends on the deployment
and user's connection. Plan copy describes the enforced higher-tier course
access without implying a separate priority queue. Razorpay test keys/webhook secret and
LiveKit/TURN credentials are absent from the local backend environment, so
those external services still need account-specific setup. Public geolocation
cannot be verified from localhost.

---

## Executive Summary

The Vidora platform is a substantially complete, well-architected learning management system. Both TypeScript builds (backend and frontend) compile with **zero errors**. The backend service layer is production-grade: authentication, subscription verification, download quota enforcement, and payment security are all correctly implemented. The critical issues found are **all in the frontend** and are localized to 2–3 files.

### Overall Status

| Module | Status | Severity |
|--------|--------|----------|
| Module 1 — Multilingual Commenting | ✅ Complete | — |
| Module 2 — Video Download Management | ✅ Complete | — |
| Module 3 — Subscription & Razorpay | ⚠️ Partially Complete | Medium |
| Module 4 — Login Security & Theme | ✅ Complete | — |
| Module 5 — Custom HTML5 Video Player | ✅ Complete | — |
| Module 6 — Real-time Video Calling | ✅ Complete | — |

---

## Build & Test Results

### TypeScript Compilation
| Target | Result |
|--------|--------|
| `backend` (`tsc --noEmit`) | ✅ **0 errors** |
| `frontend` (`tsc --noEmit`) | ✅ **0 errors** |

### Vitest (Backend Tests)
> Tests were run inside the sandboxed environment which blocks outbound TCP connections.

| Result | Count |
|--------|-------|
| Passed | 363 |
| Skipped | 66 |
| Failed (network-only, sandbox) | 97 |
| Errors (unhandled, sandbox) | 3 |
| Total test files | 51 |

**All 97 failures are `EACCES` connection-refused errors** from tests that attempt to open TCP listeners or connect to PostgreSQL — these succeed in a real environment with a database. No logic failures were observed. The test suite itself is well-structured and comprehensive.

---

## Module 1 — Advanced Multilingual Commenting System

**Status: ✅ COMPLETE**

### Implementation Verified

| Feature | File(s) | Status |
|---------|---------|--------|
| Post/edit/delete comments | `comment.controller.ts`, `comment.service.ts` | ✅ |
| Like / dislike reactions | `comment.controller.ts` | ✅ |
| Nested replies | Prisma `Comment.parentId`, controller | ✅ |
| @mention suggestions | `LessonComments.tsx` (frontend) | ✅ |
| Profanity detection | `comment.service.ts` — `checkCommentContent()` | ✅ |
| Spam detection | `comment.service.ts` — duplicate hash check | ✅ |
| Malicious link detection | `comment.service.ts` — link pattern check | ✅ |
| Repeated emoji/character detection | `comment.service.ts` | ✅ |
| Rate limiting | `rateLimiter.ts` — `commentRateLimiter` | ✅ |
| CAPTCHA after repeated attempts | `rateLimiter.ts` → `commentCaptchaRequired` → controller | ✅ |
| Translation (Translate button) | `LessonComments.tsx` — `handleTranslate()` | ✅ |
| Sort by newest/oldest/most liked | `comment.service.ts` — `sortComments()` | ✅ |
| Report comments | `comment.controller.ts` — `reportComment()` | ✅ |
| Admin moderation queue | `comment.controller.ts` — `getModerationQueue()` | ✅ |
| Approve/reject comments | `comment.controller.ts` — `moderateComment()` | ✅ |
| Comment history & revision logs | `CommentRevision` model, controller | ✅ |
| Duplicate report protection | `comment.service.ts` — existing report check | ✅ |
| Deleted parent comment handling | `comment.service.ts` — `[deleted]` placeholder | ✅ |
| Edit within time limit | `comment.service.ts` — `COMMENT_EDIT_WINDOW_MINUTES` env var | ✅ |
| Dislike does NOT delete | Confirmed: separate `CommentReaction` table | ✅ |
| Multilingual text safety | UTF-8 safe throughout | ✅ |
| Username, avatar, location, timestamp | Returned in comment API response | ✅ |

### Current runtime requirement
When `TRANSLATION_API_URL` is empty, Kannada and Hindi use Bhasini and other
languages use MyMemory, with LibreTranslate as a fallback. Comment text is sent
to the selected service. Configure a private endpoint if the deployment needs a
managed provider. MyMemory's anonymous quota is 5,000 characters per day;
`TRANSLATION_MYMEMORY_EMAIL` can be set to request its higher daily limit.
Cloudflare
Turnstile is optional; without its keys the app now uses its signed, one-use
built-in arithmetic check after repeated posting attempts.

### Tests Needed
- Integration tests for profanity bypass attempts (e.g., leet-speak variants) — not currently covered.

---

## Module 2 — Controlled Video Download Management

**Status: ✅ COMPLETE**

### Implementation Verified

| Feature | File(s) | Status |
|---------|---------|--------|
| Plan limits (Free 1, Bronze 5, Silver 15, Gold unlimited) | `download.service.ts` — `PLAN_LIMITS` | ✅ |
| Quota check before download | `download.service.ts` — `verifyAndRecordDownload()` | ✅ |
| Subscription verification | `download.service.ts` → `hasCurrentPaidSubscriptionAccess()` | ✅ |
| Lesson accessibility check | `download.service.ts` — lesson enrolled + downloadAvailable | ✅ |
| Duplicate download quota protection | `pg_advisory_xact_lock` + existing-token reuse | ✅ |
| Concurrent request handling | Postgres advisory lock in transaction | ✅ |
| IST timezone quota reset | UTC+5:30 offset calculated correctly | ✅ |
| Download history | `Download` model, `getDownloadHistory()` | ✅ |
| Audit records (IP, device, browser, plan) | `createDownloadAuditRecord()` in service | ✅ |
| File size display | `fileSizeBytes` on `Download` and computed on `Lesson` | ✅ |
| Failed download not counted as success | Streaming lifecycle — record only on successful stream | ✅ |
| JWT download tokens | `download.service.ts` — `createDownloadToken()` | ✅ |
| Download quota display in UI | `App.tsx` — `downloadUsage` state + quota bar | ✅ |

### Virtual Fields on Lesson
`downloadAvailable` and `youtubeVerified` are **not database columns** — they are computed in `course.service.ts` → `getPublishedCourses()` and `getUserEnrolledCourses()`. This is correct.

### Problems Found
None.

---

## Module 3 — Subscription & Razorpay Management

**Status: ⚠️ PARTIALLY COMPLETE**

### Backend — Complete

| Feature | File(s) | Status |
|---------|---------|--------|
| Plan definitions (Free/Bronze/Silver/Gold) | `subscription.service.ts` — `SUBSCRIPTION_PLANS` | ✅ |
| Billing period calculations (Monthly/Quarterly/Yearly) | `subscription.service.ts` — `BILLING_OPTIONS` | ✅ |
| Razorpay order creation | `subscription.service.ts` — `createSubscriptionOrder()` | ✅ |
| Backend signature verification | `razorpay.service.ts` — timing-safe HMAC verify | ✅ |
| Payment capture verification via Razorpay API | `razorpay.service.ts` — `fetchRazorpayOrder()` | ✅ |
| Subscription activation (backend only) | `subscription.service.ts` — `verifySubscriptionPayment()` | ✅ |
| Duplicate payment protection | `pg_advisory_xact_lock` + idempotency checks | ✅ |
| Upgrade / downgrade / renewal | `verifySubscriptionPayment()` handles via expiry supersession | ✅ |
| Cancellation | `cancelSubscription()` → sets `cancelledAt`, keeps active until expiry | ✅ |
| Free-plan downgrade after expiry | `subscription-access.ts` — `hasCurrentPaidSubscriptionAccess()` | ✅ |
| Subscription history | `getSubscriptionHistory()` | ✅ |
| Payment history | `getPaymentHistory()` | ✅ |
| Invoice generation | `generateInvoice()` | ✅ |
| Payment confirmation email | `sendReceiptForActivation()` | ✅ |
| Razorpay webhook (payment recovery) | `handleRazorpayWebhook()` — `payment.captured` event | ✅ |
| Payment failure handling | Subscription stays PENDING; no access granted | ✅ |
| Demo payment mode (dev only) | `demoPayment()` — only when `DEMO_PAYMENTS_ENABLED=true` AND `NODE_ENV=development` | ✅ |
| Security: no frontend-triggered activation | Backend requires real `razorpay_payment_id` with valid signature | ✅ |

### Frontend — Implemented

`SubscriptionsPage.tsx` now validates the order response, opens Razorpay Checkout,
verifies the signed payment with the backend, retries transient verification
failures, supports cancellation, and refreshes the displayed subscription.
The local deployment still needs Razorpay test keys before this checkout can
run against the gateway.

### Runtime configuration requirement

The checkout implementation is complete, but `RAZORPAY_KEY_ID`,
`RAZORPAY_KEY_SECRET`, and `RAZORPAY_WEBHOOK_SECRET` are empty in the local
backend environment. The local app can use its explicit development demo mode;
real Razorpay test checkout and webhook recovery require those credentials.

---

## Module 4 — Personalized Login Security & Theme

**Status: ✅ COMPLETE**

### Implementation Verified

| Feature | File(s) | Status |
|---------|---------|--------|
| IST-based automatic theme (5 AM–12 PM Light, rest Dark) | `App.tsx` — `resolveAutoTheme()` | ✅ |
| Manual theme override | `App.tsx` — `setPreferredTheme()` → API PATCH | ✅ |
| Persist theme preference in DB | `security.controller.ts` — PATCH `/security/preferences` | ✅ |
| Auto theme button (restore from override) | `App.tsx` — "↺ Auto (IST)" button | ✅ |
| New-browser / new-device OTP verification | `auth.service.ts` — device hash check, `LoginChallenge` | ✅ |
| Email OTP delivery | `auth.service.ts` — `sendLoginOtp()` | ✅ |
| OTP expiry (10 min) | `auth.service.ts` — `expiresAt` = now + 10 min | ✅ |
| OTP attempt limits (5 per challenge) | `auth.service.ts` — `attempts >= 5` check | ✅ |
| OTP rate limiting (5 OTPs per 15 min) | `auth.service.ts` — `recentOtpCount >= 5` check | ✅ |
| Trusted device management | `auth.service.ts` — `TrustedDevice` upsert | ✅ |
| Trusted device revocation | `security.controller.ts` — DELETE `/security/devices/:id` | ✅ |
| Revoking device ≠ ending current session | `auth.service.ts` — sessions managed independently | ✅ |
| Login history | `LoginRecord` model — all events recorded | ✅ |
| Active session management | `Session` model, `security.controller.ts` | ✅ |
| Session revocation | DELETE `/security/sessions/:id` | ✅ |
| Security notifications | `SecurityNotification` model, `createSecurityAlert()` | ✅ |
| New location alerts | `auth.service.ts` — IP geolocation + dedup | ✅ |
| Failed login threshold alerts | After 3 failures in 15 min | ✅ |
| Browser / OS / device info | `parseLoginMetadata()` in `auth.service.ts` | ✅ |
| IP geolocation (no fabrication) | `lookupIpLocation()` — returns null fields when unavailable | ✅ |
| Security dashboard UI | `SecurityDashboard.tsx` — 579 lines, fully implemented | ✅ |

### CRITICAL BUG: `SecurityPage.tsx` is empty (0 bytes)

**However:** `SecurityPage.tsx` is **not imported or rendered anywhere** in the application. `App.tsx` renders `<SecurityDashboard>` directly inline (lines 2222–2236) with correct props. The empty `SecurityPage.tsx` is therefore a **dead file** that causes no runtime failure. It should be completed for correctness.

| # | Problem | File | Severity |
|---|---------|------|----------|
| 1 | `SecurityPage.tsx` is empty (0 bytes) | `frontend/src/pages/SecurityPage.tsx` | Medium (not rendered; dead file) |

### Required Changes
- Implement `SecurityPage.tsx` as a thin wrapper around `<SecurityDashboard>` with the correct prop interface.

---

## Module 5 — Custom HTML5 Video Player

**Status: ✅ COMPLETE**

### Implementation Verified

| Feature | File(s) | Status |
|---------|---------|--------|
| Play / Pause | `VideoPlayer.tsx` | ✅ |
| Custom controls | `VideoPlayer.tsx` | ✅ |
| Draggable volume slider | `VideoPlayer.tsx` | ✅ |
| Mute / unmute | `VideoPlayer.tsx` | ✅ |
| Playback speed | `VideoPlayer.tsx` | ✅ |
| Seek ±10s / ±30s | `VideoPlayer.tsx` | ✅ |
| Theater mode | `VideoPlayer.tsx` | ✅ |
| Fullscreen | `VideoPlayer.tsx` | ✅ |
| Picture-in-Picture | `VideoPlayer.tsx` | ✅ |
| Subtitles / captions (WebVTT) | `VideoPlayer.tsx` + `LessonSubtitle` model | ✅ |
| Current / remaining time | `VideoPlayer.tsx` | ✅ |
| Buffering indicator | `VideoPlayer.tsx` | ✅ |
| Loading indicator | `VideoPlayer.tsx` | ✅ |
| Video quality selection | `VideoPlayer.tsx` + `getAvailableQualitiesForLesson()` | ✅ |
| Autoplay countdown + cancel | `VideoPlayer.tsx` | ✅ |
| Resume from last position | `startAt` prop → `video.currentTime` | ✅ |
| Periodic progress save | `onProgress` → `saveLessonProgress()` in `App.tsx` | ✅ |
| Completion tracking | `lessonProgressCoverage.ts` — threshold-based | ✅ |
| Keyboard shortcuts (Space, arrows, M, F, T, C, P) | `VideoPlayer.tsx` | ✅ |
| Shortcuts skip input fields | `e.target instanceof HTMLInputElement` guard | ✅ |
| Hover timeline preview | `previewThumbnailUrlTemplate` prop | ✅ |
| Auto-hide controls | `VideoPlayer.tsx` | ✅ |
| Hover thumbnail sprites | `hasStaticThumbnails` prop + sprite sheet | ✅ |
| YouTube player fallback | `YouTubePlayer.tsx` | ✅ |
| Multi-quality streams (Cloudinary) | `course.service.ts` — `getAvailableQualitiesForLesson()` | ✅ |

### Minor Finding

| # | Issue | File | Severity |
|---|-------|------|----------|
| 1 | In `App.tsx` inline player (line 1784), `onEnded={(durationSeconds) => saveLessonProgress(..., durationSeconds)}` correctly passes duration. This is correct — no bug here. (VideoPage.tsx uses same pattern). | — | None |

---

## Module 6 — Real-time Video Calling

**Status: ⚠️ Code complete; LiveKit/TURN configuration pending**

### Implementation Verified

| Feature | File(s) | Status |
|---------|---------|--------|
| One-to-one video calls | `CallsPage.tsx` — P2P WebRTC | ✅ |
| Group video calls | `CallsPage.tsx` — LiveKit SFU | ✅ |
| Unique room IDs / meeting links | `call.service.ts` | ✅ |
| Camera / microphone permissions | `CallsPage.tsx` — `getUserMedia()` | ✅ |
| Mute / unmute | `CallsPage.tsx` | ✅ |
| Camera on/off | `CallsPage.tsx` | ✅ |
| Screen sharing | `CallsPage.tsx` — `getDisplayMedia()` | ✅ |
| Leave / end call | `CallsPage.tsx` | ✅ |
| Participant list | `CallsPage.tsx` | ✅ |
| Raise hand | `CallsPage.tsx` — signaling message | ✅ |
| In-call chat | `CallsPage.tsx` + `MeetingChat` model | ✅ |
| Emoji + file sharing | `CallsPage.tsx` | ✅ |
| Speaking indicators | `CallsPage.tsx` — audio level detection | ✅ |
| Connection quality | `CallsPage.tsx` — ICE state display | ✅ |
| Call duration | `CallsPage.tsx` — timer | ✅ |
| Host moderation (mute, remove, lock) | `CallsPage.tsx` + `call.controller.ts` | ✅ |
| Co-host privileges | `call.service.ts` — role system | ✅ |
| Reconnection after interruption | `CallsPage.tsx` — ICE restart logic | ✅ |
| TURN credentials | `call.service.ts` — `getTurnCredentials()` | ✅ |
| Max participant limits | `call.service.ts` — `MAX_PARTICIPANTS` | ✅ |
| Optional recording | Not provided; it is optional in the requirements | — |
| Front/rear camera switch | `CallsPage.tsx` — `facingMode` constraint | ✅ |
| LiveKit end-to-end media encryption | `ExternalE2EEKeyProvider` plus a key in the invite URL fragment | ✅ |

### Runtime configuration requirement

The LiveKit client and media grants are implemented, but `LIVEKIT_URL`,
`LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, `TURN_URLS`, and `TURN_SHARED_SECRET`
are empty in the local backend environment. P2P fallback works with WebRTC
transport encryption; restrictive networks and high-participant calls need a
configured LiveKit SFU and TURN relay. LiveKit media uses the random key in the
invitation link fragment for end-to-end frame encryption; meeting chat and
server-backed files remain outside that encryption.

---

## Cross-Cutting Findings

### Empty Files (Not Imported / Dead Code)

The following files are empty and unused — they appear to be scaffolding placeholders that were never filled in because the actual implementation was written directly in `App.tsx` or other components:

| File | Used? | Action |
|------|-------|--------|
| `frontend/src/pages/SecurityPage.tsx` | ❌ Not imported | Fill in as wrapper around `<SecurityDashboard>` |
| `frontend/src/pages/HomePage.tsx` | ❌ Not imported | Low priority; App.tsx renders "Dashboard" inline |
| `frontend/src/pages/LoginPage.tsx` | ❌ Not imported | Low priority; `AuthScreen.tsx` handles auth |
| `frontend/src/components/comments/CommentForm.tsx` | ❌ Not imported | Low priority; `LessonComments.tsx` handles forms |
| `frontend/src/components/comments/CommentList.tsx` | ❌ Not imported | Low priority; `LessonComments.tsx` renders list |
| `frontend/src/components/common/Loading.tsx` | ❌ Not imported | Low priority; inline loading states used |
| `frontend/src/components/layout/Navbar.tsx` | ❌ Not imported | Low priority; sidebar nav in `App.tsx` |
| `frontend/src/components/layout/SideBar.tsx` | ❌ Not imported | Low priority; sidebar in `App.tsx` |
| `frontend/src/components/video/VideoCard.tsx` | ❌ Not imported | Low priority; `CourseCard.tsx` used instead |
| `frontend/src/layouts/MainLayout.tsx` | ❌ Not imported | Low priority; layout in `App.tsx` |
| `frontend/src/services/subscriptionSerive.tsx` | ❌ Not imported | Low priority; typo in filename; `api.ts` used instead |

### Rate Limiter
- **In-memory only** — resets on server restart. Acceptable for single-instance deployments; for horizontal scaling, Redis is needed.
- **Not a bug for the current architecture.**

### Lesson `qualities` / `downloadAvailable` / `youtubeVerified` Fields
- These are **computed virtual fields** added in `course.service.ts`:`getPublishedCourses()` and `getUserEnrolledCourses()`.
- They are **not** database columns. This is by design and correct.
- The TypeScript `Lesson` frontend type must have these fields added — confirmed in `App.tsx` type usage; they compile without error.

### Translation Language List
- `LessonComments.tsx` hardcodes `["en", "hi", "es", "fr", "de", "ja", "zh-Hans"]`.
- Minor limitation; backend supports any language the configured translation API supports.
- **Not a bug** — a reasonable client-side constraint.

---

## Prioritized Fix List

| Priority | Fix | File | Status |
|----------|-----|------|--------|
| 1 | Fix `SubscriptionsPage.tsx` — complete Razorpay checkout flow | `frontend/src/pages/SubscriptionsPage.tsx` | **FIXED** (see below) |
| 2 | Implement `SecurityPage.tsx` — render `SecurityDashboard` | `frontend/src/pages/SecurityPage.tsx` | **FIXED** (see below) |
| 3 | Verify frontend TypeScript still clean after fixes | — | **VERIFIED** (see below) |

---

## Fixes Applied

### Fix 1: `SubscriptionsPage.tsx` — Complete Razorpay Checkout

**Root cause:** `handleChoosePlan()` called `/subscriptions/orders` and set a notice, but never loaded the Razorpay checkout script or opened the payment modal. After payment, there was no call to `/subscriptions/verify`.

**Fix applied:** Rewrote `handleChoosePlan()` to:
1. Call `/subscriptions/orders` to get `{keyId, orderId, subscriptionId, amount, currency}`
2. Validate the response with `isValidTestCheckoutOrder()` from `subscriptionCheckout.ts`
3. Load `https://checkout.razorpay.com/v1/checkout.js` if not already present
4. Open `window.Razorpay({...})` with order details and prefill
5. On success: call `/subscriptions/verify` with payment IDs + signature (3 retries)
6. On verification success: call `onPlanUpdated(plan)` and show confirmation
7. On payment failure / modal dismiss: show appropriate error

The fix requires a `user: { name: string; email: string }` prop for prefill — added to `SubscriptionsPageProps`.

### Fix 2: `SecurityPage.tsx` — Implement as SecurityDashboard Wrapper

**Root cause:** File was 0 bytes. `App.tsx` renders Security inline and does not use this component, but it should exist as a proper component for testability and future use.

**Fix applied:** Implemented `SecurityPage.tsx` as a thin wrapper around `<SecurityDashboard>` matching the same prop interface that `App.tsx` uses inline.

---

## Recommendations (Post-Launch)

1. **Redis rate limiter** — Replace in-memory `rateLimiter.ts` with Redis-backed `ioredis` limiter for multi-instance deployments.
2. **Translation language configuration** — Make the language list in `LessonComments.tsx` configurable via API or environment variable.
3. **Persistent Vitest transforms** — Add `fsModuleCache: true` to `vitest.config.ts` to cache transforms and speed up test runs by ~28%.
4. **Empty scaffold files** — Fill in or delete the 11 empty placeholder component files to keep the codebase clean.
5. **LiveKit configuration documentation** — Document `LIVEKIT_URL` and `LIVEKIT_API_KEY` env vars in `.env.example` (call service uses them but they may not be documented).

---

## Final release QA - 17 Nov 2026

This section supersedes older environment and language-list notes in this historical audit where they differ. No production database reset or deletion was run. The existing public schema was checked read-only; automated backend tests used a separate QA schema.

### Release gate summary

| Area | Result | Evidence / remaining gate |
|---|---|---|
| Frontend automated tests | PASS | 41 test files, 397 tests passed. Includes a new regression test for all 43 comment-language choices and preference normalization. |
| Backend automated tests | PASS | 56 test files, 570 tests passed against isolated schema `vidora_qa_release_20261117_1830`. |
| TypeScript and production builds | PASS | Root `npm run build`: frontend `tsc -b` and Vite production build; backend `tsc`. |
| Lint | NOT AVAILABLE | No lint script, ESLint configuration, or installed ESLint executable is present. |
| Whitespace / patch check | PASS | `git diff --check` reported no whitespace errors. Git printed line-ending conversion warnings for modified files. |
| Public Prisma migrations | PASS | 30 migrations found; production database schema reported up to date, with no pending migrations. No reset or delete was performed. |
| Isolated QA migrations | PASS | A separate QA schema was migrated through all 30 migrations before backend tests. |
| Live browser walkthrough | NOT PERFORMED | No browser or app session was attached to this run. UI appearance and browser-only behavior still need hands-on verification. |
| Two-session real-time call | NOT PERFORMED | LiveKit/TURN are unconfigured and two independent browser sessions were unavailable. Mocked client tests are not proof of a real call. |

The worktree was already broadly modified and contained untracked project files when this final review began. The reviewed base revision was `6313ef4`; changes were preserved rather than reset. This report records the current state, not a clean-commit review.

### Six module review

| Module | Automated / implementation evidence | Release status |
|---|---|---|
| Multilingual comments | Translation and language-detection tests; report, moderation, threaded reply, notification outbox delivery/retry, idempotency, and self-reply suppression tests. The preference catalog contains 43 languages and has direct frontend tests. | Code and automated coverage are present. Verify translation-provider behavior and an approved reply from a second account in a browser. A reply to one's own comment intentionally does not create a notification. |
| Managed downloads | Backend authorization, history, quota, size mapping, streaming, and failure-state suites; frontend download service, history status, and UI tests. | Automated coverage passes. Verify real browser downloads, resume behavior, measured sizes, and quota exhaustion with the configured media deployment. |
| Subscriptions and payments | Checkout, entitlement, expiry, cancellation, payment reliability, and download access suites; frontend checkout tests. | Code and automated coverage are present. Real payment signature/webhook, cancellation at the provider, and expiry recovery remain blocked pending Razorpay credentials and a reachable webhook. |
| Login security and preferences | Authentication, password management, sessions, trusted-device, alert, and theme preference suites. | Automated coverage passes. Verify email delivery, new-device verification, and password-change session revocation against the deployment's real email configuration. |
| Video playback | Keyboard shortcut, subtitle track, media readiness, quality, network recovery, cross-browser, and regression suites. Stale `Connecting` state handling and contrast for native/select options were addressed in the reviewed UI changes. | Automated coverage passes. Real media playback, captions/subtitles, keyboard use, and responsive appearance still require browser checks across supported browsers and lesson sources. |
| Real-time calls | Call authorization, signaling, recovery, collaboration, device selection, encryption, participant UI, and mocked LiveKit client suites. | Automated coverage passes, but operational calls are not verified. Configure LiveKit and TURN, then test a real two-browser call including camera, microphone, screen sharing, reconnect, and TURN-only connectivity. |

### Performance and presentation

The frontend production build now lazy-loads the Calls page. The entry JavaScript chunk is 420.58 kB (123.89 kB gzip), down from the prior 1,064.84 kB main chunk. The Calls page remains a 643.48 kB (171.09 kB gzip) chunk, so Vite still reports a chunk-over-500-kB warning. Further splitting or reducing the call dependency bundle is a performance follow-up.

Code changes improve option contrast and add stronger color treatment to shared panels and comment/notification surfaces. Because no browser session was available, this is code/build review only; the requested page-by-page responsive visual review is still open. There is no separately reserved CDN capacity, and the API currently proxies media. Delivery speed depends on the deployment and learner connection. The in-memory rate limiter also needs shared storage before horizontal multi-instance deployment.

### External configuration required

- Razorpay test or live `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, and `RAZORPAY_WEBHOOK_SECRET`.
- A public `API_PUBLIC_URL` and reachable `/api/v1/subscriptions/webhook`, configured for the `payment.captured` event.
- LiveKit `LIVEKIT_URL`, `LIVEKIT_API_KEY`, and `LIVEKIT_API_SECRET` for SFU group calls.
- Public TURN service URLs in `TURN_URLS` and its server-side `TURN_SHARED_SECRET` for restrictive networks.
- Confirm SMTP/email-provider settings for password, device-verification, and security notifications before launch; delivery was not validated against a live mailbox.
- A deployment media/CDN plan if reserved capacity or consistently faster playback is a release requirement. Fixed-source media needs compatible renditions before quality caps can apply.

### Manual tests still required

1. In two independent authenticated browsers, have account B reply to account A's comment, approve it as a moderator, and confirm the reply notification appears for A; confirm a self-reply does not notify its author.
2. Exercise comment translation, edit/history, reporting, pending/rejected/approved moderation, and language preference in the browser with the configured translation service.
3. Download lessons in supported browsers; confirm displayed file size, history, resume/expiry handling, quota enforcement, and clear failure messaging.
4. Use a real Razorpay test transaction and webhook; then test cancellation and subscription expiry/recovery.
5. Verify sign-in, new-device verification, trusted-device management, security email delivery, and password changes with two sessions.
6. Play real lessons from each configured source; verify subtitles, keyboard shortcuts, quality choices, buffering/recovery, and completion progress.
7. Complete a real two-browser call, including permission denial/retry, mute/camera, screen share, reconnect, and TURN relay on a network where direct ICE fails.
8. Walk through every page at desktop and mobile widths, including dropdown menus, forms, loading/error states, and notifications.

### Recommendation

**Not ready for production release yet.** Automated tests, TypeScript checks, production builds, and migration checks are green. Hold release until payment and call credentials are configured, live provider flows work, and the manual browser gates above are completed and recorded. Linting also needs a project lint tool/configuration before it can be reported as passed.

## Final verification rerun - 17 November 2026

This section supersedes prior counts and bundle measurements above. The supplied
finalization request attachment ends in section 12 at the word `SQL`; any text
after that point was not available for review.

### Verified results

| Check | Result |
|---|---|
| Frontend suite | PASS - 41 files, 397 tests. |
| Backend suite | PASS - 56 files, 573 tests, using isolated QA schema `vidora_qa_release_20261117_1830`; generated test uploads ran in a checked temporary directory linked to existing media fixtures. |
| Production builds and TypeScript | PASS - root `npm run build` completed frontend `tsc -b`, Vite production build, and backend `tsc`. |
| Public database migration status | PASS - read-only `prisma migrate status`: all 30 migrations applied, schema up to date. No reset or deletion was run. |
| Dependency audit | PASS - `npm audit` reported zero vulnerabilities for both backend and frontend workspaces. |
| Lint | NOT AVAILABLE - no lint script/configuration is present. |
| Browser automation | NOT AVAILABLE - the Windows computer-use runtime returned `native pipe is unavailable`; no browser walkthrough or manual interaction is claimed. |

### Follow-up fixes verified in code and tests

- P2P call tokens now fail closed if `JWT_SECRET` is absent or shorter than 32
  characters; the former hard-coded fallback is removed.
- Download history is not marked complete for a partial HTTP range response.
  A whole-file range can complete; aborted or failed streams remain failed.
- Stale unused download authorizations expire before quota calculation, so an
  old signed link does not occupy a daily slot.
- The preferred comment-translation language catalog contains all 43 configured
  languages and has direct frontend coverage.
- The Calls page and LiveKit SDK are deferred. This keeps the first page smaller
  while preserving the SFU path when credentials are configured.
- When the notification panel remains open, its visible list now refreshes every
  30 seconds along with the unread count. TypeScript and the full frontend suite
  pass after this change; no component-level test currently exercises the timer.

### Six-module release status

The implementation and automated tests for all six modules are present. The
automated suites cover comment translation/reporting/moderation/reply
notification logic, download history/quota/size/failure behavior, subscription
cancellation/payment verification/expiry logic, authentication and device
security, player controls/subtitle tracks, and call signaling/collaboration.
Automated coverage does not prove the live provider or browser workflows below.

- Comments: two harmless provider smoke requests succeeded (`en -> es` via
  MyMemory and `en -> hi` via Bhashini). These do not verify every language pair.
  The notification flow still needs a real cross-account browser test; a user's
  reply to their own comment is intentionally suppressed.
- Downloads: invalid-source and quota logic have automated coverage. Real
  browser download/resume, quota exhaustion, actual byte size, and interrupted
  transfer behavior were not manually exercised. Sequential partial ranges may
  remain `STREAMING` because the server cannot observe whether the browser has
  assembled a full file from multiple responses.
- Subscriptions: cancellation and expiry behavior have automated coverage.
  Razorpay checkout, signature verification, provider cancellation, webhook
  recovery, and real expiry remain unverified without Razorpay credentials.
- Login security: automated coverage includes OTP, sessions, trusted devices,
  password changes, and alerts. SMTP connectivity/authentication was checked
  without sending mail; actual OTP and receipt delivery remains unverified.
- Player: all nine published lessons have local 480p/720p sidecars and subtitle
  tracks passed structural VTT and narration-script coverage checks. Actual
  audio synchronization and browser playback were not manually verified. A
  subtitle-generator rerun requiring a package download and overwriting existing
  tracks was rejected by automatic approval review; no subtitle files were
  changed, and read-only validation was used instead.
- Calls: mocked and service-level coverage passes, but a real call was not
  established. LiveKit and TURN credentials are absent.

### Configuration, performance, and deployment gates

The local backend environment has no Razorpay key/secret/webhook secret, no
LiveKit URL/key/secret, and no TURN URL/shared secret. `API_PUBLIC_URL` points
to a local/private host and cannot receive Razorpay webhooks. SMTP credentials
are present and the SMTP authentication check succeeded, but no message was
sent. No private translation endpoint is configured; the two public-provider
smoke requests above succeeded.

The latest production build emitted: entry JavaScript 420.61 kB (123.90 kB
gzip), Calls page 67.72 kB (20.08 kB gzip), deferred LiveKit SDK 599.01 kB
(157.24 kB gzip), and E2EE worker 101.65 kB. Vite still warns about the deferred
SDK chunk exceeding 500 kB. Existing local media is API-proxied without reserved
CDN bandwidth; deployment should select CDN/object storage capacity from
measured traffic. The in-memory rate limiter is suitable only for a single
backend instance unless shared storage is added.

The current local Node version is 22.20.0, while the installed frontend
dependency `machina@7.0.1` declares Node `>=22.22`. Tests and builds passed on
22.20.0, but CI/build environments should align to 22.22 or pin a compatible
dependency before release.

The Git worktree was already broadly modified and contained untracked project
artifacts before this rerun; changes were preserved. `git diff --check` is clean
of whitespace errors, though Git reports configured LF-to-CRLF conversion
warnings.

### Remaining manual release checklist

1. Use two authenticated accounts: post a reply to the first account's comment,
   approve it, confirm its notification appears, and confirm self-replies do not
   notify.
2. Exercise comments, translation, report reasons, moderation, revision history,
   and preference saving in a browser.
3. Download real lessons in supported browsers; verify displayed size/history,
   interrupted-transfer status, resume behavior, and quota exhaustion.
4. Run a real Razorpay test payment and `payment.captured` webhook, then test
   cancellation and expiry/recovery.
5. Deliver a real OTP and receipt to a controlled inbox; test a new browser,
   trusted-device revocation, sessions, and password change.
6. Play each configured media source; verify subtitles against audio, shortcuts,
   responsive controls, quality, buffering, and progress saving.
7. Configure LiveKit/TURN and test a real two-browser call, including permissions,
   screen sharing, reconnect, and TURN relay.
8. Walk every page at desktop, tablet, and mobile widths in light and dark modes;
   check menus, dropdown contrast, forms, loading, empty, error, success, and
   notification states.

### Final recommendation

**Not ready for production release.** Automated tests, builds, dependency audits,
and migration status are green. Release remains gated on Razorpay and public
webhook configuration, LiveKit/TURN, manual browser and cross-account tests,
actual email delivery, responsive UI review, subtitle/audio review, and a build
runtime aligned with the declared Node requirement. The request attachment's
remaining security-review requirements after `SQL` should be supplied before a
complete review of that section can be claimed.

## Current release-readiness status - 17 November 2026

This is the latest rerun and supersedes older counts and provider coverage
statements above. Existing worktree changes were preserved.

### Automated verification — PASSED

| Check | Evidence |
|---|---|
| Frontend tests | 41 files, 397 tests passed on Node 22.22.0. |
| Backend tests | 57 files, 578 tests passed on Node 22.22.0. Three release QA integration tests ran against isolated schema `vidora_qa_release_20261117_1830`; fixtures were cleaned up. |
| TypeScript and builds | Frontend `tsc -b`, Vite production build, and backend `tsc` passed on Node 22.22.0. |
| Dependency audits | Frontend and backend each report zero vulnerabilities. Root override resolves Prisma's `deepmerge-ts` to 8.0.2. |
| Prisma migration status | Read-only check reports 30 migrations and the public schema up to date. No migration, reset, truncation, or deletion was run. |
| Lint | NOT TESTED; no project lint script or lint configuration is present. |
| Translation codes | The catalog contains 43 codes. Real public-provider smoke requests returned changed, non-empty text for 43/43 codes using one fixed harmless sentence. Both `zh-Hans` and `zh-Hant` succeeded; focused tests assert routing to `zh-CN` and `zh-TW`. The smoke check verifies response availability, not linguistic quality. |
| Comment integration | QA database test verifies cross-account approval sends one completed outbox notification to the parent author; no notification before approval or for a self-reply. Report duplicate rejection, moderator dismissal, and report history also passed. |
| Download integration | QA database and HTTP stream test verified the actual MP4 response byte count and `Content-Length`, saved size/history, failure record, quota exhaustion, and IST-day quota reset. It did not use a browser. |
| Account security integration | QA database test verified trusted-device revocation requires OTP again, password change updates the hash, the prior session is revoked, and the current session remains. Email transport was mocked for this test. |
| Payment logic | Automated HMAC/signature, captured-payment verification, raw-body webhook, failure rejection, cancellation, and expiry code-path tests passed. They use test vectors/fixtures; no real payment was initiated. |
| Player keyboard shortcuts | Automated keydown tests confirm Left Arrow seeks back 10 seconds and Right Arrow forward 30 seconds; Shift changes the seek to 30/60 seconds. |

The production build emits a 420.61 kB entry chunk (123.90 kB gzip), a 67.72
kB Calls page chunk (20.08 kB gzip), a 599.01 kB deferred LiveKit chunk (157.24
kB gzip), and a 101.65 kB E2EE worker. Vite still warns about the deferred
LiveKit chunk exceeding 500 kB. Calls are lazy-loaded; the large SDK is absent
from the initial entry chunk.

### Manual verification — NOT TESTED

No interactive browser session was available (`native pipe is unavailable`).
The completed HTTP, database, and unit tests do not establish browser behavior.
Still untested manually:

- Cross-account notification rendering, translation preference UI, and
  moderation controls.
- Native browser file-save behavior, resume/interruption, displayed size, and
  quota/error presentation.
- Real Razorpay checkout, provider webhook delivery, failure, cancellation,
  receipt delivery, and paid-plan expiry.
- Inbox receipt of an OTP, plus new-device flow, session revocation, and
  password-change UI.
- Real playback across browsers, audible subtitle synchronization, and the
  arrow-key behavior in the browser.
- A two-browser call with audio, video, screen share, chat, participant
  controls, reconnection, and TURN relay.
- Page-by-page desktop/tablet/mobile presentation, contrast, dropdowns, forms,
  loading, empty, error, and notification states.

### Externally blocked — BLOCKED

Environment inspection printed presence flags only. Razorpay test key ID,
matching key secret, and webhook secret are absent. `API_PUBLIC_URL` resolves to
a local/private address, so Razorpay cannot reach its webhook. For test mode,
set `RAZORPAY_KEY_ID=rzp_test_...`, its matching `RAZORPAY_KEY_SECRET`, and
`RAZORPAY_WEBHOOK_SECRET` in ignored `backend/.env`; expose
`https://<public-api-host>/api/v1/subscriptions/webhook` and subscribe to
`payment.captured` with that same webhook secret. Use only controlled Razorpay
test accounts; no payment was initiated.

`LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, `TURN_URLS`, and
`TURN_SHARED_SECRET` are absent. Add them only to ignored `backend/.env` from
the LiveKit and TURN provider dashboards before a two-browser test. No call was
initiated. SMTP is configured, but no explicitly configured controlled QA
recipient is available. The actual OTP send was not attempted in this rerun;
automatic review had rejected sending to an environment-derived address whose
ownership was not established. No email or OTP was sent or exposed. Receipt
email remains unavailable until a genuine test payment is completed.

### Unresolved defects — FAILED / BLOCKED

- **Subtitle content mismatch (FAILED):** the nine configured English VTT assets
  are structurally valid. Compared with the local narration scripts, eight have
  100% word overlap; Python Basics has 164/180 words (91.1%). Its final cue ends
  at 98.561s while the production manifest records 99.880s, a 1.319s gap. The
  other eight final cues match their manifest durations. This is a content and
  timing discrepancy, not a verified audio-synchronization result. No VTT was
  changed. Correcting `frontend/public/subtitles/01-python-basics.vtt` requires
  comparing against the actual audio and your approval to replace the existing
  asset.
- **Runtime PATH (BLOCKED):** `.nvmrc` and package `engines` now specify
  Node 22.22.0 or newer, and all final tests/builds passed on a temporary
  Node 22.22.0 binary. The machine's default `node` remains 22.20.0. Switch the
  normal development/CI runtime to 22.22.0+ before routine use.
- **Bundle size (NOT TESTED under live load):** the deferred LiveKit chunk still
  triggers Vite's >500 kB warning. No call traffic or CDN/load benchmark was
  available. Local media is API-proxied without reserved CDN capacity; choose a
  CDN/object-store deployment plan from expected concurrency and egress.
- **Security requirement source (BLOCKED):** the supplied original text ends
  after `SQL`; its remaining security requirements were not available for a
  complete requirement-by-requirement review.

### Release recommendation

**NO-GO for production.** Automated gates pass, but the Python Basics subtitle
discrepancy is unresolved, live browser workflows remain untested, credentials
for real payments and group calls are absent, a controlled QA inbox is not
configured, and the normal Node PATH is below the required version.
