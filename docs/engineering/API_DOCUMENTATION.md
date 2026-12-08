# API Documentation

API prefix: /api/v1

Planned modules:
- Authentication
- Users and Profiles
- Videos and Playback
- Subscriptions and Payments
- Downloads
- Comments and Moderation
- Account Security
- Meetings

Endpoint specifications will be documented as the APIs are implemented.

- `GET /auth/me` — return the authenticated user's current profile, including the database role.

## Lesson comments and moderation

All endpoints require a bearer token. Reading and posting requires enrollment
in the course containing the lesson (ADMIN accounts may bypass that check).
Only accounts with the database role `ADMIN` can access moderation queues,
review comments or reports, or use moderator-only comment actions. Comments
accept Unicode text up to 2,000 characters and an optional BCP 47 language tag
such as `en`, `hi`, or `zh-Hans`. Suspicious personal
attacks and harassment are held as `PENDING`; clear profanity, spam, malicious
links, and symbol flooding are rejected. Other comments may be auto-approved
unless `COMMENT_REQUIRE_PRE_MODERATION=true`. Only approved comments are visible
to other learners. Each user has a unique username for `@username` mentions.
Authors can see their own
pending comments and edit or delete them during the configured time windows.

- `GET /comments/lessons/:lessonId?sort=newest|oldest|mostLiked|relevant` — sort the comment list.
- `POST /comments/lessons/:lessonId` — create `{ "content": "...", "language": "en", "parentId": "..." }`.
- `GET /notifications/mentions` — list the caller's latest mentions after their comments are approved.
- `DELETE /comments/:commentId` — soft-delete as its author within the delete window or as a moderator at any time.
- `GET /comments/moderation/pending` — list pending comments for moderators.
- `PATCH /comments/:commentId/moderation` — review with `{ "status": "APPROVED" }` or `{ "status": "REJECTED" }`.

Additional comment operations:

- `PATCH /comments/:commentId` — edit your own comment during the configured edit window; edits create a revision and return to moderation.
- `PUT /comments/:commentId/reaction` — set `{ "type": "LIKE" }` or `{ "type": "DISLIKE" }`.
- `POST /comments/:commentId/report` — report an approved top-level comment or reply by its `commentId`, using `SPAM`, `HARASSMENT`, `HATE_SPEECH`, `OFFENSIVE`, `IMPERSONATION`, `MISINFORMATION`, or `OTHER`.
- `GET /comments/:commentId/history` — view the author's revisions and moderation history.
- `POST /comments/lessons/:lessonId/:commentId/translate` — translate an approved comment to a BCP 47 `targetLanguage`; when omitted, the saved preferred language is used.
- `GET /comments/captcha/challenge` — issue a short-lived, single-use built-in check when repeated posting triggers the CAPTCHA gate.
- `GET /comments/moderation/reports` and `PATCH /comments/moderation/reports/:reportId` — review reports.

Translation works without extra setup. Kannada and Hindi use Bhasini; other
languages use MyMemory, with LibreTranslate as a fallback. Set
`TRANSLATION_API_URL` and, if required, `TRANSLATION_API_KEY` to use a private
LibreTranslate-compatible endpoint instead. `BHASINI_API_KEY` is optional.
Comment text is sent to the selected translation service, and public providers
apply their own usage limits. MyMemory documents 5,000 anonymous characters per
day; setting `TRANSLATION_MYMEMORY_EMAIL` opts into its higher 50,000-character
limit and sends that contact email with each request.

When the backend's repeated-posting gate requires a check, the client uses
Cloudflare Turnstile if `VITE_TURNSTILE_SITE_KEY` and the backend's
`TURNSTILE_SECRET_KEY` are configured. If the site key is absent, the Turnstile
script or widget cannot load, or loading exceeds eight seconds, the client
switches to the built-in arithmetic challenge. The backend also requests that
challenge if it returns `CAPTCHA_UNAVAILABLE`, such as when its verification
secret is missing. The arithmetic challenge is issued by
`GET /comments/captcha/challenge`; it is stored server-side, expires after five
minutes, and can be used once by the account that requested it.

A rejected Turnstile token resets the widget and displays a retry message. A
server-side Turnstile verification request that exceeds its eight-second
timeout also displays a retry error; it does not automatically switch to
arithmetic. In either case, the form offers a
“Use the built-in check” action. The comment endpoint also limits posting
attempts. New comments enter moderation. URLs, common profanity,
configured blocked/spam terms, duplicate text, and repeated symbols or emoji
are rejected automatically. Configure `COMMENT_BLOCKED_TERMS`,
`COMMENT_SPAM_TERMS`, `COMMENT_EDIT_WINDOW_MINUTES`, and
`COMMENT_DELETE_WINDOW_MINUTES` on the backend. Rate limits apply per process,
so production deployments with multiple API instances should add a shared
limiter store.
Comment mentions use the existing `CommentMention` records. They become visible
in the notification feed only after moderation approval; the current schema has
no read/unread marker.

For local development without Razorpay, set `DEMO_PAYMENTS_ENABLED=true` in the
backend environment. Demo plan changes receive a unique invoice reference, so
the same user can change plans more than once in a day. Choosing Free cancels
the paid subscription at its expiry; paid access remains available until then.

## Downloads and course access

- `GET /downloads/usage` — current plan and daily usage.
- `GET /downloads/history` — download audit history.
- `POST /downloads/:lessonId` — reserve quota and return a short lived signed Vidora download URL.
- `GET /downloads/file/:token` — stream the authorized file, supports HTTP range requests.
- `GET /courses/stream/:token` — stream an enrolled lesson after rechecking plan access.

Course media is proxied through the API. Configure `API_PUBLIC_URL` and a
comma-separated `DOWNLOAD_ALLOWED_HOSTS`; source URLs are never returned to the
browser. Lesson responses include a server-computed `downloadAvailable` flag
based on the stored source URL and exact host allowlist; it describes source
configuration only. Download requests still recheck authentication, enrollment,
subscription access, and quota. Duplicate downloads of the same lesson on the same IST day reuse the
existing authorization and do not use another quota slot. Audit records store
the plan, request IP, browser, OS, and device type. File size is filled when the
upstream reports it.

### Configuring lesson media locally

Vidora has no public course media editor. Course managers configure a lesson on
the backend host. To add a public provider course page, run
`npm run lesson:link --workspace=backend -- --course "UI/UX Design Fundamentals"
--lesson "Introduction to UI/UX" --url "<authorized-https-course-page>"`.
Replace the placeholder with the provider page you are authorized to link to.
Vidora opens this page in a new tab, marks it as external, and does not enable
Vidora downloads for it. The local command accepts only HTTPS URLs without
embedded credentials and updates only the named lesson. It has no public API
counterpart.

For videos hosted for Vidora playback and downloads, use
`npm run lesson:media --workspace=backend -- --course "UI/UX Design Fundamentals"
--lesson "Introduction to UI/UX" --url "<authorized-direct-mp4-url>"
[--duration-sec 600]`. Add the direct MP4 URL's exact hostname to
`DOWNLOAD_ALLOWED_HOSTS` in `backend/.env` first. Omit duration when unknown; the
player reads actual media metadata when it loads. The media command requires
HTTPS, MP4, and an explicitly allowed host. Configuring a hosted video clears an
external page link and stale YouTube video ID, and configuring an external page
clears the hosted source, so each lesson has one clear content type. Cloudinary
MP4 URLs use the exact host `res.cloudinary.com`, which is included in the
backend example configuration; add only providers you trust to the real
`DOWNLOAD_ALLOWED_HOSTS` setting.

For production, set frontend `VITE_API_BASE_URL` to the public API prefix, for
example `https://api.example.com/api/v1`, before building the frontend. Set the
backend `API_PUBLIC_URL` to the matching public API origin, for example
`https://api.example.com`, so signed playback and download URLs point to the
deployed backend. The local default remains `http://localhost:5000/api/v1`.

### Local download-flow fixture

The Cloudinary sample download fixture is now hidden from student-facing course,
playback, and download endpoints. Its local database fixture script remains
available for development cleanup; it does not publish a course in the Vidora UI.

## Billing

`GET /subscriptions/plans` returns Free, Bronze, Silver, and Gold prices with
monthly, quarterly, and yearly options. `POST /subscriptions/orders` accepts
`{ "plan": "SILVER", "billingPeriod": "YEARLY" }`. After Razorpay checkout,
`POST /subscriptions/verify` verifies the signature and captured payment before
activating access. `GET /subscriptions/history` returns invoices and payment
history. The current renewal policy is manual; auto renewal remains off.
Receipts are emailed when Resend is configured with `RESEND_API_KEY` and
`EMAIL_FROM`. For recovery when the checkout callback is lost, configure a Razorpay
webhook for `POST /api/v1/subscriptions/webhook`, subscribe to `payment.captured`,
and set the same webhook secret as `RAZORPAY_WEBHOOK_SECRET`. The endpoint validates
the webhook signature and independently fetches payment and order status before
activating access. Until the webhook is configured and reachable, recovery depends
on retrying the authenticated checkout verification request.
`POST /subscriptions/:subscriptionId/receipt` retries email delivery for the
authenticated owner's recorded payment (limited to three attempts per process
per hour). `GET /subscriptions/:subscriptionId/invoice` downloads an owner-scoped
printable HTML payment receipt. These documents use stored payment details and
are not a tax invoice. Both require a completed Razorpay payment and invoice
number; demo subscriptions do not qualify.

## Account security

New browsers or IP addresses receive an email OTP. `POST /auth/verify-otp`
accepts the challenge ID, 6 digit code, and trusted device choice. Login OTP
delivery requires `RESEND_API_KEY` and `EMAIL_FROM`; OTPs are never written to
logs or returned by the API. Automated tests mock the mail adapter. A code
expires after 10 minutes, permits five attempts, and a newly issued challenge
invalidates the previous pending challenge. A one-minute resend cooldown and a
five-per-15-minute account limit apply. OTP delivery must be configured for
local sign-in on a new device as well as production.

`GET /security/account` returns login history, preferences, and trusted devices;
`DELETE /security/devices/:deviceId` revokes a trusted device for future trust
checks. It does not invalidate JWTs already issued. This authentication system
has one-hour stateless access tokens and no persisted session or refresh-token
model, so active-session listing and immediate server-side logout/revocation are
not available. A persisted session design is needed before those controls can
be added safely without token revocation being lost on restart. Signing out
clears this browser's saved token only. Trusted-device recognition uses the
browser user agent and current IP as changeable signals, not proof of identity.
Email OTP supports mobile one-time-code autofill; SMS delivery needs a verified
phone identity and configured SMS provider. `PATCH /security/theme`,
`/security/language`, and `/security/profile` save preferences. `AUTO` follows
the browser's operating-system theme. The saved language is used as the comment
translation target; the rest of the interface is not fully localized. Optional
geo-IP enrichment is configured with `GEOLOCATION_API_URL`.

## Calls

Authenticated endpoints under `/calls` create/join rooms, return LiveKit grants
when LiveKit credentials are configured, or exchange WebRTC offer/answer/ICE
messages in the P2P fallback, and support host controls. The call lobby lets the
host create either a one-to-one room (two participants maximum) or a group room.
LiveKit mode provides adaptive stream selection and dynamic track publishing
for group calls. Without valid LiveKit credentials the API uses its WebRTC mesh
fallback and enforces a four-participant maximum; configured SFU rooms can use
the requested limit up to 100. If SFU connection fails in a room already larger
than four, the client stops instead of switching the room to an oversized mesh.
P2P mesh rooms should remain small, and TURN must be configured for networks
that block direct peer connections. The
current signaling store is process memory; rooms expire after six hours and an
ended room is retained for up to one minute so participants can receive the end
signal. Authenticated signal polling renews each participant's in-memory lease.
Room responses include a stable `startedAt` timestamp; the client derives call
duration from it so refreshes and rejoins do not reset the clock. The participant
list reports microphone, connection, and Web Audio activity status. Browsers
without audio analysis support show speaking status as unavailable. ICE recovery
retries a disconnected peer at most twice before displaying a connection error.
Stale participants expire after `CALL_PARTICIPANT_TIMEOUT_MS` (default 60000 ms;
accepted range 30000–21600000 ms) when the next call request checks the room.
Refreshing a meeting URL automatically rejoins the room and renegotiates peer
connections. A removed participant cannot rejoin that room. Host authority
transfers to the next active participant when the host leaves or expires; if an
unlocked room becomes empty, its next eligible joiner becomes host. Co-hosts are
an in-memory role that only the current host can assign or revoke. Co-hosts may
send mute requests and change chat and screen-share
restrictions; they cannot lock, remove participants, end the call, or manage
co-host roles. Host and co-host messages and screen shares remain allowed while
participant restrictions are active. The next active co-host becomes host when
the host leaves or expires; without one, the earliest active participant takes
over. Room and signaling state is not shared between backend instances, so run
one backend instance or add a shared signaling store before horizontal scaling.
`GET /calls/:roomId/ice-config` requires authentication and current room
membership. It returns the room's public STUN server and, when configured, a
short-lived TURN username and credential. Set server-only `CALL_STUN_URL` to a
STUN URI (optional), `TURN_URLS` to comma-separated `turn:` or `turns:` URIs,
and `TURN_SHARED_SECRET` (at least 32 characters) to the shared secret for a
coturn-compatible server configured with `--use-auth-secret` and the matching
`static-auth-secret`. The API signs per-user credentials that expire after one
hour by default. Backend-only `TURN_CREDENTIAL_TTL_SECONDS` (or legacy
`TURN_TTL_SECONDS`) may set a lifetime from 60 to 86,400 seconds; invalid values
fall back to one hour. Static `TURN_USERNAME`/`TURN_CREDENTIAL` values remain
supported but do not expire automatically. Keep all TURN credentials on the
backend; never put the shared secret or static TURN credentials in `VITE_`
variables. The authenticated ICE-config response is marked `Cache-Control:
no-store`. Without
TURN configuration, calls use the public STUN fallback and may fail across
restricted networks. `VITE_STUN_URL` is an optional public client fallback.

`PATCH /calls/:roomId/screen-sharing` accepts `{ "sharing": true|false }` for
authenticated room members. Both this action and the legacy `SCREEN_STATE`
signal check the room restriction. `CHAT` signals are also rejected server-side
while participant chat is restricted. Restricting screen sharing stops tracked
participant shares and sends a stop signal so clients restore camera video.
In P2P mode, a modified client can bypass application-level screen-share
signaling by sending media directly; strict enforcement against a modified
client requires a media relay. A configured TURN relay improves connectivity
across restrictive networks, but no live relay is bundled with Vidora. The
in-call file panel uploads files encrypted in the browser, with a 10 MB limit;
the server stores only the encrypted payload. When a full invitation link
includes the random 256-bit room key,
the LiveKit client configures its external key provider and explicitly enables
SDK frame encryption before publishing media. Browsers do not send the URL
fragment to the server. Guests must use the complete link; keep it private.
Without the key, LiveKit media is encrypted in transit only. P2P media uses
browser WebRTC transport encryption. Meeting chat and persistent shared files
are encrypted in the browser with AES-GCM using the invitation key before they
are sent to the server. Call recording is not implemented.

## Video playback

Hosted video uses one direct media URL per lesson. Seek previews are available
when the browser reports seekable ranges for that source. The current lesson
model has no alternate encodings or adaptive-stream manifest, so the player
reports source resolution but does not offer quality switching. YouTube playback
uses the YouTube iframe API and does not expose Vidora-controlled frame previews
or quality selection.

Hosted HTML5 playback saves a resume position on play, periodically, after a seek,
on pause, and when the player is removed. Its controls show current, total, and
remaining time when duration metadata is available, and show a loading status
while media loads or buffers. Use Space to play or pause, arrows to seek 10
seconds, Shift+arrows to seek 30 seconds, up/down arrows for volume, M to mute,
`[` and `]` to change speed, F for fullscreen, P for picture-in-picture, T for
theater mode, C for available captions, and N for the next playable lesson.
Shortcuts apply only when the hosted player itself is focused; the YouTube iframe
keeps its own keyboard behavior and controls.

Set `LESSON_COMPLETION_THRESHOLD_PERCENT` on the backend to a number from 1 to
100. The default is 90. Completion requires sequentially observed playback
coverage; seeking updates the resume position but does not count as watched
coverage. The existing `completed` request field remains accepted for API
compatibility but does not authorize completion. A valid server-side lesson
duration is required; lessons with unknown duration can save resume progress
but cannot be marked complete automatically.

To avoid a schema change, uncompleted watch coverage is held in backend process
memory for up to 24 hours. It is not shared by multiple backend instances and is
lost on a backend restart; saved positions and already completed lesson records
remain in the database. Existing incomplete records retain their resume point,
but their past watched coverage cannot be reconstructed and must be watched
again to satisfy the new threshold.
