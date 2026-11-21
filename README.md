# Vidora — Secure Video Streaming Platform

A full-stack video streaming and learning platform.

## Technology
- Frontend: React, TypeScript, Vite
- Backend: Node.js, Express, TypeScript
- Database: PostgreSQL, Prisma ORM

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

## Real-Time Video Calling Architecture

Vidora implements one-to-one and group call flows with LiveKit SFU support and a WebRTC peer-to-peer fallback. LiveKit and TURN require the backend credentials described in [External Service Setup](docs/EXTERNAL_SERVICE_SETUP.md); hosted calling is not verified until two-device checks pass.

### 1. Media Architecture
- **Primary Media Engine (SFU)**: When configured, the backend issues short-lived room-scoped LiveKit grants. The client enables adaptive streaming, dynacast, active speaker detection, device selection, and optional frame encryption for complete invitation links.
- **Peer-to-Peer fallback**: When LiveKit is unavailable, Vidora uses a WebRTC mesh with authenticated WebSocket signaling. TURN credentials are issued only when the backend has a Coturn-compatible relay configured; without TURN, some networks cannot connect.

### 2. Network Recovery & Session Reliability
- **Connection Recovery**: Automatic reconnect handling with exponential backoff on network interface transitions (e.g. Wi-Fi drops, Wi-Fi to cellular data switching).
- **Tab & Refresh Persistence**: Active calls are stored in browser session storage (`vidora_active_meeting`). When a user accidentally refreshes their browser tab, the application resumes the call without prompting pre-join previews or creating duplicate sessions.
- **Graceful Unload**: Page departures dispatch authenticated unload beacons (`keepalive: true` fetch) to immediately update participant status.
- **Device Lifecycle**: Dynamic hardware hotplug detection via `navigator.mediaDevices.ondevicechange`, switching to default inputs if an active microphone or webcam is disconnected.
- **Moderator Enforcement**: WebSocket upgrades and active room channels automatically reject removed/banned participants and closed meetings.

## Subscription viewing allowances

Paid access is verified from the active subscription record before course and media access is granted. The default daily viewing allowances are 2 hours for Free, 4 hours for Bronze, 8 hours for Silver, and unlimited for Gold. Configure `DAILY_WATCH_MINUTES_FREE`, `DAILY_WATCH_MINUTES_BRONZE`, `DAILY_WATCH_MINUTES_SILVER`, and `DAILY_WATCH_MINUTES_GOLD` in the backend environment to change them. Allowances reset at midnight IST and are recorded per user in PostgreSQL. Cloudinary videos use dynamic resize transformations to cap quality at 480p, 720p, or 1080p according to plan. The current local generated lessons include 720p and 480p renditions; run `npm run lesson:renditions --workspace=backend` with FFmpeg on `PATH` to generate these for new local lessons. Fixed non-Cloudinary sources without a plan-compatible rendition are blocked for plans that require downscaling. Playback is proxied through the API today; it does not reserve separate CDN capacity or guarantee faster delivery.

## External service setup

See [External Service Setup](docs/EXTERNAL_SERVICE_SETUP.md) for the credentials, webhook URL/event, and TURN/LiveKit settings needed to enable Razorpay test payments and hosted group calls. Store values in the ignored `backend/.env` file; never commit service secrets.
