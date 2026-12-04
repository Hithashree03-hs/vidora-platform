export const MAX_ICE_RESTART_ATTEMPTS = 2;
export const ACTIVE_MEETING_STORAGE_KEY = "vidora_active_meeting";

export type P2PCameraRecoveryAttemptLatch = { current: boolean };

export function claimP2PCameraRecoveryAttempt(latch: P2PCameraRecoveryAttemptLatch): boolean {
  if (latch.current) return false;
  latch.current = true;
  return true;
}

export function resetP2PCameraRecoveryAttempt(latch: P2PCameraRecoveryAttemptLatch): void {
  latch.current = false;
}

export type StoredMeetingSession = {
  id: string;
  title: string;
  hostId?: string;
  timestamp: number;
};

export function saveActiveMeetingSession(meeting: { id: string; title: string; hostId?: string }): void {
  if (typeof window === "undefined" || !window.sessionStorage) return;
  try {
    const session: StoredMeetingSession = {
      id: meeting.id,
      title: meeting.title,
      hostId: meeting.hostId,
      timestamp: Date.now(),
    };
    window.sessionStorage.setItem(ACTIVE_MEETING_STORAGE_KEY, JSON.stringify(session));
  } catch {
    // SessionStorage write failures (e.g. private mode quota) handled gracefully
  }
}

export function getActiveMeetingSession(): StoredMeetingSession | null {
  if (typeof window === "undefined" || !window.sessionStorage) return null;
  try {
    const raw = window.sessionStorage.getItem(ACTIVE_MEETING_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredMeetingSession;
    if (!parsed?.id || typeof parsed.id !== "string") {
      clearActiveMeetingSession();
      return null;
    }
    // Expire sessions older than 24 hours
    if (typeof parsed.timestamp === "number" && Date.now() - parsed.timestamp > 24 * 60 * 60 * 1000) {
      clearActiveMeetingSession();
      return null;
    }
    return parsed;
  } catch {
    clearActiveMeetingSession();
    return null;
  }
}

export function clearActiveMeetingSession(): void {
  if (typeof window === "undefined" || !window.sessionStorage) return;
  try {
    window.sessionStorage.removeItem(ACTIVE_MEETING_STORAGE_KEY);
  } catch {
    // Ignore storage deletion error
  }
}

export function mapLiveKitQuality(quality: number | string): "excellent" | "good" | "poor" | "lost" {
  if (typeof quality === "string") {
    const lower = quality.toLowerCase();
    if (lower === "excellent") return "excellent";
    if (lower === "good") return "good";
    if (lower === "poor") return "poor";
    if (lower === "lost") return "lost";
  }
  // Numeric mapping matching LiveKit ConnectionQuality enum (0 = Unknown/Poor, 1 = Excellent, 2 = Good, 3 = Poor, 4 = Lost)
  if (quality === 1) return "excellent";
  if (quality === 2) return "good";
  if (quality === 3 || quality === 0) return "poor";
  if (quality === 4) return "lost";
  return "good";
}

export function dispatchUnloadBeacon(
  meetingId: string,
  token: string,
  apiBaseUrl: string | undefined = import.meta.env?.VITE_API_BASE_URL,
): boolean {
  if (!meetingId || typeof window === "undefined") return false;
  const configuredBase = apiBaseUrl?.trim().replace(/\/+$/u, "");
  const endpoint = `${configuredBase || "/api/v1"}/calls/${encodeURIComponent(meetingId)}/leave`;
  try {
    if (typeof window.fetch === "function") {
      void window.fetch(endpoint, {
        method: "POST",
        keepalive: true,
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ reason: "UNLOAD" }),
      }).catch(() => undefined);
      return true;
    }
    if (typeof window.navigator?.sendBeacon === "function") {
      const blob = new Blob([JSON.stringify({ reason: "UNLOAD" })], { type: "application/json" });
      return window.navigator.sendBeacon(endpoint, blob);
    }
  } catch {
    // Ignore unload dispatch error
  }
  return false;
}

export function shouldAutoJoinMeeting(roomCode: string, attempted: boolean): boolean {
  return Boolean(roomCode.trim()) && !attempted;
}

export function getCallElapsedSeconds(startedAt: number | string, now = Date.now()): number {
  const start = typeof startedAt === "number" ? startedAt : Date.parse(startedAt);
  if (!Number.isFinite(start) || !Number.isFinite(now) || start > now) return 0;
  return Math.floor((now - start) / 1000);
}

export function shouldAttemptIceRestart(connectionState: RTCPeerConnectionState, attempts: number): boolean {
  return (connectionState === "disconnected" || connectionState === "failed" || (connectionState === "connecting" && attempts > 0)) && attempts < MAX_ICE_RESTART_ATTEMPTS;
}

export async function createAndSendOffer(
  peer: RTCPeerConnection,
  sendOffer: (description: RTCSessionDescription) => Promise<unknown>,
  iceRestart = false,
): Promise<boolean> {
  if (peer.signalingState !== "stable" || peer.connectionState === "closed") return false;
  try {
    if (iceRestart) peer.restartIce();
    const offer = await peer.createOffer(iceRestart ? { iceRestart: true } : undefined);
    await peer.setLocalDescription(offer);
    if (!peer.localDescription) return false;
    await sendOffer(peer.localDescription);
    return true;
  } catch {
    return false;
  }
}
