# External service setup

**Current provider status — 4 December 2026 (repository-only review):** The
current Neon, Cloudinary, Razorpay, SMTP, LiveKit, TURN, translation, and
deployed API settings cannot be confirmed from repository files. Verify each
value and provider configuration in the matching deployment dashboard before
treating that service as configured or working. This review did not inspect
`.env` files or perform provider checks.

**Historical local QA note — 20 November 2026:** The earlier review recorded
that a local Razorpay Test Mode key pair and SMTP credentials were present, but
that no webhook secret, public HTTPS API endpoint, or controlled QA inbox was
confirmed. It also recorded that no payment, webhook, OTP email, receipt, or
call was performed. These were presence-only observations at that time and do
not establish current provider configuration.

Earlier QA notes also recorded SMTP connectivity/authentication and harmless
translation requests without sending email or user comment text. Treat those as
historical checks, not current service verification. Provider credentials and
public endpoints are account- and deployment-specific and cannot be generated
by the application.

## Comment translation

The backend supports 43 language codes. When no private translation endpoint
is supplied, the code uses Bhashini for Hindi/Kannada and MyMemory for other
language pairs, with public LibreTranslate-compatible mirrors as fallback.
Whether a deployed environment currently supplies a private endpoint must be
checked in its dashboard. Earlier QA notes recorded harmless `en -> es` and
`en -> hi` requests returning translations from MyMemory and Bhashini. Those
historical checks do not verify current credentials or availability for every
language pair; provider support and rate limits still apply.

To use a private LibreTranslate-compatible endpoint, set the optional backend
variables in `backend/.env`:

```dotenv
TRANSLATION_API_URL=https://<translation-host>/translate
TRANSLATION_API_KEY=
TRANSLATION_PROVIDER=private-translation
TRANSLATION_MODEL=
BHASINI_API_KEY=
TRANSLATION_MYMEMORY_EMAIL=
```

The endpoint must accept the LibreTranslate JSON request shape (`q`, `source`,
`target`, `format`) and return `translatedText`. Translation sends the comment
text to the selected external provider. Use a provider approved for the
platform's privacy requirements. If all providers fail, the API returns an
error; the UI must not present the original comment as a translation.

## Gmail SMTP and email verification

The template `backend/.env.example` lists SMTP settings; it does not confirm
that a sender account is configured. For Gmail, enable two-step verification
and use a Gmail App Password rather than the account password:

```dotenv
EMAIL_PROVIDER=smtp
SMTP_HOST=smtp.gmail.com
SMTP_PORT=465
SMTP_SECURE=true
SMTP_USER=<your-smtp-username>
SMTP_PASS=<gmail-app-password>
EMAIL_FROM=<your-verified-sender-address>
```

`SMTP_USER`, `SMTP_PASS`, and `EMAIL_FROM` belong only in the ignored
`backend/.env`. A historical final-QA note recorded a no-email SMTP
connection/authentication check; it did not deliver a real OTP or receipt.
Verify current settings in the deployment dashboard and test actual delivery to
a controlled inbox before launch. The backend never logs OTP values.

## Razorpay test payments

Set these values in the ignored `backend/.env` file using the Razorpay test
mode credentials:

```dotenv
RAZORPAY_KEY_ID=
RAZORPAY_KEY_SECRET=
RAZORPAY_WEBHOOK_SECRET=
API_PUBLIC_URL=https://<public-api-host>
```

The current backend accepts only Razorpay key IDs beginning with `rzp_test_`;
it rejects Live key IDs. Confirm the active Test Mode credentials and webhook
in the Razorpay Test Mode dashboard, then verify that the corresponding
deployment settings belong to the intended environment. Do not use Live Mode
for the current checkout flow.

Configure a webhook at
`https://<public-api-host>/api/v1/subscriptions/webhook` and subscribe to the
`payment.captured` event. Use the same webhook signing secret in
`RAZORPAY_WEBHOOK_SECRET`. The webhook host must be reachable by Razorpay; for
local development, expose the API through a secure development tunnel.

Vidora's Standard Checkout requests a UPI block and retains Cards, Netbanking,
and Wallet. The UPI block must not also be listed in Checkout's `hide` array.
If UPI remains absent in Test Mode, open Razorpay Dashboard **Test Mode** and
check **Settings → Checkout → Payment Configuration** to ensure UPI is enabled
for the active configuration. Test Mode UPI uses Razorpay's simulated UPI IDs;
do not use a real UPI account or Live Mode for verification.

## LiveKit group calls

Set the project WebSocket URL, API key, and API secret from the LiveKit
deployment:

```dotenv
LIVEKIT_URL=wss://<livekit-project-host>
LIVEKIT_API_KEY=
LIVEKIT_API_SECRET=
```

These credentials enable the SFU group-call path. Without them, calls use the
peer-to-peer fallback.

## TURN relay

Provide a publicly reachable Coturn-compatible TURN service and its
`static-auth-secret`:

```dotenv
TURN_URLS=turn:<turn-host>:3478,turns:<turn-host>:5349
TURN_SHARED_SECRET=<coturn-static-auth-secret-at-least-32-characters>
```

The API derives short-lived HMAC credentials from the shared secret. Keep that
secret in the backend environment only. Open the relay ports in the TURN
provider's firewall and confirm that the URLs match its TLS configuration.
The credential lifetime defaults to one hour and is bounded to 60 seconds
through 24 hours. Static `TURN_USERNAME`/`TURN_CREDENTIAL` credentials are
supported for compatibility but do not expire automatically; prefer the shared
secret method for production.

Cloudflare managed TURN is optional and is contacted only when both
`CLOUDFLARE_TURN_TOKEN_ID` and `CLOUDFLARE_TURN_API_TOKEN` are configured.
Metered is disabled unless `METERED_TURN_QUERY_KEY_APPROVED=true` is explicitly
set alongside `METERED_TURN_DOMAIN` and a credential-scoped
`METERED_TURN_CREDENTIAL_API_KEY`. [Metered's credential endpoint requires
`apiKey` in the query string](https://www.metered.ca/docs/turn-rest-api/get-credential/),
so provider or proxy logs may retain it. Do not put an account-wide Metered
secret in this variable. Prefer self-hosted Coturn when query-string key
exposure is not acceptable.

For P2P signaling, set `API_PUBLIC_URL` to the public HTTPS API origin in
production. If unset, Vidora uses its canonical Render API URL; insecure or
loopback production overrides are rejected. The frontend also rejects insecure
or loopback production API overrides and falls back to the canonical HTTPS API.

## Manual live-call verification

After setting the LiveKit and (for restrictive networks) TURN values in
`backend/.env`, restart the backend. Open Vidora in two separate browser
profiles or devices and sign in as two accounts. Create a one-to-one room and
join using the complete copied invitation link; confirm a third account is
rejected. Repeat with a group room and a third participant. In both modes,
check that camera and microphone toggles change the local preview and remote
participant status, select another camera and microphone, start and stop screen
sharing from Vidora and from the browser's sharing indicator, and confirm the
shared image appears in the other participant's tile. Send an in-call message,
emoji reaction, raised hand, and a small harmless file. Confirm the recipient
can read and decrypt these only when using the full invitation link. Assign a
co-host and verify allowed moderation actions; check that a regular participant
cannot lock or end the room. Briefly disconnect and restore one device's
network, then verify media reconnects and participants remain in the room.

The app reports whether the current call is using LiveKit or the P2P fallback.
If LiveKit credentials are absent or LiveKit cannot connect, the call falls
back to WebRTC mesh; this is not evidence that the hosted SFU is working. Do
not mark live calling verified until the two-device checks above pass on the
configured LiveKit service. No LiveKit or TURN call was performed during this
implementation.

## Media quality and delivery

Cloudinary sources support dynamic height transformations in the stream route.
The current generated local lessons have 720p and 480p sidecar encodes. For
future local lesson files, run `npm run lesson:renditions --workspace=backend`
with FFmpeg on `PATH` after updating the production media manifest. Local or
non-Cloudinary media without a plan-compatible rendition is blocked for plans
that require downscaling. The current stream route proxies media through the
API and does not reserve dedicated CDN bandwidth; a deployment-level CDN or
media service is needed for reserved delivery capacity.

After setting credentials, restart the backend and verify a Razorpay test
checkout, receipt recovery through `payment.captured`, a LiveKit group call,
and TURN connectivity from a network that cannot use direct peer-to-peer ICE.

## Frontend development settings

Use `frontend/.env.example` as the template. These values are public browser
configuration, not secrets:

```dotenv
VITE_API_BASE_URL=http://localhost:5000/api/v1
VITE_TURNSTILE_SITE_KEY=
VITE_STUN_URL=stun:stun.l.google.com:19302
```

Only public site keys belong in the frontend environment. Never expose TURN
shared secrets, payment secrets, SMTP credentials, or provider API keys through
a `VITE_` variable.

## CDN and media deployment recommendation

Lesson URLs stored in the repository or database may use Cloudinary's delivery
edge and dynamic quality transforms; current account configuration and asset
availability require verification in the Cloudinary dashboard. Nine generated
local lessons have 720p and 480p sidecar files, but local playback is proxied
through the API and has no reserved CDN capacity. If hosted lessons use
Cloudinary, monitor transfer volume and buffering. Before
serving substantial local-video traffic, move those files to a CDN-backed
object store (for example, object storage behind a CDN) and configure range
requests, cache headers, and authenticated access. Select capacity from measured
concurrent learners, bitrate, and monthly egress; no provider account or
reserved capacity is configured by this project.

## Razorpay saved Checkout configuration

Set `RAZORPAY_CHECKOUT_CONFIG_ID` to the saved configuration ID for the same Razorpay mode as `RAZORPAY_KEY_ID`. The backend attaches this ID to subscription Razorpay Orders as `checkout_config_id`; the frontend does not pass it as a Standard Checkout option. When this setting is empty, Vidora falls back to its runtime UPI display block. Test and Live configuration IDs differ. An earlier setup note recorded a Test Mode ID from a supplied Dashboard screenshot in the local ignored `backend/.env`; that value was not rechecked and does not confirm the current local or deployed setting. Verify the ID in the matching Razorpay dashboard and deployment environment. Never copy a Test Mode ID into Live configuration.

In the Test Mode Dashboard, a saved UPI configuration does not become the default merely by being created. Select the saved UPI configuration, choose **Save as Default** from its options, and click **Save all changes**. The backend attaches the configured ID during Razorpay Order creation, and Checkout uses that order-level configuration. Restart the backend after setting `RAZORPAY_CHECKOUT_CONFIG_ID`, then open a fresh Checkout.

The backend reads `RAZORPAY_CHECKOUT_CONFIG_ID` and sends it as `checkout_config_id` when creating Razorpay Orders, as required for a saved Dashboard configuration. Set the Test Mode ID when using Test Mode credentials and restart the backend. The frontend relies on the configuration attached to the order; when the setting is unset, its runtime UPI display config remains the fallback.
