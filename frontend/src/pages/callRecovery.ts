export const MAX_ICE_RESTART_ATTEMPTS = 2;
export const ICE_DISCONNECTED_GRACE_MS = 2_500;
export const ICE_RESTART_WAIT_MS = 7_000;
export const ACTIVE_MEETING_STORAGE_KEY = "vidora_active_meeting";
export const MAX_INCOMING_ANSWER_RETRIES = 2;
export const INCOMING_ANSWER_RETRY_DELAYS_MS = [250, 750] as const;
export const MAX_NEGOTIATION_RESET_RETRIES = 2;
export const NEGOTIATION_RESET_RETRY_DELAYS_MS = [750, 1_500] as const;
export const NEGOTIATION_RESET_SEND_TIMEOUT_MS = 2_000;
export const MAX_P2P_MESH_PARTICIPANTS = 4;

export function canUseP2PFallback(participantCount: number): boolean {
  return Number.isInteger(participantCount) && participantCount >= 1 && participantCount <= MAX_P2P_MESH_PARTICIPANTS;
}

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
  options: { iceRestartInProgress?: boolean } = {},
): IncomingOfferDecision {
  if (peer.connectionState === "closed") return "reset-and-accept";
  if (peer.signalingState === "stable") return "accept";
  if (peer.connectionState === "failed" && !options.iceRestartInProgress) return "reset-and-accept";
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
    if (
      !peer.localDescription ||
      (peer.connectionState as RTCPeerConnectionState) === "closed" ||
      (peer.signalingState as RTCSignalingState) === "closed"
    ) return false;
    await sendOffer(peer.localDescription);
    return true;
  } catch {
    // A failed HTTP signaling fallback must not strand this peer in
    // have-local-offer. Reconciliation can retry after rollback restores stable.
    if ((peer.signalingState as RTCSignalingState) === "have-local-offer") {
      await peer.setLocalDescription({ type: "rollback" }).catch(() => undefined);
    }
    return false;
  }
}

export type PeerOfferRequest = { remoteUserId: string; iceRestart: boolean };

/** Serializes per-peer offers and coalesces renegotiation requested mid-offer. */
export function createPeerOfferCoordinator(
  runOffer: (peer: RTCPeerConnection, remoteUserId: string, iceRestart: boolean) => Promise<boolean>,
  canFlush: (peer: RTCPeerConnection) => boolean = () => true,
) {
  const inFlight = new WeakSet<RTCPeerConnection>();
  const pending = new Map<RTCPeerConnection, PeerOfferRequest>();

  const flush = (peer: RTCPeerConnection) => {
    if (peer.connectionState === "closed" || peer.signalingState === "closed" || peer.signalingState !== "stable" || inFlight.has(peer) || !canFlush(peer)) return;
    const request = pending.get(peer);
    if (!request) return;
    pending.delete(peer);
    void send(peer, request.remoteUserId, request.iceRestart);
  };

  const send = (peer: RTCPeerConnection, remoteUserId: string, iceRestart = false): Promise<boolean> => {
    if (peer.connectionState === "closed" || peer.signalingState === "closed") return Promise.resolve(false);
    if (inFlight.has(peer) || peer.signalingState !== "stable" || !canFlush(peer)) {
      const previous = pending.get(peer);
      pending.set(peer, { remoteUserId, iceRestart: iceRestart || Boolean(previous?.iceRestart) });
      return Promise.resolve(true);
    }
    inFlight.add(peer);
    return runOffer(peer, remoteUserId, iceRestart).finally(() => {
      inFlight.delete(peer);
      flush(peer);
    });
  };

  return {
    send,
    isInFlight: (peer: RTCPeerConnection) => inFlight.has(peer),
    flush,
    clearPeer: (peer: RTCPeerConnection) => pending.delete(peer),
  };
}

export const MAX_INITIAL_OFFER_RETRIES = 2;

/** An idle fresh peer has no offer or answer to resume and can start negotiation. */
export function isInitialNegotiationUnstarted(
  peer: Pick<RTCPeerConnection, "connectionState" | "signalingState" | "localDescription" | "remoteDescription">,
): boolean {
  return peer.connectionState !== "closed" &&
    peer.signalingState === "stable" &&
    peer.localDescription === null &&
    peer.remoteDescription === null;
}

export type InitialOfferRetryControllerOptions = {
  retryCounts: Map<string, number>;
  failedPeers: Set<string>;
  maxRetries?: number;
  getPeer: (remoteUserId: string) => RTCPeerConnection | undefined;
  canRetry: (remoteUserId: string, peer: RTCPeerConnection) => boolean;
  sendOffer: (remoteUserId: string, peer: RTCPeerConnection) => Promise<boolean>;
  onFailure: (remoteUserId: string) => void;
};

/** Starts bounded initial offers after the role-specific glare-avoidance delay. */
export function createInitialOfferRetryController(options: InitialOfferRetryControllerOptions) {
  const maxRetries = options.maxRetries ?? MAX_INITIAL_OFFER_RETRIES;
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const scheduledPeers = new Map<string, RTCPeerConnection>();
  const inFlight = new Map<string, RTCPeerConnection>();
  const deferred = new Map<string, { peer: RTCPeerConnection; localUserId: string }>();
  const generations = new Map<string, number>();

  const clearTimer = (remoteUserId: string) => {
    const timer = timers.get(remoteUserId);
    if (timer !== undefined) clearTimeout(timer);
    timers.delete(remoteUserId);
    scheduledPeers.delete(remoteUserId);
  };

  const clearPeer = (remoteUserId: string) => {
    clearTimer(remoteUserId);
    deferred.delete(remoteUserId);
    generations.set(remoteUserId, (generations.get(remoteUserId) ?? 0) + 1);
    options.retryCounts.delete(remoteUserId);
    options.failedPeers.delete(remoteUserId);
  };

  const fail = (remoteUserId: string) => {
    if (options.failedPeers.has(remoteUserId)) return;
    options.failedPeers.add(remoteUserId);
    options.onFailure(remoteUserId);
  };

  const schedule = (remoteUserId: string, peer: RTCPeerConnection, localUserId: string) => {
    const existing = scheduledPeers.get(remoteUserId);
    if (existing && existing !== peer) clearPeer(remoteUserId);
    const activeFlight = inFlight.get(remoteUserId);
    if (activeFlight) {
      if (activeFlight !== peer) deferred.set(remoteUserId, { peer, localUserId });
      return;
    }
    if (
      options.failedPeers.has(remoteUserId) ||
      timers.has(remoteUserId) ||
      options.getPeer(remoteUserId) !== peer ||
      !options.canRetry(remoteUserId, peer) ||
      !isInitialNegotiationUnstarted(peer)
    ) return;

    const retryCount = options.retryCounts.get(remoteUserId) ?? 0;
    if (retryCount >= maxRetries) {
      fail(remoteUserId);
      return;
    }

    const generation = generations.get(remoteUserId) ?? 0;
    const delayMs = getInitialOfferRetryDelayMs(localUserId, remoteUserId);
    scheduledPeers.set(remoteUserId, peer);
    const timer = setTimeout(() => {
      timers.delete(remoteUserId);
      scheduledPeers.delete(remoteUserId);
      if (
        (generations.get(remoteUserId) ?? 0) !== generation ||
        options.getPeer(remoteUserId) !== peer ||
        !options.canRetry(remoteUserId, peer) ||
        !isInitialNegotiationUnstarted(peer)
      ) return;

      const nextAttempt = retryCount + 1;
      options.retryCounts.set(remoteUserId, nextAttempt);
      inFlight.set(remoteUserId, peer);
      void (async () => {
        let sent = false;
        try {
          sent = await options.sendOffer(remoteUserId, peer);
        } catch {
          sent = false;
        }
        if (inFlight.get(remoteUserId) === peer) inFlight.delete(remoteUserId);
        const isCurrent = (generations.get(remoteUserId) ?? 0) === generation && options.getPeer(remoteUserId) === peer;
        if (isCurrent && !sent) {
          if (nextAttempt >= maxRetries) fail(remoteUserId);
          else schedule(remoteUserId, peer, localUserId);
        }
        const next = deferred.get(remoteUserId);
        if (next) {
          deferred.delete(remoteUserId);
          if (options.getPeer(remoteUserId) === next.peer) schedule(remoteUserId, next.peer, next.localUserId);
        }
      })();
    }, delayMs);
    timers.set(remoteUserId, timer);
  };

  return {
    schedule,
    clearPeer,
    clearAll: () => {
      for (const remoteUserId of new Set([...timers.keys(), ...scheduledPeers.keys(), ...inFlight.keys(), ...deferred.keys(), ...options.retryCounts.keys(), ...options.failedPeers])) {
        clearPeer(remoteUserId);
      }
      deferred.clear();
    },
    getAttempts: (remoteUserId: string) => options.retryCounts.get(remoteUserId) ?? 0,
    isScheduled: (remoteUserId: string) => timers.has(remoteUserId),
  };
}

export type IncomingAnswerSendResult = "sent" | "failed" | "cancelled";

export type NegotiationResetSupport = "supported" | "unsupported" | "unknown";

export type IncomingAnswerRecoveryResult = {
  answer: IncomingAnswerSendResult;
  recovery: "not-needed" | "requested" | "unsupported" | "unavailable";
  recoveryId?: string;
};

/** Retries one exact answer SDP sequentially while the originating peer is still current. */
export async function sendIncomingAnswerWithRetry(
  sendAnswer: () => Promise<unknown>,
  canSend: () => boolean,
  signal: AbortSignal,
  retryDelaysMs: readonly number[] = INCOMING_ANSWER_RETRY_DELAYS_MS,
): Promise<IncomingAnswerSendResult> {
  const maxRetries = Math.min(retryDelaysMs.length, MAX_INCOMING_ANSWER_RETRIES);
  for (let attempt = 0; ; attempt += 1) {
    if (signal.aborted || !canSend()) return "cancelled";
    try {
      await sendAnswer();
      return "sent";
    } catch {
      if (attempt >= maxRetries) return "failed";
      const shouldContinue = await new Promise<boolean>((resolve) => {
        if (signal.aborted) {
          resolve(false);
          return;
        }
        const timer = setTimeout(() => {
          signal.removeEventListener("abort", onAbort);
          resolve(true);
        }, retryDelaysMs[attempt]);
        const onAbort = () => {
          clearTimeout(timer);
          signal.removeEventListener("abort", onAbort);
          resolve(false);
        };
        signal.addEventListener("abort", onAbort, { once: true });
      });
      if (!shouldContinue) return "cancelled";
    }
  }
}

/** Runs the exact answer-delivery fallback used by CallsPage after bounded retries. */
export async function sendIncomingAnswerWithRecovery(options: {
  sendAnswer: () => Promise<unknown>;
  canSend: () => boolean;
  signal: AbortSignal;
  retryDelaysMs?: readonly number[];
  context?: PeerNegotiationContext | null;
  resetSupport?: NegotiationResetSupport;
  requestReset: (context: PeerNegotiationContext) => string | null;
  discardDeferredWork: () => void;
}): Promise<IncomingAnswerRecoveryResult> {
  const answer = await sendIncomingAnswerWithRetry(
    options.sendAnswer,
    options.canSend,
    options.signal,
    options.retryDelaysMs,
  );
  if (answer !== "failed") return { answer, recovery: "not-needed" };
  if (!options.context) {
    options.discardDeferredWork();
    return { answer, recovery: (options.resetSupport ?? "unsupported") === "unsupported" ? "unsupported" : "unavailable" };
  }

  let recoveryId: string | null = null;
  try {
    recoveryId = options.requestReset(options.context);
  } catch {
    recoveryId = null;
  }
  if (recoveryId) return { answer, recovery: "requested", recoveryId };
  options.discardDeferredWork();
  return { answer, recovery: "unavailable" };
}

export function getNegotiationRecoveryFailureMessage(support: NegotiationResetSupport): string {
  if (support === "unsupported") {
    return "The other participant's call app does not advertise coordinated reset support. Update Vidora on both devices, then have both participants leave and rejoin the meeting.";
  }
  return "Could not confirm coordinated call recovery. This may be a connection or signaling problem, so it does not necessarily mean the other app is outdated. Check both connections; if media does not return, update Vidora if needed and have both participants leave and rejoin.";
}

/** An explicit marker in normal SDP messages distinguishes protocol support from a missing reset ACK. */
export function supportsNegotiationReset(payload: unknown): boolean {
  return Boolean(payload && typeof payload === "object" && (payload as Record<string, unknown>).negotiationResetVersion === 1);
}

/** Sends an encrypted recovery notice only while the originating room/peer is current. */
export async function sendRecoveryNoticeOverChat(options: {
  text: string;
  encryptionKey: string;
  canSend: () => boolean;
  encrypt: (text: string, key: string) => Promise<string>;
  send: (encryptedText: string) => Promise<unknown>;
}): Promise<boolean> {
  if (!options.encryptionKey || !options.canSend()) return false;
  try {
    const encryptedText = await options.encrypt(options.text, options.encryptionKey);
    if (!options.canSend()) return false;
    await options.send(encryptedText);
    return true;
  } catch {
    return false;
  }
}

export type PeerNegotiationContext = { roomId: string; negotiationId: string };
export type PeerNegotiationDescription = {
  description: RTCSessionDescriptionInit;
  context: PeerNegotiationContext | null;
};

export function createPeerNegotiationId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

/** Accepts older bare SDP messages while validating session context on new messages. */
export function parsePeerNegotiationDescription(
  payload: unknown,
  expectedRoomId: string,
  expectedType: RTCSdpType,
): PeerNegotiationDescription | null {
  if (!payload || typeof payload !== "object") return null;
  const value = payload as Record<string, unknown>;
  if (value.type !== expectedType || typeof value.sdp !== "string" || value.sdp.length === 0) return null;
  const hasRoomId = Object.prototype.hasOwnProperty.call(value, "roomId");
  const hasNegotiationId = Object.prototype.hasOwnProperty.call(value, "negotiationId");
  if (!hasRoomId && !hasNegotiationId) {
    return { description: { type: expectedType, sdp: value.sdp }, context: null };
  }
  if (
    typeof value.roomId !== "string" || value.roomId !== expectedRoomId ||
    typeof value.negotiationId !== "string" || value.negotiationId.length < 8 || value.negotiationId.length > 128
  ) return null;
  return {
    description: { type: expectedType, sdp: value.sdp },
    context: { roomId: value.roomId, negotiationId: value.negotiationId },
  };
}

export type NegotiationResetMessage = {
  version: 1;
  phase: "request" | "ack";
  roomId: string;
  negotiationId: string;
  recoveryId: string;
};

export function parseNegotiationResetMessage(payload: unknown): NegotiationResetMessage | null {
  if (!payload || typeof payload !== "object") return null;
  const value = payload as Record<string, unknown>;
  if (
    value.version !== 1 || (value.phase !== "request" && value.phase !== "ack") ||
    typeof value.roomId !== "string" || value.roomId.length === 0 || value.roomId.length > 100 ||
    typeof value.negotiationId !== "string" || value.negotiationId.length < 8 || value.negotiationId.length > 128 ||
    typeof value.recoveryId !== "string" || value.recoveryId.length < 8 || value.recoveryId.length > 128
  ) return null;
  return {
    version: 1,
    phase: value.phase,
    roomId: value.roomId,
    negotiationId: value.negotiationId,
    recoveryId: value.recoveryId,
  };
}

export type NegotiationResetControllerOptions = {
  getRoomId: () => string | null | undefined;
  getPeer: (remoteUserId: string) => RTCPeerConnection | undefined;
  getLocalOfferContext: (peer: RTCPeerConnection) => PeerNegotiationContext | undefined;
  getRemoteOfferContext: (peer: RTCPeerConnection) => PeerNegotiationContext | undefined;
  canRecover: (remoteUserId: string, peer: RTCPeerConnection) => boolean;
  sendSignal: (remoteUserId: string, payload: NegotiationResetMessage) => Promise<unknown>;
  onPeerReset: (remoteUserId: string, peer: RTCPeerConnection, payload: NegotiationResetMessage) => void;
  onPeerReady: (remoteUserId: string, roomId: string) => void;
  onFailure: (remoteUserId: string, peer: RTCPeerConnection) => void;
  retryDelaysMs?: readonly number[];
  createRecoveryId?: () => string;
  maxRememberedRequests?: number;
};

type PendingNegotiationReset = {
  remoteUserId: string;
  peer: RTCPeerConnection;
  payload: NegotiationResetMessage;
  timer: ReturnType<typeof setTimeout> | null;
  resolveWait: ((acknowledged: boolean) => void) | null;
  cancelled: boolean;
};

type ReceivedNegotiationReset = {
  remoteUserId: string;
  peer: RTCPeerConnection;
  payload: NegotiationResetMessage;
  ackAttempts: number;
  ackInFlight: boolean;
  ackTimer: ReturnType<typeof setTimeout> | null;
  readyNotified: boolean;
};

/** Coordinates a room- and offer-bound reset with a bounded, idempotent request/ack handshake. */
export function createNegotiationResetController(options: NegotiationResetControllerOptions) {
  const retryDelaysMs = options.retryDelaysMs ?? NEGOTIATION_RESET_RETRY_DELAYS_MS;
  const maxAttempts = Math.min(MAX_NEGOTIATION_RESET_RETRIES + 1, retryDelaysMs.length + 1);
  const pending = new Map<string, PendingNegotiationReset>();
  const received = new Map<string, ReceivedNegotiationReset>();

  const matchesContext = (left: PeerNegotiationContext | undefined, right: PeerNegotiationContext) =>
    left?.roomId === right.roomId && left.negotiationId === right.negotiationId;

  const isPendingCurrent = (entry: PendingNegotiationReset) =>
    !entry.cancelled && pending.get(entry.remoteUserId) === entry &&
    options.getRoomId() === entry.payload.roomId &&
    options.getPeer(entry.remoteUserId) === entry.peer &&
    options.canRecover(entry.remoteUserId, entry.peer) &&
    entry.peer.signalingState !== "closed" &&
    entry.peer.connectionState !== "closed" &&
    matchesContext(options.getRemoteOfferContext(entry.peer), entry.payload);

  const finishPending = (entry: PendingNegotiationReset, acknowledged: boolean) => {
    if (entry.timer !== null) clearTimeout(entry.timer);
    entry.timer = null;
    const resolveWait = entry.resolveWait;
    entry.resolveWait = null;
    if (pending.get(entry.remoteUserId) === entry) pending.delete(entry.remoteUserId);
    entry.cancelled = true;
    resolveWait?.(acknowledged);
  };

  const waitForAck = (entry: PendingNegotiationReset, delayMs: number): Promise<boolean> => new Promise((resolve) => {
    entry.resolveWait = resolve;
    entry.timer = setTimeout(() => {
      entry.timer = null;
      entry.resolveWait = null;
      resolve(false);
    }, Math.max(1, delayMs));
  });

  const sendOnce = (remoteUserId: string, payload: NegotiationResetMessage): Promise<boolean> => new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(false);
    }, NEGOTIATION_RESET_SEND_TIMEOUT_MS);
    void Promise.resolve().then(() => options.sendSignal(remoteUserId, payload)).then(
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(true);
      },
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(false);
      },
    );
  });

  const sendAck = (entry: ReceivedNegotiationReset) => {
    if (entry.ackInFlight || entry.ackAttempts >= maxAttempts || options.getRoomId() !== entry.payload.roomId) return;
    if (entry.ackTimer !== null) {
      clearTimeout(entry.ackTimer);
      entry.ackTimer = null;
    }
    entry.ackInFlight = true;
    entry.ackAttempts += 1;
    const ack = { ...entry.payload, phase: "ack" as const };
    void sendOnce(entry.remoteUserId, ack).then((sent) => {
      entry.ackInFlight = false;
      if (sent) {
        if (!entry.readyNotified && options.getRoomId() === entry.payload.roomId) {
          entry.readyNotified = true;
          options.onPeerReady(entry.remoteUserId, entry.payload.roomId);
        }
        return;
      }
      if (entry.ackAttempts < maxAttempts && options.getRoomId() === entry.payload.roomId) {
        const delay = retryDelaysMs[Math.min(entry.ackAttempts - 1, retryDelaysMs.length - 1)] ?? 1;
        entry.ackTimer = setTimeout(() => {
          entry.ackTimer = null;
          sendAck(entry);
        }, delay);
      } else {
        options.onFailure(entry.remoteUserId, entry.peer);
      }
    });
  };

  const sameReset = (left: NegotiationResetMessage, right: NegotiationResetMessage) =>
    left.roomId === right.roomId && left.negotiationId === right.negotiationId && left.recoveryId === right.recoveryId;

  const handleMessage = (remoteUserId: string, rawPayload: unknown): "ignored" | "duplicate" | "reset" | "acknowledged" => {
    const payload = parseNegotiationResetMessage(rawPayload);
    if (!payload || options.getRoomId() !== payload.roomId) return "ignored";

    if (payload.phase === "ack") {
      const entry = pending.get(remoteUserId);
      if (!entry || !sameReset(entry.payload, { ...payload, phase: "request" }) || !isPendingCurrent(entry)) return "ignored";
      finishPending(entry, true);
      options.onPeerReset(remoteUserId, entry.peer, payload);
      options.onPeerReady(remoteUserId, payload.roomId);
      return "acknowledged";
    }

    const key = `${payload.roomId}\u0000${remoteUserId}\u0000${payload.recoveryId}`;
    const prior = received.get(key);
    if (prior) {
      if (sameReset(prior.payload, payload)) sendAck(prior);
      return sameReset(prior.payload, payload) ? "duplicate" : "ignored";
    }

    const peer = options.getPeer(remoteUserId);
    if (
      !peer || !options.canRecover(remoteUserId, peer) ||
      peer.signalingState !== "have-local-offer" || peer.localDescription?.type !== "offer" ||
      !matchesContext(options.getLocalOfferContext(peer), payload)
    ) return "ignored";

    const entry: ReceivedNegotiationReset = {
      remoteUserId,
      peer,
      payload,
      ackAttempts: 0,
      ackInFlight: false,
      ackTimer: null,
      readyNotified: false,
    };
    received.set(key, entry);
    while (received.size > (options.maxRememberedRequests ?? 128)) {
      const oldestKey = received.keys().next().value as string | undefined;
      if (oldestKey === undefined) break;
      const oldest = received.get(oldestKey);
      if (oldest?.ackTimer !== null && oldest?.ackTimer !== undefined) clearTimeout(oldest.ackTimer);
      received.delete(oldestKey);
    }
    options.onPeerReset(remoteUserId, peer, payload);
    sendAck(entry);
    return "reset";
  };

  const requestReset = (
    remoteUserId: string,
    peer: RTCPeerConnection,
    roomId: string,
    negotiationId: string,
  ): string | null => {
    const existing = pending.get(remoteUserId);
    if (existing && existing.peer === peer && existing.payload.roomId === roomId && existing.payload.negotiationId === negotiationId) {
      return existing.payload.recoveryId;
    }
    if (existing) finishPending(existing, false);

    const context = { roomId, negotiationId };
    if (
      roomId.length === 0 || negotiationId.length < 8 || options.getRoomId() !== roomId ||
      options.getPeer(remoteUserId) !== peer || !options.canRecover(remoteUserId, peer) ||
      peer.signalingState === "closed" || peer.connectionState === "closed" ||
      !matchesContext(options.getRemoteOfferContext(peer), context)
    ) return null;

    const payload: NegotiationResetMessage = {
      version: 1,
      phase: "request",
      roomId,
      negotiationId,
      recoveryId: options.createRecoveryId?.() ?? createPeerNegotiationId(),
    };
    const entry: PendingNegotiationReset = {
      remoteUserId,
      peer,
      payload,
      timer: null,
      resolveWait: null,
      cancelled: false,
    };
    pending.set(remoteUserId, entry);
    void (async () => {
      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        if (!isPendingCurrent(entry)) {
          finishPending(entry, false);
          return;
        }
        void sendOnce(remoteUserId, payload);
        const delay = retryDelaysMs[Math.min(attempt, retryDelaysMs.length - 1)] ?? 1;
        const acknowledged = await waitForAck(entry, delay);
        if (acknowledged || entry.cancelled) return;
      }
      if (isPendingCurrent(entry)) options.onFailure(remoteUserId, peer);
    })();
    return payload.recoveryId;
  };

  const cancelPeer = (remoteUserId: string, preserveRecoveryId?: string) => {
    const entry = pending.get(remoteUserId);
    if (entry) finishPending(entry, false);
    for (const [key, receivedEntry] of received) {
      if (receivedEntry.remoteUserId !== remoteUserId || receivedEntry.payload.recoveryId === preserveRecoveryId) continue;
      if (receivedEntry.ackTimer !== null) clearTimeout(receivedEntry.ackTimer);
      received.delete(key);
    }
  };

  const clearAll = () => {
    for (const entry of pending.values()) finishPending(entry, false);
    pending.clear();
    for (const entry of received.values()) {
      if (entry.ackTimer !== null) clearTimeout(entry.ackTimer);
    }
    received.clear();
  };

  return {
    requestReset,
    handleMessage,
    cancelPeer,
    clearAll,
    getPendingRecoveryId: (remoteUserId: string) => pending.get(remoteUserId)?.payload.recoveryId ?? null,
  };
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

export function getInitialOfferRetryDelayMs(localUserId: string, remoteUserId: string): number {
  return localUserId < remoteUserId ? 2_500 : 6_000;
}

export type PeerRecoveryControllerOptions = {
  getPeer: (remoteUserId: string) => RTCPeerConnection | undefined;
  refreshIceConfig: (peer: RTCPeerConnection, remoteUserId: string) => Promise<void>;
  sendOffer: (remoteUserId: string, description: RTCSessionDescription) => Promise<unknown>;
  isNegotiationInFlight?: (peer: RTCPeerConnection) => boolean;
  createAndSendOffer?: (remoteUserId: string, peer: RTCPeerConnection, iceRestart: boolean) => Promise<boolean>;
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

    if (options.isNegotiationInFlight?.(peer)) {
      pendingIceRestart.add(remoteUserId);
      options.onConnectionStateChange(remoteUserId, "reconnecting");
      return;
    }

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
      if (options.isNegotiationInFlight?.(peer)) {
        clearTimer(recoveryTimers, remoteUserId);
        recovering.delete(remoteUserId);
        attempts.set(remoteUserId, previousAttempts);
        pendingIceRestart.add(remoteUserId);
        return "deferred";
      }
      const sent = options.createAndSendOffer
        ? await options.createAndSendOffer(remoteUserId, peer, true)
        : await createAndSendOffer(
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

export type PeerNegotiationWorkCleanupOptions = {
  pendingCandidates: Map<string, RTCIceCandidateInit[]>;
  offerCoordinator?: { clearPeer: (peer: RTCPeerConnection) => unknown };
  initialOfferRetries?: { clearPeer: (remoteUserId: string) => unknown };
  peerRecovery?: { clearPeer: (remoteUserId: string) => unknown };
  negotiationReset?: { cancelPeer: (remoteUserId: string, preserveRecoveryId?: string) => unknown };
};

/** Clears work tied to one peer generation before its RTCPeerConnection is closed. */
export function clearPeerNegotiationWork(
  remoteUserId: string,
  peer: RTCPeerConnection | undefined,
  options: PeerNegotiationWorkCleanupOptions,
  preserveRecoveryId?: string,
): void {
  options.initialOfferRetries?.clearPeer(remoteUserId);
  options.peerRecovery?.clearPeer(remoteUserId);
  if (peer) options.offerCoordinator?.clearPeer(peer);
  options.negotiationReset?.cancelPeer(remoteUserId, preserveRecoveryId);
  options.pendingCandidates.delete(remoteUserId);
}
