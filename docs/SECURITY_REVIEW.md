# Security review - updated 20 November 2026

## Scope

This review covers the security requirements and controls available in the
current repository: authentication and sessions, OTP handling, authorization,
HTTP configuration, payment webhooks, downloads, calls, secrets handling, and
dependency advisories. The original requirement attachment referenced by the
prior audit ends in section 12 at the word `SQL`. Requirements after that point
were not present, so this review cannot claim complete traceability to that
missing source.

## Controls verified

- Passwords are hashed with bcrypt (12 rounds). Password changes require the
  current password, enforce a 12-character minimum and character classes, and
  revoke other active database sessions.
- Access tokens expire after one hour and are checked against persisted,
  revocable sessions. Admin authorization is checked against the database.
- Login OTPs use a cryptographically random six-digit value, an HMAC-SHA256
  stored challenge, a ten-minute expiry, a five-attempt cap, resend cooldowns,
  and account-level send limits. The mail adapter does not log the code and
  requires TLS 1.2 for SMTP.
- Helmet is enabled. CORS uses an origin allowlist, proxy trust is disabled by
  default, and JSON request bodies have a fixed size limit.
- Razorpay webhooks retain the raw request body for signature validation;
  payment activation also requires server-side verification. Download URLs
  are signed and direct download sources are restricted to HTTPS allowlisted
  hosts.
- LiveKit grants are room-scoped and short-lived. P2P call tokens fail closed
  without a sufficiently long JWT secret. TURN credentials are derived from a
  server-only shared secret and expire after one hour.
- Local `.env` files are ignored by Git. The frontend stores its primary auth
  record in session storage.

## Findings and release actions

1. **Review scope is incomplete — blocker.** Supply the rest of the original
   security requirements after section 12 so every requirement can be traced
   and closed.
2. **Live provider paths are unverified - release blocker.** Razorpay Test Mode key ID and secret are present, but the webhook secret and public HTTPS host are absent. LiveKit/TURN and an independently controlled QA inbox are also missing. No provider payment, webhook, email delivery, or two-device call was performed.
   Configure these in the ignored backend environment, then verify Test Mode
   webhook delivery, OTP receipt to a controlled inbox, and a two-device call.
3. **Legacy persistent token fallback — moderate.** The API client still reads
   `token` and `authToken` from local storage when the session-storage auth
   record is absent. Remove this compatibility path after migration and clear
   any old keys so access tokens do not persist across browser sessions.
4. **Development origins in production - RESOLVED 20 Nov.** Production CORS now requires a public HTTPS `FRONTEND_URL` and allows only that origin; localhost origins are limited to non-production environments. Seven focused configuration tests passed.
5. **Rate limits and call state are process-local — deployment constraint.**
   Rate-limit buckets, call rooms, and WebSocket membership are held in memory.
   Run one API instance or move these controls to shared storage before
   horizontal scaling.
6. **Large JSON body limit — hardening.** The API accepts JSON bodies up to
   25 MB globally. Set smaller route-specific limits for endpoints that only
   accept short forms or comments to reduce memory pressure from oversized
   requests.
7. **Transport depends on deployment — release check.** The Node server uses
   HTTP. Production must terminate TLS at a trusted reverse proxy, keep direct
   API access restricted to that proxy, and configure `TRUST_PROXY` only for
   the actual proxy topology.
8. **Security-data retention is unspecified.** Login records include IP,
   device, and location metadata. Define retention, deletion, and access
   policies for those records before launch.

## Validation

- Backend: 58 test files passed, 1 skipped; 592 tests passed and 3 skipped against isolated QA schema `vidora_qa_release_20261119` on Node 22.23.5.
- Frontend: 45 test files, 425 tests passed on Node 22.23.5.
- Frontend and backend production builds passed.
- `npm audit` was not rerun during this release pass; prior audit results are historical.
- Vite still reports the deferred 599.01 kB LiveKit chunk. Authentication UI flows and live external-provider paths remain unverified.
