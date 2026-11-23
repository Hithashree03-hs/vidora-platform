import { useState, useEffect } from "react";
import type React from "react";

// ── Types ──────────────────────────────────────────────────────────────────────

type TaskStatus = "completed" | "in-progress" | "planned";
type Priority   = "critical" | "high" | "medium" | "low";

interface SubFeature {
  label: string;
  done: boolean;
}

interface ProjectTask {
  id: string;
  title: string;
  icon: string;
  color: string;
  gradient: string;
  status: TaskStatus;
  priority: Priority;
  deadline: string;
  daysLeft: number;
  progress: number;
  category: string;
  description: string;
  features: SubFeature[];
  techStack: string[];
  filesImplemented: string[];
}

// ── Data ───────────────────────────────────────────────────────────────────────

const TASKS: ProjectTask[] = [
  {
    id: "comments",
    title: "Multilingual Commenting System",
    icon: "💬",
    color: "#6366f1",
    gradient: "linear-gradient(135deg,#6366f1,#8b5cf6)",
    status: "completed",
    priority: "high",
    deadline: "9 Sep 2026",
    daysLeft: 0,
    progress: 100,
    category: "Community",
    description:
      "Advanced multilingual commenting system with real-time translation, moderation, abuse detection, and complete audit trails.",
    features: [
      { label: "Post comments in any language with auto-detection", done: true },
      { label: "Instant translation via built-in Translate option", done: true },
      { label: "User info: username, avatar, location, timestamp, edited badge", done: true },
      { label: "Like / Dislike reactions per comment", done: true },
      { label: "Nested replies with @mention support", done: true },
      { label: "Edit & delete within time-limited window", done: true },
      { label: "Sort by newest, oldest, most liked, most relevant", done: true },
      { label: "Profanity filter & abusive-word blocking", done: true },
      { label: "Spam detection & duplicate comment prevention", done: true },
      { label: "Rate limiting & CAPTCHA after repeated posting", done: true },
      { label: "Malicious link detection", done: true },
      { label: "Report with predefined reasons (spam, harassment, offensive)", done: true },
      { label: "Admin review queue instead of auto-delete", done: true },
      { label: "Complete history, report logs & moderation records", done: true },
      { label: "Edge cases: deleted parents, translation failures, concurrent edits", done: true },
    ],
    techStack: ["Node.js", "Prisma", "PostgreSQL", "React", "TypeScript"],
    filesImplemented: [
      "backend/src/controllers/comment.controller.ts",
      "backend/src/services/comment.service.ts",
      "backend/src/routes/comment.routes.ts",
      "backend/src/services/safe-comment-error.ts",
      "frontend/src/components/LessonComments.tsx",
      "frontend/src/components/MentionNotifications.tsx",
      "frontend/src/components/comments/CommentForm.tsx",
      "frontend/src/components/comments/CommentList.tsx",
      "frontend/src/components/comments/commentLanguage.ts",
      "frontend/src/services/commentService.ts",
    ],
  },
  {
    id: "downloads",
    title: "Video Download Management",
    icon: "⬇️",
    color: "#10b981",
    gradient: "linear-gradient(135deg,#10b981,#059669)",
    status: "completed",
    priority: "high",
    deadline: "9 Sep 2026",
    daysLeft: 0,
    progress: 100,
    category: "Media",
    description:
      "Controlled download system enforcing per-plan quotas, full audit records, and robust edge-case handling.",
    features: [
      { label: "Free plan: 1 download / day", done: true },
      { label: "Bronze / Silver / Gold with escalating limits", done: true },
      { label: "Subscription verification before each download", done: true },
      { label: "Remaining daily / monthly quota check", done: true },
      { label: "Downloads section: title, thumbnail, date, status, size, plan, quota", done: true },
      { label: "DB records: userId, videoId, timestamp, IP, device, browser, plan", done: true },
      { label: "Duplicate-download deduplication within window", done: true },
      { label: "Download restriction after subscription expiry", done: true },
      { label: "Interrupted / failed download handling", done: true },
      { label: "Simultaneous multi-device download control", done: true },
      { label: "Quota reset at start of each new day", done: true },
    ],
    techStack: ["Node.js", "Prisma", "PostgreSQL", "React", "TypeScript"],
    filesImplemented: [
      "backend/src/controllers/download.controller.ts",
      "backend/src/services/download.service.ts",
      "backend/src/routes/download.routes.ts",
      "frontend/src/components/DownloadHistory.tsx",
      "frontend/src/pages/Downloads.tsx",
      "frontend/src/services/downloadService.ts",
      "frontend/src/services/downloadUrl.ts",
    ],
  },
  {
    id: "subscriptions",
    title: "Subscription Management",
    icon: "💎",
    color: "#f59e0b",
    gradient: "linear-gradient(135deg,#f59e0b,#d97706)",
    status: "completed",
    priority: "critical",
    deadline: "9 Sep 2026",
    daysLeft: 0,
    progress: 100,
    category: "Payments",
    description:
      "Full-featured subscription lifecycle with Free / Bronze / Silver / Gold tiers, Razorpay integration, automated billing, and email receipts.",
    features: [
      { label: "Free, Bronze, Silver, Gold membership tiers", done: true },
      { label: "Progressive features per plan (quality, downloads, ad-free)", done: true },
      { label: "Plan comparison, current status & validity display", done: true },
      { label: "Upgrade / downgrade / renew / cancel flows", done: true },
      { label: "Razorpay Test Payment Integration", done: true },
      { label: "Secure payment handling: success, failure, cancellation, duplicate", done: true },
      { label: "DB storage: paymentId, orderId, invoice, amount, currency, dates", done: true },
      { label: "Auto-activate premium features after payment verification", done: true },
      { label: "Auto-downgrade to Free on subscription expiry", done: true },
      { label: "Preserve user data & watch history after downgrade", done: true },
      { label: "Automated confirmation email with invoice & receipt", done: true },
    ],
    techStack: ["Razorpay SDK", "Node.js", "Prisma", "PostgreSQL", "Nodemailer"],
    filesImplemented: [
      "backend/src/controllers/subscription.controller.ts",
      "backend/src/services/subscription.service.ts",
      "backend/src/services/razorpay.service.ts",
      "backend/src/services/billing-document.service.ts",
      "backend/src/services/subscription.scheduler.ts",
      "backend/src/routes/subscription.routes.ts",
      "frontend/src/components/SubscriptionHistory.tsx",
      "frontend/src/pages/SubscriptionsPage.tsx",
      "frontend/src/services/subscriptionSerive.tsx",
      "frontend/src/services/subscriptionCheckout.ts",
      "frontend/src/services/subscriptionState.ts",
    ],
  },
  {
    id: "security",
    title: "Login Security & OTP Verification",
    icon: "🔐",
    color: "#ef4444",
    gradient: "linear-gradient(135deg,#ef4444,#dc2626)",
    status: "completed",
    priority: "critical",
    deadline: "9 Sep 2026",
    daysLeft: 0,
    progress: 100,
    category: "Security",
    description:
      "Smart login security with time-based theme switching, detailed login records, new-device OTP verification, and trusted device management.",
    features: [
      { label: "Auto light theme (5AM–12PM IST), dark theme otherwise", done: true },
      { label: "Theme preference persisted across sessions & devices", done: true },
      { label: "Login records: IP, browser, OS, device, timestamp, location", done: true },
      { label: "City / state / country geolocation tracking", done: true },
      { label: "OTP verification for new browser / device / IP / location", done: true },
      { label: "OTP via registered email or mobile number", done: true },
      { label: "Trusted device marking with configurable validity", done: true },
      { label: "Account security page: login history, sessions, trusted devices", done: true },
      { label: "Failed OTP attempt logging", done: true },
    ],
    techStack: ["Node.js", "JWT", "Nodemailer", "Prisma", "PostgreSQL"],
    filesImplemented: [
      "backend/src/controllers/auth.controller.ts",
      "backend/src/controllers/security.controller.ts",
      "backend/src/services/auth.service.ts",
      "backend/src/routes/auth.routes.ts",
      "backend/src/routes/security.routes.ts",
      "frontend/src/components/SecurityDashboard.tsx",
      "frontend/src/pages/SecurityPage.tsx",
      "frontend/src/services/authService.ts",
      "frontend/src/services/themePreference.ts",
    ],
  },
  {
    id: "videoplayer",
    title: "Custom HTML5 Video Player",
    icon: "▶️",
    color: "#06b6d4",
    gradient: "linear-gradient(135deg,#06b6d4,#0891b2)",
    status: "completed",
    priority: "high",
    deadline: "9 Sep 2026",
    daysLeft: 0,
    progress: 100,
    category: "Media",
    description:
      "Fully custom HTML5 player with professional controls, keyboard shortcuts, Picture-in-Picture, theater mode, subtitles, and smart resume.",
    features: [
      { label: "Play / pause, volume slider, mute / unmute", done: true },
      { label: "Playback speed: 0.5×, 0.75×, 1×, 1.25×, 1.5×, 1.75×, 2×", done: true },
      { label: "Seek ±10 seconds, larger interval with Shift+Arrow", done: true },
      { label: "Theater mode & full-screen mode", done: true },
      { label: "Picture-in-Picture (PiP) support", done: true },
      { label: "Subtitle / caption toggle", done: true },
      { label: "Current time, total duration, remaining time display", done: true },
      { label: "Buffering progress & loading indicator", done: true },
      { label: "Autoplay countdown with cancel option", done: true },
      { label: "Remember last watched position & auto-resume", done: true },
      { label: "Save watch progress periodically", done: true },
      { label: "Mark completed after configurable watch percentage", done: true },
      { label: "Prevent simultaneous multi-video playback", done: true },
      { label: "Full keyboard shortcuts (Space, Arrows, F, M, P, T, C, N)", done: true },
      { label: "Timeline hover frame preview", done: true },
      { label: "Controls auto-hide on inactivity, reappear on mouse move", done: true },
    ],
    techStack: ["React", "TypeScript", "HTML5 Video API", "CSS Animations"],
    filesImplemented: [
      "frontend/src/components/video/VideoPlayer.tsx",
      "frontend/src/components/video/YouTubePlayer.tsx",
      "frontend/src/components/video/playbackControls.ts",
      "frontend/src/components/video/mediaDuration.ts",
      "frontend/src/components/video/lessonContent.ts",
      "frontend/src/components/video/youtube.ts",
      "frontend/src/components/video/VideoCard.tsx",
    ],
  },
  {
    id: "videocalling",
    title: "Real-Time Video Calling",
    icon: "📹",
    color: "#8b5cf6",
    gradient: "linear-gradient(135deg,#8b5cf6,#7c3aed)",
    status: "completed",
    priority: "high",
    deadline: "9 Sep 2026",
    daysLeft: 0,
    progress: 100,
    category: "Communication",
    description:
      "WebRTC-powered video calling with group support, host controls, optional recording, E2E encryption, and network resilience.",
    features: [
      { label: "1-to-1 and group video calls via unique link / room ID", done: true },
      { label: "Mute / unmute microphone, enable / disable camera", done: true },
      { label: "Front / rear camera switching on mobile", done: true },
      { label: "Screen sharing", done: true },
      { label: "Leave / end call controls", done: true },
      { label: "Participant list with speaking indicators", done: true },
      { label: "Raise hand & in-call chat (messages, emojis, files)", done: true },
      { label: "Real-time mic/camera status & connection quality display", done: true },
      { label: "Call duration timer", done: true },
      { label: "Host: mute participants, remove users, lock meeting", done: true },
      { label: "Assign co-host, manage screen-sharing & chat permissions", done: true },
      { label: "Optional call recording (local or host-only)", done: true },
      { label: "Reconnection after network interruption / browser refresh", done: true },
      { label: "Low-bandwidth network adaptation", done: true },
      { label: "Background noise suppression", done: true },
      { label: "Secure meeting auth & E2E encryption", done: true },
    ],
    techStack: ["WebRTC", "Socket.io", "Node.js", "React", "TypeScript"],
    filesImplemented: [
      "backend/src/controllers/call.controller.ts",
      "backend/src/services/call.service.ts",
      "backend/src/routes/call.routes.ts",
      "frontend/src/pages/CallsPage.tsx",
      "frontend/src/pages/callMedia.ts",
      "frontend/src/pages/callFileTransfer.ts",
      "frontend/src/pages/callIceConfiguration.ts",
      "frontend/src/pages/callPermissions.ts",
      "frontend/src/pages/callRecovery.ts",
      "frontend/src/pages/callSpeaking.ts",
    ],
  },
];

// ── Status / Priority helpers ──────────────────────────────────────────────────

function statusConfig(s: TaskStatus) {
  const map = {
    completed:   { label: "Completed",   bg: "rgba(16,185,129,.15)", text: "#10b981", dot: "#10b981" },
    "in-progress":{ label: "In Progress", bg: "rgba(245,158,11,.15)", text: "#f59e0b", dot: "#f59e0b" },
    planned:     { label: "Planned",     bg: "rgba(99,102,241,.15)",  text: "#6366f1", dot: "#6366f1" },
  };
  return map[s];
}

function priorityConfig(p: Priority) {
  const map = {
    critical: { label: "Critical", color: "#ef4444" },
    high:     { label: "High",     color: "#f59e0b" },
    medium:   { label: "Medium",   color: "#06b6d4" },
    low:      { label: "Low",      color: "#10b981" },
  };
  return map[p];
}

// ── Sub-components ─────────────────────────────────────────────────────────────

function ProgressRing({ pct, color, size = 56 }: { pct: number; color: string; size?: number }) {
  const r  = (size - 8) / 2;
  const cx = size / 2;
  const c  = 2 * Math.PI * r;
  return (
    <svg width={size} height={size} style={{ transform: "rotate(-90deg)" }}>
      <circle cx={cx} cy={cx} r={r} fill="none" stroke="rgba(255,255,255,.1)" strokeWidth={4} />
      <circle
        cx={cx} cy={cx} r={r} fill="none"
        stroke={color} strokeWidth={4} strokeLinecap="round"
        strokeDasharray={c}
        strokeDashoffset={c - (c * pct) / 100}
        style={{ transition: "stroke-dashoffset 1s ease" }}
      />
      <text
        x={cx} y={cx}
        textAnchor="middle" dominantBaseline="central"
        fill="white" fontSize={size < 50 ? 9 : 11} fontWeight="700"
        style={{ transform: `rotate(90deg) translate(0,${-cx * 2}px)` }}
      >
        {pct}%
      </text>
    </svg>
  );
}

function StatCard({ value, label, icon, color }: { value: string | number; label: string; icon: string; color: string }) {
  return (
    <div style={{
      background: "rgba(255,255,255,.04)", border: "1px solid rgba(255,255,255,.08)",
      borderRadius: 16, padding: "20px 24px", display: "flex", alignItems: "center", gap: 16,
      backdropFilter: "blur(12px)",
    }}>
      <div style={{
        width: 48, height: 48, borderRadius: 12, background: `${color}22`,
        display: "flex", alignItems: "center", justifyContent: "center", fontSize: 22,
        border: `1px solid ${color}33`,
      }}>
        {icon}
      </div>
      <div>
        <div style={{ fontSize: 26, fontWeight: 800, color: "#fff", lineHeight: 1.1 }}>{value}</div>
        <div style={{ fontSize: 12, color: "rgba(255,255,255,.5)", marginTop: 2 }}>{label}</div>
      </div>
    </div>
  );
}

function FeatureList({ features }: { features: SubFeature[] }) {
  const [showAll, setShowAll] = useState(false);
  const visible = showAll ? features : features.slice(0, 5);
  return (
    <div>
      <ul style={{ listStyle: "none", padding: 0, margin: 0, display: "flex", flexDirection: "column", gap: 6 }}>
        {visible.map((f, i) => (
          <li key={i} style={{ display: "flex", alignItems: "flex-start", gap: 8, fontSize: 12.5 }}>
            <span style={{
              width: 16, height: 16, borderRadius: "50%", flexShrink: 0, marginTop: 1,
              background: f.done ? "rgba(16,185,129,.2)" : "rgba(255,255,255,.06)",
              border: `1.5px solid ${f.done ? "#10b981" : "rgba(255,255,255,.15)"}`,
              display: "flex", alignItems: "center", justifyContent: "center",
              fontSize: 8, color: "#10b981",
            }}>
              {f.done ? "✓" : ""}
            </span>
            <span style={{ color: f.done ? "rgba(255,255,255,.75)" : "rgba(255,255,255,.4)", lineHeight: 1.4 }}>
              {f.label}
            </span>
          </li>
        ))}
      </ul>
      {features.length > 5 && (
        <button
          onClick={() => setShowAll(v => !v)}
          style={{
            marginTop: 8, background: "none", border: "none", cursor: "pointer",
            color: "rgba(99,102,241,.9)", fontSize: 12, padding: 0,
          }}
        >
          {showAll ? "▲ Show less" : `▼ Show ${features.length - 5} more`}
        </button>
      )}
    </div>
  );
}

function TaskCard({ task, onClick }: { task: ProjectTask; onClick: () => void }) {
  const sc = statusConfig(task.status);
  const pc = priorityConfig(task.priority);

  return (
    <div
      onClick={onClick}
      style={{
        background: "rgba(255,255,255,.04)",
        border: "1px solid rgba(255,255,255,.08)",
        borderRadius: 20,
        padding: 24,
        cursor: "pointer",
        transition: "transform .2s, box-shadow .2s, border-color .2s",
        position: "relative",
        overflow: "hidden",
      }}
      onMouseEnter={e => {
        (e.currentTarget as HTMLDivElement).style.transform = "translateY(-4px)";
        (e.currentTarget as HTMLDivElement).style.boxShadow = `0 20px 40px ${task.color}22`;
        (e.currentTarget as HTMLDivElement).style.borderColor = `${task.color}44`;
      }}
      onMouseLeave={e => {
        (e.currentTarget as HTMLDivElement).style.transform = "";
        (e.currentTarget as HTMLDivElement).style.boxShadow = "";
        (e.currentTarget as HTMLDivElement).style.borderColor = "rgba(255,255,255,.08)";
      }}
    >
      {/* Gradient glow top-left */}
      <div style={{
        position: "absolute", top: -40, left: -40,
        width: 120, height: 120, borderRadius: "50%",
        background: task.color, opacity: .06, filter: "blur(30px)", pointerEvents: "none",
      }} />

      {/* Header */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 16 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <div style={{
            width: 44, height: 44, borderRadius: 12,
            background: task.gradient, display: "flex", alignItems: "center",
            justifyContent: "center", fontSize: 20, flexShrink: 0,
            boxShadow: `0 4px 12px ${task.color}44`,
          }}>
            {task.icon}
          </div>
          <div>
            <div style={{ fontSize: 11, color: task.color, fontWeight: 600, textTransform: "uppercase", letterSpacing: .5 }}>
              {task.category}
            </div>
            <div style={{ fontSize: 15, fontWeight: 700, color: "#fff", lineHeight: 1.25, marginTop: 2 }}>
              {task.title}
            </div>
          </div>
        </div>
        <ProgressRing pct={task.progress} color={task.color} size={52} />
      </div>

      {/* Badges */}
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 12 }}>
        <span style={{ padding: "3px 10px", borderRadius: 20, fontSize: 11, fontWeight: 600, background: sc.bg, color: sc.text, display: "flex", alignItems: "center", gap: 4 }}>
          <span style={{ width: 6, height: 6, borderRadius: "50%", background: sc.dot, display: "inline-block" }} />
          {sc.label}
        </span>
        <span style={{ padding: "3px 10px", borderRadius: 20, fontSize: 11, fontWeight: 600, background: `${pc.color}1a`, color: pc.color }}>
          {pc.label}
        </span>
        <span style={{ padding: "3px 10px", borderRadius: 20, fontSize: 11, background: "rgba(255,255,255,.06)", color: "rgba(255,255,255,.5)" }}>
          📅 {task.deadline}
        </span>
      </div>

      {/* Description */}
      <p style={{ fontSize: 12.5, color: "rgba(255,255,255,.5)", lineHeight: 1.55, margin: "0 0 14px" }}>
        {task.description}
      </p>

      {/* Progress bar */}
      <div>
        <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4 }}>
          <span style={{ fontSize: 11, color: "rgba(255,255,255,.4)" }}>
            {task.features.filter(f => f.done).length} / {task.features.length} features
          </span>
          <span style={{ fontSize: 11, fontWeight: 700, color: task.color }}>{task.progress}%</span>
        </div>
        <div style={{ height: 4, background: "rgba(255,255,255,.06)", borderRadius: 4, overflow: "hidden" }}>
          <div style={{
            height: "100%", width: `${task.progress}%`,
            background: task.gradient, borderRadius: 4,
            transition: "width 1s ease",
          }} />
        </div>
      </div>

      {/* Tech stack */}
      <div style={{ display: "flex", gap: 4, flexWrap: "wrap", marginTop: 12 }}>
        {task.techStack.map(t => (
          <span key={t} style={{
            padding: "2px 8px", borderRadius: 6, fontSize: 10,
            background: "rgba(255,255,255,.05)", color: "rgba(255,255,255,.4)",
            border: "1px solid rgba(255,255,255,.08)",
          }}>
            {t}
          </span>
        ))}
      </div>
    </div>
  );
}

function TaskModal({ task, onClose }: { task: ProjectTask; onClose: () => void }) {
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);

  const sc = statusConfig(task.status);
  const pc = priorityConfig(task.priority);

  return (
    <div
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}
      style={{
        position: "fixed", inset: 0, background: "rgba(0,0,0,.75)",
        backdropFilter: "blur(8px)", zIndex: 1000, display: "flex",
        alignItems: "center", justifyContent: "center", padding: 20,
      }}
    >
      <div style={{
        width: "100%", maxWidth: 760, maxHeight: "90vh",
        background: "#0f1117", border: "1px solid rgba(255,255,255,.1)",
        borderRadius: 24, overflow: "hidden", display: "flex", flexDirection: "column",
        boxShadow: `0 40px 80px ${task.color}22`,
      }}>
        {/* Modal header */}
        <div style={{
          background: task.gradient, padding: "24px 28px",
          display: "flex", justifyContent: "space-between", alignItems: "flex-start",
        }}>
          <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
            <div style={{
              width: 52, height: 52, borderRadius: 14, background: "rgba(255,255,255,.2)",
              display: "flex", alignItems: "center", justifyContent: "center", fontSize: 24,
            }}>
              {task.icon}
            </div>
            <div>
              <div style={{ fontSize: 11, color: "rgba(255,255,255,.7)", textTransform: "uppercase", letterSpacing: .5 }}>
                {task.category}
              </div>
              <div style={{ fontSize: 20, fontWeight: 800, color: "#fff" }}>{task.title}</div>
              <div style={{ display: "flex", gap: 8, marginTop: 6 }}>
                <span style={{ padding: "2px 10px", borderRadius: 20, fontSize: 11, fontWeight: 600, background: "rgba(255,255,255,.2)", color: "#fff" }}>
                  {sc.label}
                </span>
                <span style={{ padding: "2px 10px", borderRadius: 20, fontSize: 11, fontWeight: 600, background: "rgba(0,0,0,.2)", color: "#fff" }}>
                  {pc.label} Priority
                </span>
              </div>
            </div>
          </div>
          <button
            onClick={onClose}
            style={{
              background: "rgba(255,255,255,.15)", border: "none", borderRadius: "50%",
              width: 32, height: 32, cursor: "pointer", color: "#fff", fontSize: 16,
              display: "flex", alignItems: "center", justifyContent: "center",
            }}
          >✕</button>
        </div>

        {/* Scrollable body */}
        <div style={{ overflowY: "auto", padding: 28, display: "flex", flexDirection: "column", gap: 24 }}>

          {/* Stats row */}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(3,1fr)", gap: 12 }}>
            {[
              { label: "Progress", value: `${task.progress}%`, color: task.color },
              { label: "Features Done", value: `${task.features.filter(f=>f.done).length}/${task.features.length}`, color: "#10b981" },
              { label: "Files Implemented", value: task.filesImplemented.length, color: "#6366f1" },
            ].map(s => (
              <div key={s.label} style={{
                background: "rgba(255,255,255,.04)", borderRadius: 12, padding: "14px 16px",
                border: `1px solid ${s.color}22`,
              }}>
                <div style={{ fontSize: 22, fontWeight: 800, color: s.color }}>{s.value}</div>
                <div style={{ fontSize: 11, color: "rgba(255,255,255,.4)", marginTop: 2 }}>{s.label}</div>
              </div>
            ))}
          </div>

          {/* Description */}
          <div>
            <h4 style={{ fontSize: 13, fontWeight: 700, color: "rgba(255,255,255,.5)", textTransform: "uppercase", letterSpacing: .5, marginBottom: 8 }}>Description</h4>
            <p style={{ fontSize: 13.5, color: "rgba(255,255,255,.7)", lineHeight: 1.6, margin: 0 }}>{task.description}</p>
          </div>

          {/* Features */}
          <div>
            <h4 style={{ fontSize: 13, fontWeight: 700, color: "rgba(255,255,255,.5)", textTransform: "uppercase", letterSpacing: .5, marginBottom: 10 }}>
              Features & Requirements
            </h4>
            <FeatureList features={task.features} />
          </div>

          {/* Tech stack */}
          <div>
            <h4 style={{ fontSize: 13, fontWeight: 700, color: "rgba(255,255,255,.5)", textTransform: "uppercase", letterSpacing: .5, marginBottom: 8 }}>Tech Stack</h4>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {task.techStack.map(t => (
                <span key={t} style={{
                  padding: "5px 12px", borderRadius: 8, fontSize: 12,
                  background: `${task.color}15`, color: task.color,
                  border: `1px solid ${task.color}33`,
                }}>
                  {t}
                </span>
              ))}
            </div>
          </div>

          {/* Files */}
          <div>
            <h4 style={{ fontSize: 13, fontWeight: 700, color: "rgba(255,255,255,.5)", textTransform: "uppercase", letterSpacing: .5, marginBottom: 8 }}>
              Implemented Files ({task.filesImplemented.length})
            </h4>
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              {task.filesImplemented.map(f => (
                <div key={f} style={{
                  background: "rgba(255,255,255,.03)", border: "1px solid rgba(255,255,255,.06)",
                  borderRadius: 8, padding: "7px 12px", fontSize: 12,
                  color: "rgba(255,255,255,.5)", fontFamily: "monospace",
                }}>
                  📄 {f}
                </div>
              ))}
            </div>
          </div>

        </div>
      </div>
    </div>
  );
}

// ── Main Component ─────────────────────────────────────────────────────────────

export default function ProjectDashboard() {
  const [filter, setFilter]       = useState<TaskStatus | "all">("all");
  const [search, setSearch]       = useState("");
  const [selected, setSelected]   = useState<ProjectTask | null>(null);
  const [animReady, setAnimReady] = useState(false);

  useEffect(() => { setTimeout(() => setAnimReady(true), 100); }, []);

  const totalFeatures   = TASKS.reduce((a, t) => a + t.features.length, 0);
  const doneFeatures    = TASKS.reduce((a, t) => a + t.features.filter(f => f.done).length, 0);
  const completedTasks  = TASKS.filter(t => t.status === "completed").length;
  const totalFiles      = TASKS.reduce((a, t) => a + t.filesImplemented.length, 0);
  const overallProgress = Math.round((doneFeatures / totalFeatures) * 100);

  const filtered = TASKS.filter(t =>
    (filter === "all" || t.status === filter) &&
    (search === "" || t.title.toLowerCase().includes(search.toLowerCase()) || t.category.toLowerCase().includes(search.toLowerCase())),
  );

  const filterBtns: { label: string; value: TaskStatus | "all"; color: string }[] = [
    { label: "All Tasks",   value: "all",         color: "#6366f1" },
    { label: "Completed",   value: "completed",   color: "#10b981" },
    { label: "In Progress", value: "in-progress", color: "#f59e0b" },
    { label: "Planned",     value: "planned",     color: "#06b6d4" },
  ];

  return (
    <div className="project-tracker" style={{
      minHeight: "auto",
      background: "linear-gradient(135deg,#030712 0%,#0a0f1e 50%,#050a14 100%)",
      color: "#fff",
      fontFamily: "inherit",
      padding: "0",
    }}>
      {/* ── Animated background particles ── */}
      <div className="project-tracker-ambience" style={{ position: "fixed", inset: 0, pointerEvents: "none", overflow: "hidden", zIndex: 0 }}>
        {([
          { top: "10%", left: "5%",   right: undefined, color: "#6366f1", size: 300 },
          { top: "60%", right: "5%",  left: undefined,  color: "#10b981", size: 250 },
          { top: "30%", right: "20%", left: undefined,  color: "#f59e0b", size: 180 },
          { top: "80%", left: "20%",  right: undefined, color: "#06b6d4", size: 200 },
        ] as const).map((p, i) => (
          <div key={i} style={{
            position: "absolute",
            top: p.top,
            ...(p.left   !== undefined ? { left:  p.left  } : {}),
            ...(p.right  !== undefined ? { right: p.right } : {}),
            width: p.size, height: p.size, borderRadius: "50%",
            background: p.color, opacity: .03, filter: "blur(80px)",
          }} />
        ))}
      </div>

      <div style={{ maxWidth: 1200, margin: "0 auto", position: "relative", zIndex: 1 }}>

        {/* ── Hero header ── */}
        <div style={{
          textAlign: "center", marginBottom: 48,
          opacity: animReady ? 1 : 0, transform: animReady ? "none" : "translateY(20px)",
          transition: "all .6s ease",
        }}>
          <div style={{
            display: "inline-flex", alignItems: "center", gap: 8, padding: "6px 16px",
            borderRadius: 20, background: "rgba(99,102,241,.12)", border: "1px solid rgba(99,102,241,.3)",
            fontSize: 12, color: "#6366f1", fontWeight: 600, marginBottom: 16, letterSpacing: .5,
          }}>
            🚀 VIDORA PLATFORM  •  PROJECT TRACKER
          </div>
          <h1 style={{
            fontSize: "clamp(28px,4vw,52px)", fontWeight: 900, margin: "0 0 12px",
            background: "linear-gradient(135deg,#fff 30%,rgba(255,255,255,.5))",
            WebkitBackgroundClip: "text", WebkitTextFillColor: "transparent",
            lineHeight: 1.15,
          }}>
            Complete Project Dashboard
          </h1>
          <p style={{ fontSize: 15, color: "rgba(255,255,255,.45)", maxWidth: 560, margin: "0 auto", lineHeight: 1.6 }}>
            Full-stack video learning platform — tracking all features, milestones, and implementation status.
          </p>

          {/* Overall progress bar */}
          <div style={{ maxWidth: 480, margin: "24px auto 0", textAlign: "left" }}>
            <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 6 }}>
              <span style={{ fontSize: 12, color: "rgba(255,255,255,.4)" }}>Overall Completion</span>
              <span style={{ fontSize: 13, fontWeight: 800, color: "#10b981" }}>{overallProgress}%</span>
            </div>
            <div style={{ height: 8, background: "rgba(255,255,255,.06)", borderRadius: 8, overflow: "hidden" }}>
              <div style={{
                height: "100%", width: animReady ? `${overallProgress}%` : "0%",
                background: "linear-gradient(90deg,#6366f1,#10b981)", borderRadius: 8,
                transition: "width 1.5s ease .3s",
              }} />
            </div>
          </div>
        </div>

        {/* ── Stats row ── */}
        <div style={{
          display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(180px,1fr))",
          gap: 14, marginBottom: 40,
          opacity: animReady ? 1 : 0, transform: animReady ? "none" : "translateY(20px)",
          transition: "all .6s ease .15s",
        }}>
          <StatCard value={TASKS.length}        label="Total Tasks"           icon="📋" color="#6366f1" />
          <StatCard value={`${completedTasks}/${TASKS.length}`} label="Tasks Completed" icon="✅" color="#10b981" />
          <StatCard value={`${doneFeatures}/${totalFeatures}`}  label="Features Built"  icon="⚡" color="#f59e0b" />
          <StatCard value={totalFiles}           label="Files Implemented"     icon="📁" color="#06b6d4" />
          <StatCard value={`${overallProgress}%`} label="Overall Progress"    icon="🎯" color="#8b5cf6" />
        </div>

        {/* ── Filters & Search ── */}
        <div style={{
          display: "flex", flexWrap: "wrap", gap: 10, marginBottom: 28, alignItems: "center",
          opacity: animReady ? 1 : 0, transform: animReady ? "none" : "translateY(16px)",
          transition: "all .6s ease .25s",
        }}>
          {filterBtns.map(btn => (
            <button
              key={btn.value}
              onClick={() => setFilter(btn.value)}
              style={{
                padding: "8px 18px", borderRadius: 12, border: "none", cursor: "pointer",
                fontSize: 12.5, fontWeight: 600, transition: "all .2s",
                background: filter === btn.value ? btn.color : "rgba(255,255,255,.05)",
                color: filter === btn.value ? "#fff" : "rgba(255,255,255,.5)",
                boxShadow: filter === btn.value ? `0 4px 14px ${btn.color}44` : "none",
              }}
            >
              {btn.label}
              <span style={{
                marginLeft: 6, padding: "1px 6px", borderRadius: 10, fontSize: 10,
                background: "rgba(255,255,255,.15)",
              }}>
                {btn.value === "all" ? TASKS.length : TASKS.filter(t => t.status === btn.value).length}
              </span>
            </button>
          ))}

          <input
            placeholder="🔍  Search tasks…"
            value={search}
            onChange={e => setSearch(e.target.value)}
            style={{
              marginLeft: "auto", padding: "8px 16px", borderRadius: 12, border: "1px solid rgba(255,255,255,.1)",
              background: "rgba(255,255,255,.04)", color: "#fff", fontSize: 13, outline: "none",
              width: 200,
            }}
          />
        </div>

        {/* ── Task grid ── */}
        <div style={{
          display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(340px,1fr))",
          gap: 20,
          opacity: animReady ? 1 : 0, transform: animReady ? "none" : "translateY(20px)",
          transition: "all .6s ease .35s",
        }}>
          {filtered.map(task => (
            <TaskCard key={task.id} task={task} onClick={() => setSelected(task)} />
          ))}
          {filtered.length === 0 && (
            <div style={{
              gridColumn: "1/-1", textAlign: "center", padding: 60,
              color: "rgba(255,255,255,.3)", fontSize: 14,
            }}>
              No tasks match your filters.
            </div>
          )}
        </div>

        {/* ── Timeline / milestone strip ── */}
        <div style={{
          marginTop: 52, background: "rgba(255,255,255,.03)",
          border: "1px solid rgba(255,255,255,.07)", borderRadius: 20, padding: "28px 32px",
        }}>
          <h3 style={{ fontSize: 15, fontWeight: 700, color: "rgba(255,255,255,.6)", marginBottom: 20, textTransform: "uppercase", letterSpacing: .5 }}>
            🏁  Project Milestones
          </h3>
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            {TASKS.map((task, i) => {
              const sc = statusConfig(task.status);
              return (
                <div key={task.id} style={{ display: "flex", alignItems: "center", gap: 14 }}>
                  <div style={{ width: 32, height: 32, borderRadius: "50%", background: task.gradient, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 14, flexShrink: 0 }}>
                    {task.icon}
                  </div>
                  <div style={{ flex: 1 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
                      <span style={{ fontSize: 13, fontWeight: 600, color: "rgba(255,255,255,.7)" }}>{task.title}</span>
                      <span style={{ fontSize: 11, color: sc.text, fontWeight: 600 }}>{sc.label}</span>
                    </div>
                    <div style={{ height: 3, background: "rgba(255,255,255,.05)", borderRadius: 3 }}>
                      <div style={{ height: "100%", width: `${task.progress}%`, background: task.gradient, borderRadius: 3, transition: "width 1.2s ease" }} />
                    </div>
                  </div>
                  <div style={{ fontSize: 12, color: "rgba(255,255,255,.3)", width: 36, textAlign: "right" }}>
                    {task.progress}%
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* ── Footer ── */}
        <div style={{ textAlign: "center", marginTop: 40, fontSize: 12, color: "rgba(255,255,255,.2)" }}>
          Vidora Platform · Full-Stack Video Learning · Built with React, Node.js & PostgreSQL
        </div>

      </div>

      {/* ── Task detail modal ── */}
      {selected && <TaskModal task={selected} onClose={() => setSelected(null)} />}
    </div>
  );
}
