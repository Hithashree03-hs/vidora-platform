# Vidora Final Test Report

**Date:** 17 November 2026

**Release recommendation:** NO-GO until the blockers below are resolved.

This report separates automated checks from manual/browser evidence and external
configuration. Passing tests are not presented as live payment, email, subtitle,
browser, or video-call evidence.

## Automated verification — PASSED

| Area | Exact result |
|---|---|
| Frontend | 41 test files, 397 tests passed on Node 22.22.0. |
| Backend | 57 test files, 578 tests passed on Node 22.22.0. The guarded release QA integration tests ran against the isolated `vidora_qa_release_20261117_1830` schema. |
| TypeScript/build | Frontend `tsc -b`, Vite production build, and backend `tsc` passed on Node 22.22.0. |
| Dependency audit | `npm audit --workspace=frontend` and `npm audit --workspace=backend`: 0 vulnerabilities each. Root override resolves `deepmerge-ts@8.0.2` under Prisma 6.19.3. |
| Prisma | Read-only `migrate status`: 30 migrations found, public schema up to date. No migration or data deletion was run. |
| Lint | NOT TESTED; no project lint script or lint configuration is present. |
| Patch check | `git diff --check` passed with no whitespace errors; Git reports line-ending conversion notices. |
| Translation | 43 supported target codes; real public provider returned non-empty, changed output for 43/43 on a harmless fixed sentence. `zh-Hans` and `zh-Hant` both returned successfully; unit checks verify `zh-CN` and `zh-TW` provider routing. No human language-quality review was performed. |
| Comments | Live QA database verified cross-account reply notification after moderator approval, correct recipient, no notification before approval/self-reply, outbox completion, duplicate report rejection, report dismissal and history. |
| Downloads | Live QA database and HTTP stream verified MP4 bytes, content length, persisted file size/history, failed-download record, quota exhaustion, and IST-day reset. This did not exercise the browser's save dialog or Downloads UI. |
| Account security | Live QA database verified trusted-device revocation, renewed OTP challenge (test transport), password hash update, old-session revocation, and current-session preservation. |
| Payment logic | Automated HMAC/signature validation, captured-payment/order verification, raw-body webhook authentication, failure rejection, cancellation, and expiry code-path tests passed. These use test vectors/fixtures; no payment was initiated. |
| Keyboard shortcuts | Unit tests verify Left Arrow = −10s and Right Arrow = +30s; Shift+Arrow = −30s/+60s. |
| Subtitle assets | Read-only structural check: all nine configured VTT files have a WebVTT header, nonempty cues, ordered timestamps, and valid cue ranges. Eight final cue endpoints match the media manifest duration exactly. Python Basics ends 1.319 seconds before the recorded media duration and has 91.1% word overlap with its narration script (164/180 words). Actual audio synchronization remains unverified. No subtitle file was changed. |

### Build/performance output

- Entry JavaScript: 420.61 kB (123.90 kB gzip).
- Calls page chunk: 67.72 kB (20.08 kB gzip).
- Deferred LiveKit chunk: 599.01 kB (157.24 kB gzip); Vite retains a warning over
  500 kB.
- LiveKit E2EE worker: 101.65 kB.
- Local media is API-proxied; no reserved CDN capacity or load test is configured.

## Manual verification — NOT TESTED

No interactive browser session was available (`native pipe is unavailable`).
Run the following in a controlled QA deployment with test accounts and record
the actual browser, viewport, result, and date for every step.

### Comments and notifications

1. Open two independent browser profiles and sign in as QA account A and QA
   account B. Open the same enrolled course and lesson.
2. As A, post a top-level comment. As B, reply to that comment.
3. As a moderator account, approve B's reply. In A's notification panel, open
   **Replies** and confirm the notification identifies B and links to the right
   lesson/comment. Confirm it was absent before approval.
4. As A, reply to A's own comment and confirm no self-notification is created.
5. Report a comment, verify the reason and status, then use the moderator queue
   to review/dismiss it. Confirm report history and duplicate-report handling.
6. Translate a harmless comment to `zh-Hans` and `zh-Hant`, then to each other
   supported language in a controlled QA comment. Confirm the selected language
   label and rendered script. Save a preferred language, reload, and verify it
   persists. Record provider errors separately from translation quality.

### Downloads

1. Use a QA learner with a published, enrolled course and a lesson with a known
   local or hosted media file. Start a download from the Vidora lesson/download
   UI in each supported desktop and mobile browser.
2. Confirm the saved file opens, compare its actual byte size with the response
   size/history entry, and check status and lesson metadata in Downloads.
3. Repeat with a larger file and test the browser's pause/resume or interrupted
   transfer behavior. Confirm failures remain failed and do not appear complete.
4. Download distinct lessons until the plan's displayed daily quota reaches
   zero. Confirm the next attempt receives the expected quota message and that
   history records the failure without consuming another slot.
5. Verify reset after the next IST calendar day in QA. Do not change or delete
   production download records to simulate a reset.

### Razorpay test flow

1. In ignored `backend/.env`, configure only a Razorpay **test-mode** key ID
   (`rzp_test_...`), matching test key secret, and a webhook secret. Keep all
   values local; do not paste or screenshot them.
2. Configure a publicly reachable HTTPS webhook URL:
   `https://<public-api-host>/api/v1/subscriptions/webhook`, subscribe to
   `payment.captured`, and use the same webhook signing secret in the backend.
   Use a secure tunnel only for local development.
3. Use a controlled test account and the provider's test checkout to complete a
   genuine test-mode payment. Confirm server-side signature/provider checks,
   subscription activation, and receipt-email provider acceptance. Separately
   check inbox receipt.
4. Use the provider's documented test failure path and confirm no plan access
   is granted. Check cancellation from the subscription UI and verify access
   remains until expiry.
5. To exercise expiry promptly, use a dedicated QA database and a genuine
   test-mode subscription, set only that test row's expiry into the past using
   the QA procedure, run the expiry job, and confirm `EXPIRED`/Free access.
   Never alter a public/production subscription row for this check.

### Email, sessions, and password changes

1. Use a test account whose email is an inbox you control and the configured
   SMTP provider in `backend/.env`.
2. Start a new-device sign-in. Record whether the provider accepted the send,
   then separately confirm actual inbox receipt. Never record the OTP code in
   screenshots or logs.
3. Complete the OTP, trust the device, sign in on another profile, revoke the
   trusted device, and confirm the next sign-in requests OTP again.
4. Change the password from one profile. Confirm the current session remains
   active, other sessions are revoked, and the old password fails. A real
   receipt email can only be checked after step 3 of the Razorpay test flow.

### Video player and subtitles

1. In Chrome and Edge on desktop, plus supported Firefox/Safari/iOS/Android
   browsers, play real lessons from every configured media source.
2. Focus the player at a known time such as 60s. Press Left Arrow and verify
   50s; press Right Arrow and verify 80s. Repeat with Shift and confirm 30s/60s
   jumps. Verify arrow keys inside text fields and sliders do not seek.
3. Resume a lesson after reload, seek, pause/play, and confirm saved progress.
4. Enable each subtitle track and compare captions to audible narration from
   beginning, middle, and ending. Specifically inspect Python Basics: the
   current VTT misses narration-script text and ends at 98.561s while the media
   manifest duration is 99.880s. Do not regenerate or replace that VTT until the
   existing track has been reviewed and approval to replace it is recorded.
5. Verify subtitle selection survives lesson changes appropriately, and test
   playback speed, captions, quality, buffering, and retry messages.

### Real-time calls

1. Configure LiveKit URL/key/secret and public TURN URLs/shared secret in the
   backend environment. Open two independent browsers with two authenticated QA
   accounts and join the same room.
2. Verify microphone/camera permission grant and denial/retry, mute/unmute,
   camera on/off, participant controls, in-call chat, and screen sharing.
3. Disconnect one browser's network briefly and confirm reconnection and room
   state recovery. Test from a network that requires TURN and confirm relay
   connectivity in browser WebRTC diagnostics.

### UI/responsiveness

1. In light and dark themes, visit every sidebar page at desktop 1440×900,
   tablet 768×1024, and mobile 390×844 widths.
2. Check navigation collapse, text wrapping, horizontal overflow, buttons,
   forms, dropdown contrast/options, focus states, notifications, loading,
   empty, success, and error states. Capture screenshots without account
   secrets or private messages.

## Externally blocked — BLOCKED

The current environment check found no Razorpay test credentials, public
webhook host, LiveKit credentials, TURN URLs/shared secret, or explicitly
configured controlled QA recipient. SMTP is configured (`EMAIL_PROVIDER=smtp`)
but does not identify a controlled QA recipient. One attempted send to an
environment-derived sender address was rejected by automatic review before
dispatch; no OTP or email was sent. No payments or calls were initiated. The
normal machine PATH still provides Node 22.20.0; `.nvmrc` and package engines
specify Node 22.22.0+, and these checks used a temporary Node 22.22.0 binary.

## Unresolved defects — FAILED / BLOCKED

1. **Python Basics subtitles:** content overlap is 91.1% (164/180 script words)
   and final cue is 1.319s shorter than recorded media duration. Audible sync is
   not tested. The asset was left unchanged pending audio review and approval.
2. **Browser coverage:** actual browser downloads, responsive UI, player
   playback/subtitle sync, notification presentation, and real two-browser
   calling remain NOT TESTED.
3. **Live provider paths:** Razorpay checkout/webhook/failure/cancel/expiry and
   actual OTP/receipt inbox delivery remain BLOCKED by missing credentials or a
   controlled recipient.
4. **Runtime:** use Node 22.22.0+ on the normal development/CI PATH.
5. **Original security requirements:** the supplied source text ends after
   `SQL`, so requirements beyond that point cannot be reviewed.

## Final decision

**NO-GO for production.** Automated gates pass, but the subtitle discrepancy,
missing live payment/call/email configuration, manual browser gaps, and
incomplete original security-requirement source remain release blockers.
