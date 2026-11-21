# VIDORA — INTERNSHIP DEMO VIDEO PRESENTATION SCRIPT
## Official 3.5-Minute Demonstration Script for Elevance Skills Submission

**Target Video Duration:** 3 minutes 30 seconds (within the 2–5 minute portal requirement)
**Output Formats Accepted:** MP4, WebM, MOV
**Screen Resolution:** 1920x1080 (1080p), 30 or 60 FPS
**Target Audience:** Technical Evaluation Committee / Elevance Skills Review Board

---

## Preparation & Pre-Recording Setup

1. **Pre-Wake the Server:** Open `https://<your-render-url>.onrender.com/api/v1/health` in a browser tab 2 minutes before recording to ensure the Render container is awake.
2. **Logged-in Account:** Use the student test account with the existing active **Bronze Plan** subscription.
3. **Clean Browser Window:** Open Google Chrome or Microsoft Edge in full-screen (1080p), hide the bookmarks bar, and set zoom to 100%.
4. **Second Tab / Incognito Window (For Calling Demo):** Have a second browser window ready to join a call as a second peer.

---

## Scene-by-Scene Script & Storyboard

---

### SCENE 1: Introduction & Architecture Overview
- **Timestamp:** `0:00 – 0:25` (25 seconds)
- **Visual on Screen:** Vidora Landing Page / Homepage. Cursor scrolls smoothly past courses and platform highlights.
- **Voiceover Transcript:**
  > "Hello everyone. My name is [Your Name], and this is my internship project submission for the Elevance Skills portal: **Vidora**, a video learning and real-time collaborative platform.
  >
  > Vidora is built with a modern decoupled stack: React 19, TypeScript, and Tailwind CSS on the frontend, powered by an Express 5 and Node.js backend with PostgreSQL 16 and Prisma ORM. The entire platform implements all six core internship requirements, backed by 851 passing automated tests."

---

### SCENE 2: Requirement 5 — Custom HTML5 Video Player & Subtitles
- **Timestamp:** `0:25 – 0:55` (30 seconds)
- **Visual on Screen:** Click into a course (e.g., *Python Programming Masterclass*) and open lesson *Python Basics*. Show the custom player controls. Click $\pm$10s seek buttons, tap Left/Right arrow keys, toggle playback rate (1.25x, 1.5x), and toggle captions to display the WebVTT subtitle track.
- **Voiceover Transcript:**
  > "Starting with the custom HTML5 video player: native browser controls are completely disabled in favor of our custom React player chrome.
  >
  > We have micro-stepping seek buttons that jump forward and backward by exactly 10 seconds, which also respond to keyboard shortcuts. We support variable playback speeds from 0.5x to 2x, cross-browser Picture-in-Picture, and single-playback coordination that pauses background tabs.
  >
  > The player also features synchronized WebVTT subtitles, with 25 cues mathematically verified in our test suite to cover all 180 words of narration."

---

### SCENE 3: Requirement 1 — Multilingual Commenting System & Moderation
- **Timestamp:** `0:55 – 1:30` (35 seconds)
- **Visual on Screen:** Scroll beneath the video player to the Comment Section. Show an existing comment in an Indian script (e.g. Kannada or Hindi) with user metadata (location, avatar, timestamp). Click the **Translate** button to see the inline English translation. Type a quick comment and show the real-time posting, replies, and reactions.
- **Voiceover Transcript:**
  > "Next is the multilingual commenting engine. Vidora breaks language barriers by allowing learners to post in different languages and translate comments inline using our integrated translation service.
  >
  > Each comment displays the author's avatar, location, post timestamp, and edited tags. Users can like, dislike, post threaded replies, and mention peers using `@username`.
  >
  > Behind the scenes, the system enforces multi-tiered safety: regex profanity filtering, leetspeak normalization, spam detection, rate limiting, and optimistic concurrency locks for simultaneous edits."

---

### SCENE 4: Requirement 2 — Controlled Video Downloads & Advisory Locks
- **Timestamp:** `1:30 – 2:00` (30 seconds)
- **Visual on Screen:** Click the **Download Lesson** button on the lesson page. Navigate to the **Profile -> Downloads** tab. Point out the downloaded lesson details: title, thumbnail, file size, timestamp, and status.
- **Voiceover Transcript:**
  > "Moving to controlled video downloads: Vidora strictly regulates media access based on subscription tiers. While free users receive 1 download per day, our Bronze tier receives 5, Silver 15, and Gold unlimited.
  >
  > Media files are streamed through signed 5-minute JWT tokens, and parallel download requests are serialized using PostgreSQL transaction-level advisory locks to eliminate race conditions.
  >
  > Here in the Downloads profile tab, users can review their download history, verify remaining daily quota, and recover from interrupted streams."

---

### SCENE 5: Requirement 3 — Subscription Management & Razorpay Verification
- **Timestamp:** `2:00 – 2:30` (30 seconds)
- **Visual on Screen:** Navigate to `/subscriptions`. Show the pricing tiers (Free, Bronze ₹199/month, Silver ₹499, Gold ₹999). Point to the **Active Subscription: Bronze Plan** badge. Click on **Billing History / Invoices** and open the printable HTML receipt showing invoice number `VID-YYYYMMDD-XXXX`.
- **Voiceover Transcript:**
  > "For monetization, Vidora integrates with Razorpay Test Mode. Here you can see our tiered catalog with integer paise calculations.
  >
  > Our user account already has an active, verified **Bronze Plan** subscription from our test transaction. The backend handles checkout signature verification using timing-safe HMAC-SHA256 comparison, atomic advisory-locked activation, and automated 00:05 IST downgrade schedulers.
  >
  > Every successful transaction generates a unique formatted invoice and downloadable payment receipt."

---

### SCENE 6: Requirement 4 — Login Security, Adaptive OTP & Time-Based Theme
- **Timestamp:** `2:30 – 3:00` (30 seconds)
- **Visual on Screen:** Open the **Security Dashboard** (`/security`). Show the active sessions list with IP, browser, device model, and the **Revoke Session** button. Demonstrate the theme toggle switching between Auto, Light, and Dark mode.
- **Voiceover Transcript:**
  > "For account security, Vidora features context-aware protection and an automated time-based theme engine.
  >
  > In automatic mode, the theme activates Light Mode during morning hours—strictly between 05:00 and 11:59 AM Indian Standard Time—and Dark Mode at night, with full user manual override.
  >
  > On the security side, logins parse device fingerprints and geo-IP metadata. Unrecognized devices trigger a 6-digit cryptographic OTP challenge, with 30-day trusted device certificates and active session management that allows users to remotely revoke unfamiliar logins."

---

### SCENE 7: Requirement 6 — Real-Time Video Calling & Collaboration
- **Timestamp:** `3:00 – 3:20` (20 seconds)
- **Visual on Screen:** Navigate to `/calls`. Create a 1-to-1 meeting room. Show local video preview, toggle mic and camera buttons, click **Share Screen** to demonstrate bidirectional display sharing, and open the in-call chat panel showing encrypted messages.
- **Voiceover Transcript:**
  > "Finally, our real-time collaborative calling engine: Vidora supports both one-to-one mentorship calls and group webinars.
  >
  > It features a built-in WebRTC peer-to-peer fallback for direct two-party calling with hardware track muting, mobile camera cycling, Web Audio speaking indicators, and bidirectional screen sharing.
  >
  > In-call text chat messages and shared files are encrypted client-side using 256-bit AES-GCM via URL fragment keys, completely isolated from the server."

---

### SCENE 8: Summary & Conclusion
- **Timestamp:** `3:20 – 3:30` (10 seconds)
- **Visual on Screen:** Switch to the terminal or report summary showing **851 Tests Passing** (443 frontend, 408 backend) and clean production builds. Return to the Vidora home screen.
- **Voiceover Transcript:**
  > "In summary, all six internship requirements are fully implemented, verified across 851 automated unit and component tests, and deployed live.
  >
  > Thank you for reviewing the Vidora platform!"

---
*Script finalized for Elevance Skills Internship video recording.*
