export const MAX_ICE_RESTART_ATTEMPTS = 2;
export const ICE_DISCONNECTED_GRACE_MS = 2_500;
export const ICE_RESTART_WAIT_MS = 7_000;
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

/** Combines peer and ICE connection states to detect failures regardless of event order. */
export function getEffectivePeerState(
  peer: Pick<RTCPeerConnection, "connectionState" | "iceConnectionState">,
): RTCPeerConnectionState {
  const connectionState = peer.connectionState;
  const iceConnectionState = peer.iceConnectionState;

  if (connectionState === "closed" || iceConnectionState === "closed") return "closed";
  if (connectionState === "failed" || iceConnectionState === "failed") return "failed";
  if (connectionState === "connected") return "connected";
  if (
    (iceConnectionState === "connected" || iceConnectionState === "completed") &&
    (!connectionState || connectionState === "new")
  ) {
    return "connected";
  }
  if (connectionState === "disconnected" || iceConnectionState === "disconnected") return "disconnected";
  return connectionState || "connecting";
}

export type IncomingOfferDecision = "accept" | "rollback" | "reset-and-accept" | "ignore";

/** Determines glare handling for incoming offers without dropping failed-peer recovery. */
export function shouldAcceptIncomingOffer(
  peer: Pick<RTCPeerConnection, "signalingState" | "connectionState">,
  isPolite: boolean,
): IncomingOfferDecision {
  if (peer.connectionState === "closed") return "reset-and-accept";
  if (peer.signalingState === "stable") return "accept";
  if (peer.connectionState === "failed") return "reset-and-accept";
  return isPolite ? "rollback" : "ignore";
}

export async function createAndSendOffer(
  peer: RTCPeerConnection,
  sendOffer: (description: RTCSessionDescription) => Promise<unknown>,
  iceRestart = false,
): Promise<boolean> {
  if (peer.signalingState !== "stable" || peer.connectionState === "closed") return false;
  try {
    if (iceRestart && typeof peer.restartIce === "function") peer.restartIce();
    const offer = await peer.createOffer(iceRestart ? { iceRestart: true } : undefined);
    await peer.setLocalDescription(offer);
    if (!peer.localDescription) return false;
    await sendOffer(peer.localDescription);
    return true;
  } catch {
    return false;
  }
}

function isPeerClosed(peer: Pick<RTCPeerConnection, "connectionState">): boolean {
  return peer.connectionState === "closed";
}

/** Flushes buffered ICE candidates after remoteDescription becomes available. */
export async function flushPendingIceCandidates(
  peer: RTCPeerConnection,
  queue: Map<string, RTCIceCandidateInit[]>,
  remoteUserId: string,
): Promise<void> {
  if (!peer.remoteDescription || isPeerClosed(peer)) return;
  while (true) {
    const queued = queue.get(remoteUserId);
    if (!queued?.length) {
      queue.delete(remoteUserId);
      break;
    }
    queue.delete(remoteUserId);
    for (const candidate of queued) {
      if (isPeerClosed(peer)) return;
      await peer.addIceCandidate(candidate).catch(() => undefined);
    }
  }
}

/** Runs async signaling tasks strictly in arrival order so SDP and ICE do not race. */
export function createSerialTaskQueue() {
  let chain = Promise.resolve();
  let generation = 0;

  return {
    enqueue(task: () => Promise<void>): Promise<void> {
      const targetGeneration = generation;
      const run = chain.then(async () => {
        if (targetGeneration !== generation) return;
        try {
          await task();
        } catch {
          // Isolate individual task failures so subsequent signals continue processing.
        }
      });
      chain = run;
      return run;
    },
    clear(): void {
      generation += 1;
      chain = Promise.resolve();
    },
  };
}

/** Avoids treating mobile bfcache / app-switch suspensions as permanent call departures. */
export function shouldDispatchUnloadLeave(event?: Pick<PageTransitionEvent, "persisted"> | Event): boolean {
  if (event && "persisted" in event && Boolean((event as PageTransitionEvent).persisted)) {
    return false;
  }
  return true;
}

export function isTrackEnded(track: MediaStreamTrack | null | undefined): boolean {
  return !track || track.readyState === "ended";
}

export function findRtpSenderByKind(
  peer: RTCPeerConnection,
  kind: "audio" | "video",
): RTCRtpSender | undefined {
  const sender = peer.getSenders?.().find((item) => item.track?.kind === kind);
  if (sender) return sender;
  if (typeof peer.getTransceivers === "function") {
    const transceiver = peer.getTransceivers().find(
      (item) => item.sender && (item.sender.track?.kind === kind || item.receiver?.track?.kind === kind),
    );
    if (transceiver?.sender) return transceiver.sender;
  }
  return undefined;
}

export async function replaceOutgoingTrackByKind(
  peers: Iterable<RTCPeerConnection>,
  kind: "audio" | "video",
  nextTrack: MediaStreamTrack | null,
): Promise<number> {
  let replaced = 0;
  for (const peer of peers) {
    if (peer.signalingState === "closed" || peer.connectionState === "closed") continue;
    const sender = findRtpSenderByKind(peer, kind);
    if (!sender) continue;
    try {
      await sender.replaceTrack(nextTrack);
      replaced += 1;
    } catch {
      // Skip unhealthy peer; ICE recovery handles failed connections separately.
    }
  }
  return replaced;
}

export function shouldReconcileMissingPeer(params: {
  localUserId: string;
  remoteUserId: string;
  missingSinceMs: number;
  nowMs: number;
}): boolean {
  const elapsed = params.nowMs - params.missingSinceMs;
  if (params.localUserId < params.remoteUserId) {
    return elapsed >= 2_500;
  }
  return elapsed >= 6_000;
}

export type PeerRecoveryControllerOptions = {
  getPeer: (remoteUserId: string) => RTCPeerConnection | undefined;
  refreshIceConfig: (peer: RTCPeerConnection, remoteUserId: string) => Promise<void>;
  sendOffer: (remoteUserId: string, description: RTCSessionDescription) => Promise<unknown>;
  onConnectionStateChange: (remoteUserId: string, state: string) => void;
  onRemoteStreamCleared: (remoteUserId: string) => void;
  onNotice: (message: string) => void;
  onFailure: (remoteUserId: string, message: string) => void;
};

/**
 * Coordinates per-peer ICE disconnect grace timers, single-flight ICE restarts,
 * and deferred restarts across connection, ICE, and signaling transitions.
 */
export function createPeerRecoveryController(options: PeerRecoveryControllerOptions) {
  const recovering = new Set<string>();
  const recoveryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const disconnectGraceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const pendingIceRestart = new Set<string>();
  const attempts = new Map<string, number>();

  const clearTimer = (map: Map<string, ReturnType<typeof setTimeout>>, remoteUserId: string) => {
    const timer = map.get(remoteUserId);
    if (timer !== undefined) {
      clearTimeout(timer);
      map.delete(remoteUserId);
    }
  };

  const clearPeer = (remoteUserId: string) => {
    clearTimer(recoveryTimers, remoteUserId);
    clearTimer(disconnectGraceTimers, remoteUserId);
    pendingIceRestart.delete(remoteUserId);
    recovering.delete(remoteUserId);
    attempts.delete(remoteUserId);
  };

  const clearAll = () => {
    for (const remoteUserId of new Set([
      ...recoveryTimers.keys(),
      ...disconnectGraceTimers.keys(),
      ...pendingIceRestart,
      ...recovering,
      ...attempts.keys(),
    ])) {
      clearPeer(remoteUserId);
    }
  };

  const attemptIceRestart = (
    remoteUserId: string,
    peer: RTCPeerConnection,
    config: { resetAttempts?: boolean } = {},
  ) => {
    if (options.getPeer(remoteUserId) !== peer || recovering.has(remoteUserId)) return;
    if (config.resetAttempts) {
      attempts.delete(remoteUserId);
    }
    const effectiveState = getEffectivePeerState(peer);
    if (effectiveState === "closed" || effectiveState === "connected") return;

    // Defer ICE restart until signaling settles instead of burning an attempt on glare.
    if (peer.signalingState !== "stable") {
      pendingIceRestart.add(remoteUserId);
      options.onConnectionStateChange(remoteUserId, "reconnecting");
      return;
    }
    pendingIceRestart.delete(remoteUserId);

    const previousAttempts = attempts.get(remoteUserId) ?? 0;
    const restartState: RTCPeerConnectionState = effectiveState === "failed"
      ? "failed"
      : effectiveState === "disconnected"
        ? "disconnected"
        : "connecting";
    if (!shouldAttemptIceRestart(restartState, previousAttempts)) return;

    clearTimer(disconnectGraceTimers, remoteUserId);
    clearTimer(recoveryTimers, remoteUserId);

    const nextAttempt = previousAttempts + 1;
    attempts.set(remoteUserId, nextAttempt);
    recovering.add(remoteUserId);
    options.onConnectionStateChange(remoteUserId, "reconnecting");

    const timer = setTimeout(() => {
      recoveryTimers.delete(remoteUserId);
      recovering.delete(remoteUserId);
      if (options.getPeer(remoteUserId) !== peer) return;
      const latestState = getEffectivePeerState(peer);
      if (latestState === "connected") {
        clearPeer(remoteUserId);
        options.onConnectionStateChange(remoteUserId, "connected");
      } else if (nextAttempt < MAX_ICE_RESTART_ATTEMPTS && shouldAttemptIceRestart(latestState, nextAttempt)) {
        attemptIceRestart(remoteUserId, peer);
      } else {
        options.onConnectionStateChange(remoteUserId, "failed");
        options.onFailure(
          remoteUserId,
          "Could not restore a participant connection after two ICE restart attempts. Check the network or rejoin the meeting.",
        );
      }
    }, ICE_RESTART_WAIT_MS);
    recoveryTimers.set(remoteUserId, timer);

    void (async () => {
      await options.refreshIceConfig(peer, remoteUserId);
      if (options.getPeer(remoteUserId) !== peer || peer.connectionState === "closed") return "aborted";
      if (peer.signalingState !== "stable") {
        clearTimer(recoveryTimers, remoteUserId);
        recovering.delete(remoteUserId);
        attempts.set(remoteUserId, previousAttempts);
        pendingIceRestart.add(remoteUserId);
        return "deferred";
      }
      const sent = await createAndSendOffer(
        peer,
        (description) => options.sendOffer(remoteUserId, description),
        true,
      );
      return sent ? "sent" : "failed";
    })().then((outcome) => {
      if (
        outcome === "failed" &&
        options.getPeer(remoteUserId) === peer &&
        getEffectivePeerState(peer) !== "connected"
      ) {
        options.onNotice("Trying to restore a participant connection. Check that both browsers remain online.");
      }
    });
  };

  const syncPeerState = (remoteUserId: string, peer: RTCPeerConnection) => {
    if (options.getPeer(remoteUserId) !== peer) return;
    const effectiveState = getEffectivePeerState(peer);

    if (effectiveState === "connected") {
      clearPeer(remoteUserId);
      options.onConnectionStateChange(remoteUserId, "connected");
      return;
    }

    if (effectiveState === "closed") {
      clearPeer(remoteUserId);
      options.onConnectionStateChange(remoteUserId, "closed");
      options.onRemoteStreamCleared(remoteUserId);
      return;
    }

    if (effectiveState === "failed") {
      options.onConnectionStateChange(remoteUserId, "reconnecting");
      attemptIceRestart(remoteUserId, peer);
      return;
    }

    if (effectiveState === "disconnected") {
      options.onConnectionStateChange(remoteUserId, "reconnecting");
      if (!recovering.has(remoteUserId) && !disconnectGraceTimers.has(remoteUserId)) {
        const graceTimer = setTimeout(() => {
          disconnectGraceTimers.delete(remoteUserId);
          if (options.getPeer(remoteUserId) !== peer) return;
          const afterGrace = getEffectivePeerState(peer);
          if (afterGrace === "disconnected" || afterGrace === "failed") {
            attemptIceRestart(remoteUserId, peer);
          }
        }, ICE_DISCONNECTED_GRACE_MS);
        disconnectGraceTimers.set(remoteUserId, graceTimer);
      }
      return;
    }

    options.onConnectionStateChange(
      remoteUserId,
      recovering.has(remoteUserId) ? "reconnecting" : effectiveState,
    );
  };

  const handleSignalingStable = (remoteUserId: string, peer: RTCPeerConnection) => {
    if (options.getPeer(remoteUserId) !== peer || peer.signalingState !== "stable") return;
    if (pendingIceRestart.delete(remoteUserId)) {
      const effective = getEffectivePeerState(peer);
      if (effective === "disconnected" || effective === "failed" || effective === "connecting") {
        attemptIceRestart(remoteUserId, peer);
      }
    }
  };

  const clearPendingRestart = (remoteUserId: string) => {
    recovering.delete(remoteUserId);
    pendingIceRestart.delete(remoteUserId);
    clearTimer(recoveryTimers, remoteUserId);
  };

  return {
    syncPeerState,
    attemptIceRestart,
    handleSignalingStable,
    clearPeer,
    clearPendingRestart,
    clearAll,
    isRecovering: (remoteUserId: string) => recovering.has(remoteUserId),
    getAttempts: (remoteUserId: string) => attempts.get(remoteUserId) ?? 0,
  };
}
