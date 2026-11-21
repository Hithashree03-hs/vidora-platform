# VIDORA — ELEVANCE SKILLS INTERNSHIP SUBMISSION DETAILS
## Submission Guide & Form Field Data for `https://intern.elevanceskills.com`

---

### Portal Details & Submission Overview

- **Submission Portal URL:** [https://intern.elevanceskills.com](https://intern.elevanceskills.com)
- **Project Name:** Vidora — Video Learning & Collaborative Platform
- **Student / Submitter:** Hithashree
- **Submission Date:** November 2026

---

## 1. Required Form Fields Matrix

| Portal Field | Required Format / Value | Status / Action Item |
|---|---|---|
| **1. Website Hosted URL** | `https://<your-project>.vercel.app` | Enter the live public URL generated after completing the Vercel frontend deployment. |
| **2. GitHub Repository URL** | `https://github.com/Hithashree03-hs/vidora-platform` | Verified public repository on GitHub. |
| **3. Active WhatsApp Number** | Submitter's active contact number with country code (e.g. `+91 XXXXX XXXXX`) | Enter your direct WhatsApp number. |
| **4. Compulsory Demo Video** | Video file upload (`.mp4`, `.webm`, or `.mov`) between **2 and 5 minutes** | Record using `docs/INTERNSHIP_DEMO_VIDEO_SCRIPT.md` and upload directly. |

---

## 2. Copy-and-Paste Project Description (For Portal Summary Box)

If the Elevance Skills portal provides a "Project Description", "Abstract", or "Notes" field, use the pre-formatted summary below:

```text
Project Title: Vidora — Video Learning & Collaborative Platform
Repository: https://github.com/Hithashree03-hs/vidora-platform
Tech Stack: React 19, TypeScript, Vite, Tailwind CSS, Node.js 22, Express 5, PostgreSQL 16, Prisma ORM, WebRTC, Razorpay Test Mode.

Project Overview:
Vidora is a modern video learning and real-time collaboration platform engineered to deliver adaptive media streaming, multilingual community discussions, quota-regulated lesson downloads, subscription monetization, and WebRTC conferencing.

Key Implemented Requirements:
1. Multilingual Commenting System: Automatic script detection, inline neural translation (Bhasini/LibreTranslate), rich user metadata (location, avatar, timestamps), threaded replies, @username mentions, automated profanity/leetspeak filters, spam detection, and optimistic concurrency locking.
2. Controlled Video Download Management: Subscription-tiered daily limits (Free: 1, Bronze: 5, Silver: 15, Gold: Unlimited), PostgreSQL transaction-level advisory locks (pg_advisory_xact_lock) preventing concurrent quota bypasses, 24-hour duplicate reuse, and signed 5-minute JWT media streaming tokens.
3. Subscription Management & Razorpay: Razorpay Test Mode integration with ₹199 Bronze monthly plan, integer paise arithmetic, timing-safe HMAC-SHA256 signature verification, idempotent atomic activations, automated 00:05 IST downgrade schedulers, and printable HTML receipts.
4. Login Security, Adaptive OTP & Theming: Time-based automated theme switching (Light Mode strictly between 05:00 and 11:59 IST; Dark Mode otherwise) with user profile persistence, device fingerprinting, geo-IP metadata audit, 6-digit cryptographic email OTP challenge, 30-day trusted devices, and remote session revocation.
5. Custom HTML5 Video Player: Decoupled custom player shell (controls={false}), micro-stepping seek controls (+/-10 seconds), 0.5x–2.0x playback rates, cross-browser Picture-in-Picture/Fullscreen, BroadcastChannel cross-tab single-playback coordination, 90% watch threshold tracking, and 25-cue synchronized WebVTT subtitles covering 180 words.
6. Real-Time Video Calling & Collaboration: Flexible room topology (One-to-One and Group), built-in WebRTC P2P fallback for 2-4 peers, LiveKit SFU support, hardware track muting, mobile camera switching, bidirectional screen sharing, Web Audio RMS speaking indicator, and client-side AES-GCM 256-bit encrypted text chat and in-call file transfers.

Quality Assurance:
- 851 Passing Automated Tests (443 Frontend, 408 Backend Unit).
- Production builds compile with zero TypeScript or packaging errors.
```

---

## 3. Pre-Submission Final Verification Checklist

Before clicking **Submit** on the portal, verify:

- [ ] **Live Hosted URL is Active:** Open your Vercel URL in an incognito window. Confirm the homepage loads and the API health check responds.
- [ ] **GitHub Repository is Public & Clean:** Open `https://github.com/Hithashree03-hs/vidora-platform` in a logged-out browser. Confirm all documentation is readable in `docs/` and no `.env` or credential files are visible.
- [ ] **Demo Video Meets Requirements:**
  - Length is strictly between **2:00 and 5:00 minutes**.
  - File is saved as `.mp4`, `.webm`, or `.mov`.
  - File size is under **100 MB**.
  - All 6 requirements are demonstrated according to the script.
- [ ] **WhatsApp Number is Valid:** Enter an active number where Elevance Skills evaluators can reach you for verification.

---
*Prepared and verified for final submission to the Elevance Skills Internship Portal.*
