# Vidora Final Internship Requirements Audit

**Audit date:** 21 November 2026
**Scope:** Six requirement groups in the supplied internship audit, plus the player seeking/playback and Razorpay UPI checkout follow-ups.
**Change boundary:** Production CORS requires a public HTTPS frontend origin. Python Basics VTT and its active local LessonSubtitle URL were corrected; the original VTT is backed up, actual local narration audio was analyzed, and the corrected track now has a Python Basics-only cache version. Same-plan manual renewal and new-location OTP handling were completed without a schema migration. No real payment, external email, or call was performed.

## Executive summary

Vidora has substantial implementation and automated coverage, but external configuration and browser evidence are still missing. The latest full run passed 432 frontend tests and 600 backend tests; both production builds passed under Node 22.23.5, and the production dependency audit found zero vulnerabilities. `.nvmrc` and `.node-version` pin 22.23.5, the root engine requires Node 22.22.0 or newer, and new VS Code terminals prepend the installed 22.23.5 runtime. A shell that ignores the project and workspace settings still resolves system `node` to 22.20.0.

The project is not ready to claim all internship requirements are complete:

- **Comments:** Core safety, moderation, translation, and history logic have automated coverage. Cross-account browser use and real multilingual quality still need manual review.
- **Downloads:** Entitlement, quota, streaming, and history logic are implemented. Automated stream completion, disconnect, error, and range-resume paths are covered; browser save/interruption behavior needs manual verification. Registered-device enforcement is conditional in the source requirement and is not enabled.
- **Subscriptions:** Same-plan manual renewal now extends access from the existing paid expiry and records/displays a renewal-by date; automatic charging remains off. Razorpay Standard Checkout has saved UPI configuration wiring, but actual Test Mode UPI visibility is not verified. No UPI test payment or webhook delivery was completed; the webhook secret and a public HTTPS webhook target remain missing.
- **Login security:** Theme, email OTP, trusted-device, session, and audit logic exist. Email satisfies the requirement's email-or-mobile OTP option, but delivery to a controlled QA inbox is unverified because no QA recipient is configured.
- **Player:** Standard forward/backward seeking is 10 seconds. A Vidora-only coordinator pauses other Vidora players in the same tab and across tabs; automated coverage passes. The Python Basics correction covers all 180 script words; all 50 cue boundaries were matched to actual audio silence boundaries within 50 ms, and the local English track points at that VTT with a cache version. Browser playback and coordination remain unverified.
- **Calls:** The lobby now exposes one-to-one and group rooms. LiveKit E2EE is explicitly activated before media publication; local LiveKit preview, front/rear switching, screen-share stop events, participant media state, and signaling startup were corrected. The Vidora controls use the active LiveKit or P2P tracks. Focused automated coverage passes, but no LiveKit/TURN variables are configured and no two-device browser call was verified, so hosted calling remains pending. Optional recording has no working implementation.

### Requirement counts

Each row in the six audit tables is counted once. Conditional registered-device requirements are included.

| Status | Count |
|---|---:|
| COMPLETED AND VERIFIED | 67 |
| IMPLEMENTED BUT NOT VERIFIED | 43 |
| PARTIALLY IMPLEMENTED | 0 |
| NOT IMPLEMENTED | 2 |
| **Total** | **112** |

“COMPLETED AND VERIFIED” means source and an appropriate automated test or recorded QA result support the code behavior. It does not mean all features were exercised in a real browser. External provider behaviors are called out separately.

## Evidence and limits

- Latest full regression: frontend 45 files / 435 tests passed; backend 60 files / 600 tests passed on isolated QA schema `vidora_qa_release_20261119`. Frontend and backend production builds passed on Node 22.23.5. `npm audit --omit=dev` reported zero vulnerabilities. Vite still warns that the deferred LiveKit chunk is 599.01 kB; no load test or CDN-capacity check was performed.
- Earlier focused Razorpay bug-fix session results were 18 frontend tests and 31 backend tests passed, with both builds passed. These are automated tests, not a provider payment.
- The player follow-up ran five focused test files: 106 tests passed. The frontend production build passed. The build retains the deferred LiveKit chunk warning at about 599 kB. These are automated results; no browser verification was performed.
- Razorpay UPI follow-up: focused frontend checkout tests passed (1 file, 19 tests); focused backend payment reliability, signature, and webhook tests passed (3 files, 28 tests); frontend and backend builds passed. These tests use local mocks/fixtures and do not prove a provider payment or webhook delivery.
- Call follow-up: 13 focused frontend call test files passed (96 tests); four isolated backend call suites passed (33 tests); the full frontend/backend production build passed on pinned Node 22.23.5. These automated results do not establish a live LiveKit/TURN call. The production build still reports the 599.01 kB deferred LiveKit SDK chunk warning.
- The supplied Nov 20 screenshot shows Razorpay Test Mode Checkout for Bronze ₹199. It proves checkout opened only; no payment was completed. No personal details from the screenshot are reproduced.
- Safe local checks confirmed a Razorpay Test Mode key ID, key secret, and `RAZORPAY_CHECKOUT_CONFIG_ID` are configured; the webhook secret is absent and `API_PUBLIC_URL` is local HTTP, not a public HTTPS webhook host. SMTP settings exist but `QA_EMAIL_TO` is missing. LiveKit credentials and TURN URL/shared secret are absent. Values were not printed.
- No browser walkthrough, real OTP send, payment, webhook delivery, or call was performed for this audit. On 21 Nov the local API on port 5000 had no listener. Computer Use browser discovery failed because the native pipe was unavailable. Mock tests are not treated as proof of provider operation.

## Implementation map

| Area | Frontend | Backend / APIs | Database |
|---|---|---|---|
| Comments | frontend/src/components/comments/CommentForm.tsx, CommentList.tsx, commentLanguage.ts, commentReactions.ts; frontend/src/components/SecurityDashboard.tsx | backend/src/routes/comment.routes.ts, controllers/comment.controller.ts, services/comment.service.ts, commentSafety.ts, comment-captcha.service.ts, translation and language-detector services | Comment, CommentReaction, CommentReport, CommentRevision, CommentModerationAction, CommentMention, CommentTranslation, User.preferredLanguage |
| Downloads | Download UI in frontend/src/App.tsx; frontend/src/pages/Downloads.tsx; frontend/src/components/DownloadHistory.tsx; frontend/src/services/downloadService.ts | backend/src/routes/download.routes.ts, controllers/download.controller.ts, services/download.service.ts | Download: user/lesson, plan, status, IP, browser, OS, coarse device info, file size, timestamp |
| Subscriptions | Current rendered section is inline in frontend/src/App.tsx; checkout helper frontend/src/services/subscriptionCheckout.ts; frontend/src/components/SubscriptionHistory.tsx. SubscriptionsPage.tsx is not the rendered route. | backend/src/routes/subscription.routes.ts, controllers/subscription.controller.ts, services/subscription.service.ts, razorpay.service.ts, subscription-access.ts, subscription.scheduler.ts | Subscription stores plan, period, status, amount/currency, payment IDs/signature, invoice, start/expiry/cancel, and renewal fields |
| Login security | frontend/src/App.tsx, services/themePreference.ts, components/SecurityDashboard.tsx; pages/SecurityPage.tsx is a wrapper | backend/src/routes/auth.routes.ts, security.routes.ts, controllers/auth.controller.ts and security.controller.ts, services/auth.service.ts, email.service.ts, geolocation.service.ts | LoginRecord, LoginChallenge, TrustedDevice, Session, SecurityNotification, User.theme |
| Player | frontend/src/components/video/VideoPlayer.tsx, YouTubePlayer.tsx, playbackControls.ts, playerKeyboard.ts, playbackCoordinator.ts, subtitleTracks.ts; mounted from frontend/src/App.tsx | backend/src/services/course.service.ts, lesson-progress-coverage.ts, local-video-stream.service.ts, course stream/progress controllers | User/lesson progress records |
| Calls | frontend/src/pages/CallsPage.tsx, livekitCallClient.ts, ParticipantVideoGrid.tsx, PreJoinPreview.tsx, call helpers | backend/src/routes/call.routes.ts, controllers/call.controller.ts, services/call.service.ts and call-socket.service.ts; routes require auth | Meeting, MeetingParticipant, MeetingChat, MeetingFile, MeetingRecording |

## 1. Multilingual commenting system

| ID | Requirement | Status | Evidence and limits |
|---|---|---|---|
| C-01 | Post comments in different languages | IMPLEMENTED BUT NOT VERIFIED | Comment form submits language metadata; service checks detected language/script. A 28-emoji picker inserts into the draft at the current caret/selection. FE LessonComments/commentComposer; BE comment.service and language-detector.service; Comment; comment-composer and comment-safety tests. Browser interaction remains unverified. |
| C-02 | Built-in translation into the preferred language | IMPLEMENTED BUT NOT VERIFIED | The selected language now applies immediately and saved preferences auto-translate when comments load. Approved comments and the current user's own pending comments are eligible; other users' pending comments stay private. Translation success, provider errors, and retry are visible. FE LessonComments/commentTranslation; BE comment.service/routes; User.preferredLanguage/CommentTranslation; focused tests pass. External provider quality and browser rendering remain unverified. |
| C-03 | Show username, picture, location, date/time, edited status | IMPLEMENTED BUT NOT VERIFIED | User can explicitly share an approximate city/country beside comments or stop sharing; no GPS permission is requested. FE LessonComments; BE security profile/location route and auth service; User.location. The API is tested; browser presentation remains unverified. |
| C-04 | Likes, dislikes, replies, @mentions | COMPLETED AND VERIFIED | Per-user reaction rows, threaded replies with depth limit, mention suggestions/records. FE CommentList/CommentForm/commentReactions; BE comment service/routes; CommentReaction/CommentMention; comment-reactions-reporting, comment-mentions, comment tests. |
| C-05 | Edit/delete own comments within configured time | COMPLETED AND VERIFIED | Owner check, configured edit window, revision history, optimistic version check, delete handling. FE CommentList; BE comment.service; CommentRevision; comment-history and comment tests. |
| C-06 | Newest, oldest, most-liked, most-relevant sorting | COMPLETED AND VERIFIED | Four server sort modes and cursor binding; comment.service and CommentList; comment-pagination-authorization tests. |
| C-07 | Profanity filtering and spam detection | COMPLETED AND VERIFIED | Configured blocked terms, spam/repetition checks, suspicious patterns. BE commentSafety/comment.service; comment-safety tests. Heuristics cannot guarantee every language, slang term, or obfuscation. |
| C-08 | Duplicate comments and repeated special-character/emoji detection | COMPLETED AND VERIFIED | Normalized duplicate check plus transaction lock; repetition and excessive punctuation/emoji defenses. BE comment.service/commentSafety; comment-cache-threading and comment-safety tests. |
| C-09 | Malicious-link blocking | COMPLETED AND VERIFIED | Unsafe link patterns and zero-width obfuscation are checked. BE commentSafety/comment.service; comment-safety tests. |
| C-10 | Rate limits and CAPTCHA after repeated attempts | COMPLETED AND VERIFIED | Route limiter, repeated-post threshold, signed built-in challenge; Turnstile is optional external configuration. FE CommentForm; BE comment.routes/comment-captcha.service/comment.service; comment-captcha tests. |
| C-11 | Reporting with predefined reasons | COMPLETED AND VERIFIED | Reason enum, optional details, ownership checks. FE CommentList; BE comment routes/service; CommentReport; comment-reactions-reporting/controller tests. |
| C-12 | Administrator moderation and review | COMPLETED AND VERIFIED | Authorized pending queue, approve/reject, status/audit changes. FE moderation UI; BE comment controller/service; CommentModerationAction; comment-controller/comment tests. |
| C-13 | Comment history, report logs, moderation records | COMPLETED AND VERIFIED | Revision, moderation, and report history are persisted and access scoped. FE CommentList; BE comment history/moderation routes; CommentRevision/CommentReport/CommentModerationAction; comment-history tests. |
| C-14 | Prevent duplicate reports | COMPLETED AND VERIFIED | Existing report lookup and unique comment/reporter constraint reject duplicates. BE comment.service; CommentReport; comment-reactions-reporting tests. |
| C-15 | Keep replies when parent comment is deleted | COMPLETED AND VERIFIED | Deleted parent is represented by a placeholder; replies remain. BE comment.service; Comment.parentId; comment-cache-threading/comment tests. |
| C-16 | Handle translation failures without presenting source as translation | COMPLETED AND VERIFIED | Provider failure returns an error; UI does not silently substitute source text. FE CommentList; BE translation service/controller; CommentTranslation; comment-translation tests. |
| C-17 | Handle simultaneous edits | IMPLEMENTED BUT NOT VERIFIED | Revision-version compare-and-update rejects stale concurrent writes and saves history. BE comment.service; Comment.revisionVersion/CommentRevision. No recorded race test with two simultaneous browser edits. |
| C-18 | Handle multilingual edge cases | IMPLEMENTED BUT NOT VERIFIED | BCP-47/script checks and provider routing exist; dialects, mixed scripts, transliteration, safety, and translation quality have not been comprehensively reviewed. FE language helpers; BE language-detector/commentSafety/translation services; selected unit cases only. |

## 2. Video download management

| ID | Requirement | Status | Evidence and limits |
|---|---|---|---|
| D-01 | Free users have one download per day | COMPLETED AND VERIFIED | Default daily limit is one with IST reset. BE download.service; Download; download-quota and subscriptions-downloads integration tests. |
| D-02 | Bronze, Silver, Gold have higher configured quotas | COMPLETED AND VERIFIED | Defaults are 5/day, 15/day, unlimited; monthly and simultaneous caps are configurable too. BE download.service; quota/integration tests. |
| D-03 | Check active subscription and video access before download | COMPLETED AND VERIFIED | Uses verified unexpired Subscription rather than trusting User.plan; checks enrollment, tier, and media. BE download.service/subscription-access; download-authorization and integration tests. |
| D-04 | Downloads page shows title, thumbnail, timestamp, status, size, plan, remaining quota | IMPLEMENTED BUT NOT VERIFIED | History renders title/course thumbnail/time/status/size/plan; usage panel shows remaining quota. FE App/Downloads/DownloadHistory; BE download usage/history; downloadHistoryStatus/downloadService tests. Actual browser UI not checked. |
| D-05 | Record user, video, time, IP, device, browser, plan, history | COMPLETED AND VERIFIED | Download stores user/lesson, timestamp, IP, browser, OS, coarse device category, plan/status, file size. It does not store hardware model/serial. BE download controller/service; Download; mapping/history tests and prior QA stream/history check. |
| D-06 | Duplicate download protection | COMPLETED AND VERIFIED | Per-user/lesson duplicate window and transaction lock reuse/serialize authorization. BE download.service; authorization/quota/integration tests. |
| D-07 | Validate authorization on every request | COMPLETED AND VERIFIED | Five-minute signed token is bound to authorization/user/lesson, current access, and allowlisted HTTPS source; stream rechecks. BE download routes/controller/service; download-authorization/streaming tests. |
| D-08 | Enforce subscription-expiry restrictions | COMPLETED AND VERIFIED | Paid access requires unexpired subscription; cancellation preserves access only through expiry. BE subscription-access/download.service; access/integration tests. |
| D-09 | Enforce registered-device restrictions, if implemented | NOT IMPLEMENTED | Downloads record coarse device metadata but are not bound to TrustedDevice and have no approved-device enforcement. |
| D-10 | Handle interrupted and failed downloads | IMPLEMENTED BUT NOT VERIFIED | Server stream lifecycle marks successful full transfers complete and disconnect/upstream failures failed; repeated range requests reuse the authorization record. Automated cases cover full response, disconnect, upstream failure, and partial/full ranges. Actual browser download/resume behavior remains unverified. BE download.controller/service; download-streaming tests. |
| D-11 | Handle repeated refresh requests | COMPLETED AND VERIFIED | Recent authorization and range requests reuse a record within the duplicate window. BE download.service; authorization/integration tests. |
| D-12 | Limit simultaneous downloads across devices | COMPLETED AND VERIFIED | Plan limits are guarded in DB transaction; integration test covers concurrent requests beyond Bronze limit. BE download.service; quota/integration tests. |
| D-13 | Reset quota daily | COMPLETED AND VERIFIED | IST midnight calculation; prior isolated QA verified reset after the day boundary. BE download.service; quota/integration tests. |

## 3. Subscription management and Razorpay

| ID | Requirement | Status | Evidence and limits |
|---|---|---|---|
| S-01 | Free, Bronze, Silver, and Gold plans | COMPLETED AND VERIFIED | Backend definitions and client rendering cover four plans. FE App; BE subscription.service; Subscription; subscription-current/display tests. |
| S-02 | Plan features, prices, monthly/quarterly/yearly validity | COMPLETED AND VERIFIED | Monthly prices ₹199/₹399/₹699 for Bronze/Silver/Gold; configured quarter/year multipliers; expiry uses calendar months. Entitlements include course tier, viewing time, stream quality, downloads. BE subscription.service/plan-entitlements; service tests. |
| S-03 | Plan comparison and subscription dashboard | IMPLEMENTED BUT NOT VERIFIED | Comparison, current plan, checkout, and history UI exist in App and SubscriptionHistory. No browser walkthrough across plan states/responsive widths. |
| S-04 | Current status, remaining validity, renewal date, billing history | IMPLEMENTED BUT NOT VERIFIED | Current status, access expiry, manual renewal-by date, and billing history are returned and rendered. Older paid records fall back to expiry as their renewal-by date. Current API/browser display needs manual review. FE SubscriptionHistory; BE subscription.service; Subscription; subscription-current tests. |
| S-05 | Upgrade plan | COMPLETED AND VERIFIED | Verified plan change activates new plan and retires previous paid access transactionally. BE subscription.service; subscriptions-downloads integration test. No provider payment was completed for this audit. |
| S-06 | Downgrade plan | COMPLETED AND VERIFIED | Verified lower-plan change uses same atomic plan-change path. BE subscription.service; payment reliability/integration tests. |
| S-07 | Renew subscription | IMPLEMENTED BUT NOT VERIFIED | The current paid plan has a Renew plan action. After server-verified payment, same-plan renewal extends from the existing expiry, preserves prior access until that expiry, and records the new renewal-by date. Auto-charging remains off; the real provider checkout path has not been exercised. FE App/subscriptionState; BE subscription.service; renewal reliability tests. |
| S-08 | Cancel subscription | COMPLETED AND VERIFIED | Sets CANCELLED/cancelledAt and preserves access through expiry. FE SubscriptionHistory; BE subscription.service; subscription-current/integration tests. |
| S-09 | Razorpay Test Mode order creation | IMPLEMENTED BUT NOT VERIFIED | Local Test Mode key/secret and the supplied saved Test Mode checkout configuration ID are present; backend attaches `checkout_config_id` to the Razorpay order request. Screenshots show Checkout opening without a visible UPI method and a later provider failure. Dashboard activation/default selection and UPI visibility in a fresh Checkout are not verified. No successful Test Mode payment was completed. FE subscriptionCheckout; BE razorpay.service/subscription.service; order controller tests. |
| S-10 | Correct server-side amount and currency | COMPLETED AND VERIFIED | Server computes paise amount, sends INR, and checks order amount/currency/receipt. BE subscription.service/razorpay.service; payment reliability/order tests. |
| S-11 | Payment signature verification | COMPLETED AND VERIFIED | HMAC-SHA256 and constant-time compare; verification binds user/subscription/order. Automated signature vectors passed. BE razorpay.service/subscription.service; payment tests. |
| S-12 | Verify captured payment with Razorpay before activation | IMPLEMENTED BUT NOT VERIFIED | Fetches payment and order and checks the fetched payment ID, order ID, captured/paid state, receipt, amount, and currency. Mismatch tests use fixtures/mocks; no real test payment completed. BE subscription.service/razorpay.service; payment reliability tests. |
| S-13 | Failed/cancelled checkout does not grant access | COMPLETED AND VERIFIED | Checkout failure/dismiss does not invoke the payment handler; server activation requires a valid signature and provider-confirmed captured payment/order. Focused dismiss and failed-payment tests passed; no actual provider cancellation was run. FE App/subscriptionCheckout; BE subscription service; payment tests. |
| S-14 | Reject duplicate payment handling | COMPLETED AND VERIFIED | Unique order/payment IDs, transaction lock, status checks, and idempotent active response. Focused repeated callback coverage confirms only one activation transaction; webhook replay tests remain passing. DB Subscription; BE subscription.service/controller; reliability/webhook tests. |
| S-15 | Handle interrupted/pending payment and recovery | IMPLEMENTED BUT NOT VERIFIED | Pending order reuse and payment.captured recovery exist and have automated coverage. Real interrupted provider flow/webhook not observed. BE subscription.service/controller; reliability/webhook tests. |
| S-16 | Verify webhook signature | IMPLEMENTED BUT NOT VERIFIED | Raw-body HMAC verification exists, but local webhook secret is absent and API_PUBLIC_URL is not an HTTPS public host. BE subscription.routes/controller/razorpay.service; webhook tests. |
| S-17 | Webhook idempotency and duplicate-event protection | COMPLETED AND VERIFIED | Captured-event path shares transaction lock, unique IDs, state checks, and duplicate result. Automated replay cases passed; no live event. BE subscription.controller/service; webhook/reliability tests. |
| S-18 | Activate subscription only after successful verified payment | COMPLETED AND VERIFIED | Client callback alone cannot grant access; signature and provider payment/order checks (including payment ID, amount, currency, order ID, and receipt) precede DB activation. Demo endpoint is separate and not used as evidence. BE subscription controller/service/access; payment tests. |
| S-19 | Persist payment/order IDs, invoice, amount, currency, status, start, expiry | COMPLETED AND VERIFIED | Subscription schema has all fields; activation writes them transactionally. Recorded isolated QA subscription/integration tests passed. |
| S-20 | Enforce premium content access | COMPLETED AND VERIFIED | Course/download access derives from current verified plan. BE subscription-access/plan-entitlements/course/download services; access/integration tests. |
| S-21 | Automatically downgrade after expiry | COMPLETED AND VERIFIED | Scheduler marks expired rows and resets User.plan if no current paid row; access checks fail closed at expiry. BE subscription.scheduler/service/access; expiry tests. |
| S-22 | Email invoice, receipt, validity, and transaction details | IMPLEMENTED BUT NOT VERIFIED | Activation invokes receipt sender; retry endpoint and printable invoice include plan/period/amount/currency/invoice/order/payment/expiry. Provider settings exist, but no real send or inbox receipt verified. BE subscription.controller/email.service/billing-document.service; receipt retry tests. |

## 4. Login security and device tracking

| ID | Requirement | Status | Evidence and limits |
|---|---|---|---|
| A-01 | Automatic light theme 5 AM–12 PM IST | COMPLETED AND VERIFIED | AUTO is light from 05:00:00 through 11:59:59; boundary unit tests. FE themePreference; themePreference tests. |
| A-02 | Automatic dark theme the rest of the day | COMPLETED AND VERIFIED | AUTO is dark from noon through 04:59:59; boundary tests. FE themePreference; themePreference tests. |
| A-03 | Manual theme override | COMPLETED AND VERIFIED | LIGHT/DARK/AUTO controls override schedule; server preference endpoint. FE App/SecurityDashboard; BE security routes/auth service; theme tests. |
| A-04 | Persist theme across sessions and devices | IMPLEMENTED BUT NOT VERIFIED | User.theme is fetched on account mount and cached for reload; cross-device propagation not manually checked. FE App/themePreference; BE security routes; User; theme tests. |
| A-05 | Record IP, browser/version, OS, device type/model, timestamp | IMPLEMENTED BUT NOT VERIFIED | IP/time/browser/version/OS/type and optional device model are saved; a model is recorded when the browser supplies one. Device parsing is approximate and real browser records were not inspected in this audit. BE auth.service; LoginRecord/Session; login-security/session tests. |
| A-06 | Record city/state/country and approximate location | IMPLEMENTED BUT NOT VERIFIED | External IP lookup fills location; private/loopback IP has no public location. Tests use controlled responses; no public-IP lookup checked from localhost. BE geolocation/auth services; LoginRecord/Session; geolocation tests. |
| A-07 | Require OTP for new browser/device/IP/city/state | IMPLEMENTED BUT NOT VERIFIED | New browser/device/IP requires OTP; even a trusted device now requires OTP when its resolved city/state/country has no prior successful login record. The location-change branch has a focused test; real geo-provider and browser behavior remain unverified. BE auth.service/geolocation.service; LoginChallenge/TrustedDevice/LoginRecord; auth tests. |
| A-08 | OTP to registered email or mobile | IMPLEMENTED BUT NOT VERIFIED | Email OTP satisfies the email-or-mobile requirement. SMTP settings exist, but a controlled QA recipient is not configured and delivery has not been verified. BE auth.service/email.service; User/LoginChallenge; auth tests. |
| A-09 | Trusted-device management and configurable expiry | COMPLETED AND VERIFIED | Devices can be listed/revoked; TRUSTED_DEVICE_DAYS is bounded 1–90 days, default 30. Prior QA verified revocation. FE SecurityDashboard; BE security/auth services; TrustedDevice; session/login tests. |
| A-10 | Record login attempts and OTP outcomes | COMPLETED AND VERIFIED | Invalid-password, OTP sent/failed/mismatch/verified and delivery failure events persist. BE auth.service; LoginRecord/LoginChallenge; login-security/auth tests. |
| A-11 | Security dashboard and session management | COMPLETED AND VERIFIED | Dashboard shows login activity, devices, sessions, notifications, language/theme/profile; scoped session revocation. Prior QA verified session/device actions. FE SecurityDashboard; BE security routes/controllers; Session/SecurityNotification; session/security-alert tests. |

## 5. Custom HTML5 video player

| ID | Requirement | Status | Evidence and limits |
|---|---|---|---|
| V-01 | Custom controls without browser default controls | COMPLETED AND VERIFIED | HTML5 VideoPlayer uses custom controls without native controls attribute. FE VideoPlayer; videoPlayerRegressionAudit/mediaReadiness tests. YouTube uses a provider iframe. |
| V-02 | Play/pause, volume slider, mute | COMPLETED AND VERIFIED | Custom controls exist and have unit coverage. FE VideoPlayer/playbackControls; playbackControls/player regression tests. |
| V-03 | Speeds 0.5x, 1x, 1.25x, 1.5x, 2x | COMPLETED AND VERIFIED | All required speeds exist; extra 0.75x and 1.75x also offered. FE playbackControls/VideoPlayer; playback control tests. |
| V-04 | Forward/backward 10-second seek | COMPLETED AND VERIFIED | Standard backward/forward buttons, ArrowLeft/ArrowRight shortcuts, and mobile double-tap seeking use 10 seconds. Shift+Arrow retains the prior larger jump. FE playbackControls/VideoPlayer/crossBrowserMedia; playbackControls, playerKeyboard, and crossBrowserMedia tests pass. |
| V-05 | Theater, fullscreen, Picture-in-Picture | IMPLEMENTED BUT NOT VERIFIED | Controls and cross-browser helpers exist; actual feature support depends on browser/device and no browser matrix was run. FE VideoPlayer/crossBrowserMedia; cross-browser tests. |
| V-06 | Subtitles and captions | IMPLEMENTED BUT NOT VERIFIED | Python Basics now covers all 180 narration words in 25 ordered, non-overlapping cues. The 50 cue starts/ends were compared against ffmpeg-detected speech/silence boundaries in the actual 99.880s MP4 and are within 50 ms; final cue is 98.558s, followed by 1.322s of trailing silence. The local LessonSubtitle URL now selects `/subtitles/01-python-basics.vtt`; its previous URL selected the stale `python-basics-test.vtt`. A Python-Basics-only cache version was added. Browser playback/listening remains unverified. Original backup: `frontend/.subtitle-backups/01-python-basics.original-20261120.vtt`. |
| V-07 | Current time, duration, remaining time | COMPLETED AND VERIFIED | Player displays elapsed/duration/remaining media state. FE VideoPlayer/mediaDuration; duration/player tests. |
| V-08 | Buffer progress, loading, quality information | IMPLEMENTED BUT NOT VERIFIED | Buffer bar, loading/retry/error states, resolution and quality selector exist. FE VideoPlayer/playbackControls; NetworkRecovery/videoQualityAndPreview/mediaReadiness tests. No throttled browser test. |
| V-09 | Next-video countdown and cancel | COMPLETED AND VERIFIED | End countdown supports cancel/play next. FE VideoPlayer/YouTubePlayer; VideoNavigation/player regression tests. |
| V-10 | Resume last watched position | COMPLETED AND VERIFIED | Saved position is supplied on mount; completed lesson restarts at zero. FE App/VideoPlayer/playbackControls; course progress tests. |
| V-11 | Periodically save progress | COMPLETED AND VERIFIED | Time updates, seeks, source changes, unmount save position; backend calculates completion. FE VideoPlayer/App; BE lesson progress; course-progress tests. |
| V-12 | Configurable completion percentage | COMPLETED AND VERIFIED | LESSON_COMPLETION_THRESHOLD_PERCENT with 90% default; progress tests exercise threshold. BE lesson-progress-coverage/course.service; course-progress tests. |
| V-13 | Prevent multiple simultaneous videos | IMPLEMENTED BUT NOT VERIFIED | Each Vidora HTML5 and YouTube player registers only its own pause callback. Starting playback pauses other registered Vidora players in the tab and broadcasts a validated ID-only signal through BroadcastChannel plus storage-event fallback. Listeners/channels close after final unregister; unrelated media is never enumerated or paused. playbackCoordinator tests cover same-tab, simulated cross-tab, fallback, invalid messages, and cleanup. The Nov 20 browser QA attempt could not reach a browser; real-browser cross-tab verification remains outstanding. |
| V-14 | All advertised keyboard shortcuts | IMPLEMENTED BUT NOT VERIFIED | UI advertises Space, arrows/Ctrl arrows, volume, mute, speed, fullscreen, PiP, theater, subtitles, next/previous, mobile double tap. Unit tests cover selected behavior; full browser check absent. FE playerKeyboard/VideoPlayer; keyboard tests. |
| V-15 | Mouse interaction and timeline hover previews | IMPLEMENTED BUT NOT VERIFIED | Pointer seek and timestamp/thumbnail preview exist; unit tests only, no browser interaction pass. FE VideoPlayer/playbackControls; videoQualityAndPreview tests. |
| V-16 | Hide controls and restore on interaction | IMPLEMENTED BUT NOT VERIFIED | Hide timer, focus retention, pointer/touch reappearance exist; no usability run. FE VideoPlayer; player regression tests. |
| V-17 | Actual browser compatibility | IMPLEMENTED BUT NOT VERIFIED | Cross-browser helpers/tests exist, but recorded report marks interactive browser checks untested. |

## 6. Real-time video calling

| ID | Requirement | Status | Evidence and limits |
|---|---|---|---|
| L-01 | One-to-one and group calls | IMPLEMENTED BUT NOT VERIFIED | Meeting type and participant caps support both; P2P/LiveKit client paths exist. LiveKit credentials incomplete and no two-device call. FE CallsPage; BE call.service; Meeting; call tests. |
| L-02 | Unique meeting links and room IDs | COMPLETED AND VERIFIED | UUID-derived room code is stored and invite URL generated. FE CallsPage; BE call.service; Meeting; call tests. |
| L-03 | Microphone and camera controls | IMPLEMENTED BUT NOT VERIFIED | Browser media, toggles, signaling, and LiveKit publish are implemented and covered by unit tests. The user reports the in-call mute/camera buttons do not respond; the supplied screenshot shows the controls but no resulting click state. The available browser could not be inspected, so the issue was not reproduced or corrected. FE CallsPage/livekitCallClient/PreJoinPreview; BE call.service; MeetingParticipant; media/LiveKit tests. |
| L-04 | Front/rear camera switch on mobile | IMPLEMENTED BUT NOT VERIFIED | Facing constraint, device enumeration and switching exist; no mobile device tested. FE CallsPage/callDeviceSelection/livekitCallClient; device tests. |
| L-05 | Screen sharing | IMPLEMENTED BUT NOT VERIFIED | Display capture, peer/SFU publication and sharing state exist. FE CallsPage/livekitCallClient; BE call.service; collaboration/LiveKit tests. Browser permission path untested. |
| L-06 | Leave/end call | COMPLETED AND VERIFIED | Leave, host end, room grace state, and signals are implemented/tested. FE CallsPage; BE call.service; Meeting/MeetingParticipant; call tests. |
| L-07 | Participant list | IMPLEMENTED BUT NOT VERIFIED | Server state and participant grid exist; component tests, no browser call. FE CallsPage/ParticipantVideoGrid; BE call.service; MeetingParticipant; grid tests. |
| L-08 | Raise hand | COMPLETED AND VERIFIED | State flag, update signal, and UI badge. FE CallsPage/ParticipantVideoGrid; BE call.service; MeetingParticipant; call collaboration/component tests. |
| L-09 | In-call chat | COMPLETED AND VERIFIED | Authenticated chat and encrypted payloads; backend rejects plaintext. FE CallsPage/callEncryption; BE call routes/service; MeetingChat; call/encryption tests. |
| L-10 | Emoji reactions | COMPLETED AND VERIFIED | Allowlist, throttling, signal broadcast, UI. FE CallsPage/callCollaboration; BE call.service; collaboration tests. |
| L-11 | File sharing | COMPLETED AND VERIFIED | P2P/server transfer validates metadata and requires encrypted server uploads. FE CallsPage/callFileTransfer/callEncryption; BE call.service; MeetingFile; file-transfer/encryption tests. |
| L-12 | Participant names and speaking indicators | IMPLEMENTED BUT NOT VERIFIED | Names and speaking monitor/highlight exist; unit/component tests only. FE ParticipantVideoGrid/callSpeaking; tests; no live UI check. |
| L-13 | Microphone/camera status | IMPLEMENTED BUT NOT VERIFIED | State badges and LiveKit mute events exist. FE ParticipantVideoGrid/livekitCallClient; BE call.service; LiveKit/grid tests. |
| L-14 | Connection quality | IMPLEMENTED BUT NOT VERIFIED | LiveKit quality events and P2P connection states map to UI. LiveKit absent and no quality observed in a real call. FE livekitCallClient/CallsPage/callRecovery; call tests. |
| L-15 | Call duration | COMPLETED AND VERIFIED | Stable meeting start time and one-second duration updates. FE CallsPage/callRecovery; call tests. |
| L-16 | Host mute participant | COMPLETED AND VERIFIED | Host/co-host action authorization and mute signal. FE CallsPage; BE call.service; call/call-management tests. |
| L-17 | Host remove participant | COMPLETED AND VERIFIED | Removal signal and rejoin denial tested. BE call.service; MeetingParticipant; call tests. |
| L-18 | Host lock meeting | COMPLETED AND VERIFIED | Lock/unlock and join rejection tested. FE CallsPage; BE call.service; Meeting; call tests. |
| L-19 | Assign co-host | COMPLETED AND VERIFIED | Assign/revoke and moderator role checks. FE CallsPage; BE call.service; MeetingParticipant; call-management/collaboration tests. |
| L-20 | Set screen-share permissions | COMPLETED AND VERIFIED | Meeting restriction persists and is enforced. FE CallsPage; BE call.service; Meeting; call-collaboration tests. |
| L-21 | Set chat permissions | COMPLETED AND VERIFIED | Restriction persists and non-moderator chat is blocked. FE CallsPage; BE call.service; Meeting; call-collaboration tests. |
| L-22 | Optional recording | NOT IMPLEMENTED | MeetingRecording model/status enum exist only. No recording route, service, client control, lifecycle, or LiveKit egress integration found. |
| L-23 | Reconnect after network interruption | IMPLEMENTED BUT NOT VERIFIED | ICE restart retries and LiveKit reconnect callbacks exist; tests simulate transitions but no real network interruption. FE callRecovery/CallsPage/livekitCallClient; recovery tests. |
| L-24 | Recover after browser refresh | IMPLEMENTED BUT NOT VERIFIED | Meeting session storage and idempotent repeat join exist; no real browser refresh check. FE callRecovery/CallsPage; BE call.service; reliability tests. |
| L-25 | Switch devices during call | IMPLEMENTED BUT NOT VERIFIED | Device selection and LiveKit device switching unit tested; no physical device switch. FE callDeviceSelection/livekitCallClient; tests. |
| L-26 | Handle denied media permissions | IMPLEMENTED BUT NOT VERIFIED | Permission errors map to user guidance and retry; no real deny/retry browser run. FE callMedia/callPermissions/PreJoinPreview; tests. |
| L-27 | Noise suppression | IMPLEMENTED BUT NOT VERIFIED | getUserMedia requests echo cancellation, noise suppression, and auto gain; support depends on browser/driver. FE CallsPage; media tests. |
| L-28 | Low-bandwidth adaptation | IMPLEMENTED BUT NOT VERIFIED | LiveKit enables adaptiveStream/dynacast; P2P recovery exists but no demonstrated adaptation. LiveKit unavailable for verification. FE livekitCallClient/callRecovery; unit tests. |
| L-29 | Participant limits | COMPLETED AND VERIFIED | Creation bounds 2–100; group default 50, one-to-one default 2; join rejects full room. BE call.controller/call.service; Meeting.maxParticipants; call tests. |
| L-30 | Secure meeting authentication | COMPLETED AND VERIFIED | Auth required on call routes; membership/host checks and room-scoped short-lived LiveKit tokens. BE call.routes/controller/service; Meeting/MeetingParticipant; call authorization tests. |
| L-31 | End-to-end encryption where supported | IMPLEMENTED BUT NOT VERIFIED | AES-GCM protects chat/files with key in invite fragment; LiveKit media E2EE enables only on supported browsers with key. P2P media otherwise uses WebRTC transport encryption. No LiveKit/two-device E2EE session tested. FE callEncryption/livekitCallClient/CallsPage; encryption tests. |

## External integration blockers and manual verification

| Integration | Current safe observation | Remaining evidence gap |
|---|---|---|
| Razorpay | Test key format, key-secret presence, and saved Test Mode checkout configuration ID pass local presence checks. User screenshots show Checkout opening, a provider-side failure, and a prior incomplete-order response. | UPI visibility still not confirmed; webhook secret and public HTTPS API host are absent. No payment, webhook, or activation completed. |
| OTP/receipt email | SMTP and receipt-provider settings are present. | `QA_EMAIL_TO` is absent; no controlled inbox or actual OTP/receipt delivery verified. |
| LiveKit | LiveKit URL/key/secret are absent. | SFU path and group calls cannot be live verified yet; P2P fallback may be network-limited. |
| TURN | TURN URL and shared secret are absent. | Reachable relay and relay candidate unverified. |
| Translation | Harmless provider smoke previously returned translations for 43 target codes. | Human language quality and production provider reliability remain unchecked. |
| Browser/device | No interactive browser walkthrough recorded; screenshot proves checkout open only. | Browser UI, mobile layout, downloads, playback/subtitles, permissions, and two-device calls remain open. |

### Manual test procedure

Use isolated QA accounts and records. Never use live payment credentials or production account data.

1. **Comments:** use two learner profiles and a moderator. Post in several scripts; reply, mention, react, edit/delete, sort, report, approve/reject, and inspect history/notifications. Set preferred language, reload, translate harmless text, and record provider errors separately from quality. Try duplicate content, repeated emoji, malicious links, concurrent edits, deleted parents, mixed scripts, and transliteration.
2. **Downloads:** use Free/Bronze/Silver/Gold accounts and compare actual limits. Check history fields and saved file bytes; repeat requests, start concurrent downloads from two devices, interrupt a transfer, and inspect status/resume. Confirm next IST daily reset with QA data only.
3. **Razorpay payment:** use only rzp_test_ credentials in ignored backend/.env. Compare Checkout amount with server order amount/currency for each plan/period. Complete a provider test-mode payment only in the provider’s test environment; separately test its documented failure and close flows.
4. **Razorpay signature:** verify backend HMAC and provider-fetched captured payment/order IDs, amount, currency, and receipt. Try tampered callback data in QA and confirm access remains unchanged. A client callback is not proof of activation.
5. **Razorpay webhook:** configure a public HTTPS endpoint at /api/v1/subscriptions/webhook, set matching webhook secret locally, subscribe to payment.captured, confirm provider delivery and backend verification, then replay event and confirm idempotence. Current webhook secret/public host are missing.
6. **Razorpay activation:** after verified capture, inspect history/DB fields, invoice, dates, plan access, failure/no-access, duplicate handling, cancellation through expiry, and expiry downgrade in an isolated QA DB. Check provider acceptance of receipt and then actual inbox receipt separately.
7. **Login:** configure a controlled mailbox; request OTP on new browser/IP; verify arrival without recording the code. Test wrong/expired/replayed codes, resend limits, device revocation, and session revocation. Verify theme at 04:59, 05:00, 11:59, and 12:00 IST and on a second device. Mobile OTP requires implementation first.
8. **Player:** test desktop and mobile browsers. Confirm 10-second forward/backward seek, shortcuts, PiP/fullscreen, multiple players/tabs, network loading and progress restore. Listen to subtitles at start/middle/end, including the corrected Python Basics VTT.
9. **Calls:** configure LiveKit and valid public TURN, then join from two authenticated devices. Test one-to-one/group, permissions, device switching, mute/camera, screen share, chat, encrypted files, host actions, disconnect/reconnect, refresh, quality/duration, E2EE, and relay connectivity. Recording cannot pass before a recording flow exists.

## Prioritized fixes

1. **P0 - Verify subtitle playback in a real browser.** Python Basics now has full narration coverage and cue timing aligned to detected audio boundaries; browser listening remains unverified.
2. **P0 — Complete Razorpay webhook configuration and test-mode verification.** Add webhook secret and public HTTPS endpoint; verify payment, signature, webhook, activation, replay, failures, and expiry. Checkout-open is the only manual payment evidence.
3. **P0 — Verify OTP/receipt delivery to a controlled QA inbox.** Implement mobile/SMS OTP if required.
4. **P0 — Configure LiveKit and valid TURN, then test two devices**, including a network that requires relay.
5. **P1 — Implement or remove the recording requirement.** A model alone is not recording.
6. **P1 — Run browser QA** for comments, downloads, security, subscription states, player/subtitle sync, and calls, including mobile/responsive checks. This audit did not manually verify the new playback coordination in a browser.
7. **P1 — Add targeted checks** for concurrent edits, multilingual safety/translation quality, interrupted download status, and provider webhook replay in isolated QA.
8. **P2 — Reassess performance after functionality is stable.** Recorded deferred LiveKit chunk is about 599 kB, above Vite’s 500 kB warning; no load test or reserved local-media CDN capacity is recorded.

## Demonstration and submission readiness

| Task | Ready for full demonstration? | Reason |
|---|---|---|
| 1. Multilingual commenting | **No** | Core tests pass; browser cross-account and multilingual quality/edge checks remain. |
| 2. Video download management | **No** | Quota/stream QA passed; browser save/interruption/UI checks remain and device restriction is absent. |
| 3. Subscription and Razorpay | **No** | Test Checkout opening is evidenced; payment/webhook are not, and webhook configuration is incomplete. Renewal automation is absent. |
| 4. Login security and device tracking | **No** | Code/tests exist; controlled inbox delivery, cross-device check, and mobile OTP remain. |
| 5. Custom HTML5 player | **No** | Python Basics subtitles are corrected and audio-boundary validated. Browser playback, subtitle synchronization across browsers, and the two player requirements still need manual verification. |
| 6. Real-time calling | **No** | LiveKit/TURN and two-device verification are missing; recording is not implemented. |

**Overall internship submission readiness: NO.** The project has broad implementation and strong recorded regression results, but the identified feature gaps, incomplete external integrations, and missing manual evidence do not support a claim that every requirement is complete.

## Player follow-up record — 20 November 2026

- Normal forward and backward buttons, ArrowRight/ArrowLeft, Ctrl+ArrowRight/Ctrl+ArrowLeft, and mobile double-tap seek by 10 seconds. The existing Shift+Arrow larger seek remains unchanged.
- Both the HTML5 player and YouTube player register with a Vidora-only coordinator. It pauses other registered player instances in the same tab and sends a versioned message containing only random tab/player/message IDs to other tabs. BroadcastChannel is used when available, with same-origin storage events as a fallback. The coordinator validates messages and removes listeners/closes its channel when the last local player unregisters.
- The coordinator does not scan the document or control media outside Vidora player instances.
- Focused validation: playbackControls.test.ts, playerKeyboard.test.ts, playbackCoordinator.test.ts, crossBrowserMedia.test.ts, and videoPlayerRegressionAudit.test.ts — 5 files, 106 tests passed. Frontend production build passed. The deferred LiveKit bundle remains about 599 kB and triggers Vite’s 500 kB chunk warning.
- No browser or real multi-tab manual verification was performed; V-13 therefore remains IMPLEMENTED BUT NOT VERIFIED.

## Razorpay UPI checkout follow-up — 20 November 2026

- **Finding:** UPI was defined in a custom Standard Checkout block and also listed in `display.hide`, which directly hid it. This is why it did not appear in the supplied Test Mode screenshot.
- **Implementation:** Removed the UPI hide rule. The UPI block is now retained alongside Razorpay's default Cards, Netbanking, and Wallet methods. Server-side order creation, test-key restriction, signature/captured-payment verification, webhook recovery/idempotency, and payment-ID matching remain unchanged.
- **Dashboard action still required if UPI remains unavailable:** In Razorpay Dashboard **Test Mode**, check **Account & Settings → Checkout Settings → Payment Configuration** and ensure the active configuration shows UPI, then save it as default if needed. Razorpay notes this setting only controls display; it cannot enable a method unavailable to the account. Its separate Payment Methods activation panel is documented as Live-mode-only, so do not switch modes or change production credentials for this check. If UPI is absent from the Test Mode configuration, the account owner must confirm Test Mode availability with Razorpay. See the official [Standard Checkout payment-method configuration](https://razorpay.com/docs/payments/payment-gateway/web-integration/standard/configure-payment-methods/), [Dashboard payment configuration](https://razorpay.com/docs/payments/dashboard/account-settings/payment-configuration), and [Dashboard payment methods](https://razorpay.com/docs/payments/dashboard/account-settings/payment-methods).
- **Automated tests:** `npm test --workspace frontend -- src/services/subscriptionCheckout.test.ts` — 1 file, 19 tests passed. `npm test --workspace backend -- tests/subscription-payment-reliability.test.ts tests/razorpay-signature.test.ts tests/subscription-webhook.test.ts` — 3 files, 28 tests passed. Coverage includes the explicit UPI block/default method setting, dismissed checkout not invoking the payment handler, payment ID/order ID/receipt/amount/currency/status mismatch rejection, failed payments, duplicate callbacks, signature validation, and webhook duplicate handling. These are automated tests with mocks/fixtures.
- **Builds:** `npm run build --workspace frontend` passed. Vite emitted its existing warning for the deferred LiveKit chunk (599.01 kB, above the 500 kB warning threshold). `npm run build --workspace backend` passed.
- **Provider verification:** No actual Razorpay Test Mode UPI payment was completed. No webhook delivery was sent or verified. Razorpay documents `success@razorpay` for simulated UPI success and `failure@razorpay` for simulated failure in its [Test Mode integration guide](https://razorpay.com/docs/server-integration/python/test-app/); use these only in Test Mode. The Dashboard enablement and provider payment/webhook checks remain outstanding.

## Comment translation, location, and emoji fixes — 20 November 2026

- **Translation:** Selecting a language now updates the current view immediately and saves the preference independently; a preference-save error no longer prevents translation. On page load, the saved preferred language automatically translates eligible visible comments. A user's own pending comment is translatable, while other users' pending comments remain inaccessible to the translation endpoint. No-candidate, success, failure, and retry states are visible. Translation-provider and browser-rendering checks remain unverified.
- **Location:** Added an explicit control in the comment composer to share an approximate city/country, update it, or stop sharing. The value uses the existing `User.location` field and appears publicly beside that user's comments. No GPS permission is requested and no schema migration was needed. The authenticated location route and clearing behavior have tests.
- **Emoji picker:** Added a keyboard-accessible, labelled emoji picker that inserts at the comment caret or replaces a selection without losing surrounding text. The insertion helper has focused tests.
- **UPI follow-up:** The screenshot is rendered by the inline subscriptions flow in `App.tsx`, which passes the shared UPI Checkout configuration. The separate `SubscriptionsPage.tsx` is not the shown route. The screenshot still shows UPI absent, so Razorpay account/payment configuration availability remains unresolved. No payment was initiated.
`- **Regression check after screenshot:** The focused checkout configuration suite passed (1 file, 20 tests); the root production build passed again on Node 22.23.5. These do not prove the provider will display UPI. No post-change browser/payment verification is claimed.
- **Latest regression after these changes:** frontend 45 files / 425 tests passed; backend 58 files passed, 1 skipped, 592 tests passed / 3 skipped on isolated QA schema `vidora_qa_release_20261119`. Root production build passed on Node 22.23.5. The deferred LiveKit chunk still triggers the Vite >500 kB warning.
- **Browser/provider verification:** Browser surfaces were unavailable; no visual comment-picker/location check or Checkout screen verification was performed. No translation quality result, Razorpay payment, or webhook delivery is claimed.

## Focused playback browser QA attempt — 20 November 2026

- **Browser/version:** Not captured. The available computer-control runtime exposed no browser surfaces (`cua.getState()` returned empty `apps` and `browsers` arrays). Windows browser discovery via `sky.list_apps()` failed twice with `Computer Use native pipe is unavailable: failed to connect native pipe: The system cannot find the file specified (os error 2)`. No Vidora page or DevTools console could be inspected.
- **Overall result:** All requested checks below are **NOT TESTED**. The steps are recorded to distinguish work that was not run from a passing or failing browser observation. No reproducible browser defect was observed because the checks could not be started.

| Check | Status | Browser/version | Exact steps and actual observation | Reproducible defect |
|---|---|---|---|---|
| Forward button | NOT TESTED | Not captured | Not run: open a Vidora video, note its current time, click the forward control once, and inspect whether time advances exactly 10 seconds. No browser was available to perform these steps. | None observed; behavior unverified. |
| Backward button | NOT TESTED | Not captured | Not run: note current time, click the backward control once, and inspect whether time decreases exactly 10 seconds. No browser was available. | None observed; behavior unverified. |
| Right Arrow | NOT TESTED | Not captured | Not run: focus a Vidora player, note current time, press Right Arrow once, and inspect the time delta. No browser was available. | None observed; behavior unverified. |
| Mobile double-tap | NOT TESTED | Not captured | Not run: use a touch-capable browser, note current time, double-tap the right side of the player, and inspect the time delta. No touch-capable browser was available. | None observed; behavior unverified. |
| Seeking near video boundaries | NOT TESTED | Not captured | Not run: seek to near the beginning and invoke backward/forward, then seek near the end and invoke forward/backward; inspect that time stays within zero and media duration. No browser or media state was available. | None observed; behavior unverified. |
| Same-tab Vidora players | NOT TESTED | Not captured | Not run: open videos A and B in two Vidora player instances in one tab, start A, then B, and inspect whether A pauses; reverse the order. No browser was available. | None observed; behavior unverified. |
| Unrelated HTML5 media in the Vidora tab | NOT TESTED | Not captured | Not run: while unrelated HTML5 media is playing on a page with Vidora players, start another Vidora video and inspect whether the unrelated media continues. No browser was available. | None observed; behavior unverified. |
| Cross-tab order A then B | NOT TESTED | Not captured | Not run: open Vidora video A in tab 1 and B in tab 2, start A then B, and inspect whether A pauses. No browser was available. | None observed; behavior unverified. |
| Cross-tab reverse order | NOT TESTED | Not captured | Not run: start B then A in the two tabs and inspect whether B pauses. No browser was available. | None observed; behavior unverified. |
| BroadcastChannel and storage fallback | NOT TESTED | Not captured | Not run: exercise cross-tab coordination with BroadcastChannel available, then where feasible repeat with that path unavailable so storage events are used. No browser was available to inspect or vary either path. | None observed; behavior unverified. |
| Close a playing tab | NOT TESTED | Not captured | Not run: close a tab while its Vidora video is playing, then start another Vidora player and inspect whether stale registration blocks playback. No browser was available. | None observed; behavior unverified. |
| Navigate away and stale registration | NOT TESTED | Not captured | Not run: navigate away from a Vidora player, then start playback in another Vidora player and inspect whether it starts and prior players are no longer coordinated. No browser was available. | None observed; behavior unverified. |
| Unrelated websites/media | NOT TESTED | Not captured | Not run: play media on an unrelated website, start a Vidora video in another tab, and inspect whether the unrelated media continues. No browser was available. | None observed; behavior unverified. |
| Browser console | NOT TESTED | Not captured | Not run: open DevTools for the Vidora page, repeat the seek and coordination checks, and inspect for console errors. No browser or console was available. | None observed; console not inspected. |

- V-13 remains **IMPLEMENTED BUT NOT VERIFIED**. Automated tests and this unsuccessful browser-discovery attempt are not evidence of real-browser multi-tab behavior.

## Final local completion pass — 21 November 2026

- **Development runtime:** `.nvmrc` and `.node-version` select Node 22.23.5 (satisfying the requested 22.22.0+). `.vscode/settings.json` prepends the installed 22.23.5 runtime for new integrated terminals. The machine-wide `node` command still resolves to 22.20.0 outside project settings; restart existing terminals or use a version manager.
- **Manual renewal:** A paid user can choose Renew plan. Verified same-plan payment extends access from the existing unexpired expiry and records the next renewal date; the prior access remains valid until its original expiry. Automatic billing stays disabled. Focused backend/current-subscription/frontend tests cover the new behavior.
- **Location login security:** A known device now requires OTP when its resolved city/state/country has not been seen on a successful login. This is covered by an auth regression test; real provider/browser behavior remains open.
- **Subtitle response:** Original backup remains at `frontend/.subtitle-backups/01-python-basics.original-20261120.vtt`; corrected track remains at `frontend/public/subtitles/01-python-basics.vtt`. Word coverage is 164/180 before and 180/180 after. ffmpeg silence-boundary analysis used the actual local narration file; this is audio-derived timing evidence, not browser listening evidence. Cache invalidation applies only to Python Basics.
- **Checkout diagnostic:** The generic incomplete-order error now lists invalid response field names only (never field values or credentials), making the next failed local attempt diagnosable. The supplied checkout screenshots are not enough to identify which order field was invalid. This turn found no backend listener on `localhost:5000`, so no fresh order response or actual Checkout could be inspected.
- **Regression/build:** Frontend 45 files / 435 tests passed; backend 60 files / 600 tests passed against isolated QA schema `vidora_qa_release_20261119`. The updated frontend production build passed on Node 22.23.5; backend production build passed in the same local verification pass. Dependency audit found 0 production vulnerabilities. Vite's deferred LiveKit chunk warning remains (599.01 kB). `git diff --check` passed.
- **Browser QA:** Not performed. Computer Use could not discover any Windows app because its native pipe failed twice; browser/version and console are therefore unavailable. No live call control, subtitle playback, cross-tab player, responsive UI, or Razorpay UPI behavior is claimed as verified. The localhost backend was stopped during this pass.
- **Remaining external steps:** Supply a controlled `QA_EMAIL_TO`; configure a public HTTPS webhook endpoint and matching webhook secret; confirm the saved UPI configuration is active in Razorpay Test Mode and reopen checkout; configure LiveKit plus a valid reachable TURN relay; then perform browser and two-device checks. These actions need provider/account configuration and real device/browser observations.

## Player timeline duration follow-up — 21 November 2026

- The supplied screenshot shows playback at 0:08 with a displayed total duration of 0:06 and a nearly full timeline. All nine entries in the local media manifest have source, 480p, and 720p renditions; all 27 files' actual durations match their manifest values.
- `VideoPlayer` previously read duration on `loadedmetadata` only. It did not update the duration if the browser revised it later, so the timeline could keep a stale short denominator while playback continued. The shared player now listens for `durationchange`, resynchronizes on playback time updates, and clamps timeline/slider progress to valid bounds. This covers hosted HTML5 lesson videos across courses, including local and remote MP4 streams; YouTube lessons use YouTube's own timeline.
- Added regression coverage for a media duration changing from 6 seconds to 99.88 seconds, live/invalid durations, listener cleanup, and progress clamping. Frontend suite: 45 files / 435 tests passed. Combined production build passed on Node 22.23.5; Vite still warns about the 599.01 kB deferred LiveKit chunk.
- This code defect matches the displayed mismatch, but the updated player has not been exercised in the user's browser. Reload lessons in each course and confirm their displayed duration matches the media and each timeline advances proportionally. For Python Basics, expect about 1:40. If any lesson still displays a short duration, inspect the actual stream response/source being served; that would indicate the browser is not receiving the media whose duration was validated here.


## Razorpay saved Test Mode configuration wiring - 20 November 2026

- The supplied Dashboard screenshot shows a saved UPI configuration with its own configuration ID; the Standard Payment Options card remains separate. This explains why sending only the runtime display block did not select the saved configuration.
- Vidora now returns `RAZORPAY_CHECKOUT_CONFIG_ID` from the backend order response and passes it as `checkout_config_id` when opening Standard Checkout. The local ignored `backend/.env` uses the Test Mode ID shown in the screenshot. Test and Live IDs must be configured separately.
- Focused checks: frontend checkout configuration, 1 file / 21 tests passed; backend payment reliability, signature, and webhook suites, 3 files / 29 tests passed. Root production build passed on Node 22.23.5; the deferred LiveKit chunk warning remains.
- No real payment, webhook delivery, or post-change browser checkout was performed. Restart the backend and open a fresh checkout to verify Razorpay displays the saved UPI configuration.

## Razorpay Test Mode Dashboard follow-up - 20 November 2026

The latest supplied Dashboard screenshot still has Standard payment options selected; the saved UPI configuration is present but is not the default selection. In Test Mode, select the saved UPI configuration and use its options menu to choose Save as Default, then Save all changes. Vidora also passes the saved configuration ID at Checkout, and the local backend must be restarted to load `RAZORPAY_CHECKOUT_CONFIG_ID`. No UPI display after those steps has been browser-verified yet.

## Razorpay order-level Checkout configuration - 20 November 2026

- The missing integration point was the Razorpay Orders API request: Vidora previously returned `RAZORPAY_CHECKOUT_CONFIG_ID` to Checkout options but did not include `checkout_config_id` in the server-side order creation payload.
- `createSubscriptionOrder` now passes the optional environment value into `createRazorpayOrder`; that service conditionally includes it in `orders.create`. Orders without the variable keep the prior amount/currency/receipt payload.
- The local ignored `backend/.env` is set to the exact Test Mode ID supplied by the user. No Razorpay secrets, credentials, plan values, subscription dates, or database schema were changed.
- Focused tests: frontend checkout 1 file / 21 passed; backend order, subscription reliability, signature and webhook 4 files / 31 passed. Root production build passed. No payment or webhook was initiated, and UPI visibility still requires manual Checkout confirmation.

## Razorpay checkout launch blocked by incomplete order response - 20 November 2026

- The latest supplied Vidora screenshot shows the frontend message `The payment order response was incomplete. No payment was started.` This message is emitted before Razorpay Checkout opens, when `isValidTestCheckoutOrder` rejects the API response. No payment was started.
- The screenshot does not expose the response fields, so the specific missing or malformed field cannot be identified from the image alone. The authenticated order response was not available for inspection in this session. Local backend health responds successfully, and the ignored backend `.env` contains a Test Mode key ID and the supplied Test Mode configuration ID (values not printed).
- UPI visibility is **NOT VERIFIED**: Checkout did not open, so the screenshot provides no evidence that Razorpay has activated or displayed UPI. The order-level `checkout_config_id` wiring is present in source; restart the backend to load local environment changes, then inspect the `/subscriptions/orders` response if the message persists. Share only field names/types, never Authorization headers or secret values.

## Razorpay Checkout failure follow-up - 20 November 2026

- A later screenshot shows Razorpay Checkout opened and then displayed its own `Payment Failed` error. This is distinct from the earlier frontend order-response validation message.
- The frontend was sending the saved `checkout_config_id` both in the backend order creation request and as an extra Checkout.js option. Razorpay's saved-configuration documentation places this ID on order creation. Removed the extra Checkout.js option; the backend continues to attach the configuration to the order. When no saved ID is configured, Vidora retains its runtime UPI display configuration.
- Focused verification after the change: frontend checkout 1 file / 21 tests passed; backend payment/order/signature/webhook 4 files / 31 tests passed; root production build passed. The frontend build continues to report the existing large LiveKit chunk warning.
- No browser checkout or payment was performed after this code change. UPI display and payment success remain **NOT VERIFIED** until the user opens a fresh Test Mode Checkout and confirms the UPI option. No payment was initiated by these automated checks.

## Consolidated manual verification checklist — 8 December 2026

This checklist preserves the useful actions from the archived readiness snapshot. Its status follows the evidence recorded in this audit; an unchecked item has not been verified.

- [ ] **Two-device call:** Join the same room from two accounts and verify bidirectional audio and video, screen sharing, and recovery after device or network changes. No two-device browser call is recorded as verified.
- [ ] **Subtitle listening:** Listen at the beginning, middle, and end of Python Basics with subtitles enabled. The 25 cue timings were compared with audio boundaries, but browser playback and listening remain unverified.
- [ ] **Controlled OTP delivery:** Request an OTP using a controlled QA inbox and verify delivery and expiry behavior. No controlled recipient or successful delivery is recorded.
- [ ] **Razorpay Test Mode checkout:** Reopen Checkout and verify the configured methods and failure/close flows. The evidence records Checkout opening and a provider failure; no successful test payment or webhook delivery is recorded.
- [ ] **Browser walkthrough:** Check comments, downloads, player controls, responsive/mobile layouts, and call controls in supported browsers. A complete interactive browser walkthrough is not recorded.