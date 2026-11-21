# VIDORA — DEMO VIDEO RECORDING CHECKLIST
## Practical Pre-Recording, Production, and Post-Recording Guidelines

**Target Duration:** 2 to 5 minutes (Ideal: ~3.5 minutes)
**Accepted Formats:** MP4, WebM, MOV
**Target Resolution:** 1080p (1920x1080) at 30 or 60 FPS
**Target Portal:** Elevance Skills Internship Portal (`https://intern.elevanceskills.com`)

---

## Phase 1: Pre-Recording Technical Setup

### 1. Backend & Network Warm-Up
- [ ] **Wake Up Render Container:** Open `https://<your-render-app>.onrender.com/api/v1/health` in a browser tab at least 2 minutes prior to recording. Ensure it returns `{"success": true, "message": "Vidora API is running"}`.
- [ ] **Verify Database Connection:** Click on Courses to ensure courses and lessons load immediately from Neon PostgreSQL.

### 2. Browser Environment Preparation
- [ ] **Resolution & Scaling:** Set display resolution to 1920x1080 and Windows display scaling to 100% (or ensure browser zoom is 100%).
- [ ] **Clean Browser:** Hide the bookmarks bar (`Ctrl + Shift + B`), close all personal tabs, and disable unnecessary browser extensions.
- [ ] **Theme Alignment:** Confirm current theme matches expectations (Light Mode if recording between 05:00 and 11:59 IST, or Dark Mode otherwise).
- [ ] **Test User Account:** Sign in to the account holding the active **Bronze Subscription** so that all subscription and download features are visible.

### 3. Screen Recording Software Setup
- [ ] **Tool Selection:**
  - *Option A (Recommended):* **OBS Studio** — Source: Display Capture or Window Capture (Chrome/Edge); Audio: Microphone.
  - *Option B (Built-in Windows):* **Xbox Game Bar (`Win + G`)** — Press `Win + Alt + R` to start/stop recording.
  - *Option C (Web-based):* **Loom** or **Clipchamp** desktop app.
- [ ] **Audio Settings:** Test your microphone for 10 seconds. Ensure your voice is crisp, background noise is minimized, and system audio volume is moderate.

---

## Phase 2: Live Recording Checklist (Requirement-by-Requirement)

Follow the companion script: `docs/INTERNSHIP_DEMO_VIDEO_SCRIPT.md`.

- [ ] **Scene 1 (Intro, 0:00 - 0:25):**
  - Smooth scroll on landing page.
  - Clear introduction stating your name, project name (Vidora), and Elevance Skills internship submission.
- [ ] **Scene 2 (Video Player, 0:25 - 0:55):**
  - Open a video lesson.
  - Show custom player shell (`controls={false}`).
  - Click $+10$s and $-10$s seek buttons.
  - Toggle playback speed to 1.25x or 1.5x.
  - Toggle subtitles on to display WebVTT captions.
- [ ] **Scene 3 (Multilingual Comments, 0:55 - 1:30):**
  - Scroll to comments section.
  - Point out author avatar, location, and timestamp.
  - Click **Translate** on a non-English comment and show the inline translation.
  - Show threaded replies and mention formatting.
- [ ] **Scene 4 (Video Downloads, 1:30 - 2:00):**
  - Click download button on a lesson.
  - Navigate to **Profile -> Downloads** tab.
  - Point out the recorded download details and remaining daily quota.
- [ ] **Scene 5 (Subscription & Razorpay, 2:00 - 2:30):**
  - Navigate to `/subscriptions`.
  - Show the 4 plan tiers (Free, Bronze, Silver, Gold).
  - Highlight the active **Bronze Plan** badge.
  - Open the Billing History / Invoices section to show the generated invoice (`VID-YYYYMMDD-XXXX`).
  - *Important:* Do **NOT** initiate another payment. Showcase the existing verified transaction.
- [ ] **Scene 6 (Security & Theme, 2:30 - 3:00):**
  - Navigate to `/security`.
  - Toggle theme (Auto, Light, Dark) to demonstrate the IST schedule and override.
  - Show active sessions table with IP, browser, and device model.
  - Mention 6-digit OTP challenge and 30-day trusted devices.
- [ ] **Scene 7 (Real-Time Calling, 3:00 - 3:20):**
  - Navigate to `/calls`.
  - Create a meeting room.
  - Toggle microphone and camera controls.
  - Click **Share Screen** and demonstrate screen sharing.
  - Open chat sidebar and point out client-side AES-GCM 256-bit encrypted messaging.
- [ ] **Scene 8 (Conclusion, 3:20 - 3:30):**
  - Conclude with a strong closing statement.
  - Highlight 851 passing automated tests.

---

## Phase 3: Post-Recording Verification & Export

- [ ] **Duration Check:** Confirm total recording length is between **2:00 and 5:00 minutes** (ideal: 3:15 to 3:45).
- [ ] **Audio & Video Quality Check:** Play back the entire video. Verify audio sync, clear speech, and legible UI text.
- [ ] **Format & Container:** Save as `.mp4` (H.264 video codec, AAC audio codec).
- [ ] **File Size Optimization:** Ensure the exported video file is under **100 MB** for smooth upload to the portal. (If oversized, compress using HandBrake or Clipchamp).
- [ ] **File Naming:** Name your video professionally, e.g.:
  `Vidora_Internship_Demo_YourName.mp4`

---
*Checklist approved for Elevance Skills Internship video production.*
