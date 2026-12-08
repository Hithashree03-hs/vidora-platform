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

export type PeerOfferRequest = {
  remoteUserId: string;
  iceRestart: boolean;
  waiters: Array<(sent: boolean) => void>;
};

/** Serializes per-peer offers and coalesces renegotiation requested mid-offer. */
export function createPeerOfferCoordinator(
  runOffer: (peer: RTCPeerConnection, remoteUserId: string, iceRestart: boolean) => Promise<boolean>,
  canFlush: (peer: RTCPeerConnection) => boolean = () => true,
) {
  const inFlight = new WeakSet<RTCPeerConnection>();
  const pending = new Map<RTCPeerConnection, PeerOfferRequest>();

  const settleWaiters = (waiters: readonly ((sent: boolean) => void)[], sent: boolean) => {
    for (const resolve of waiters) {
      resolve(sent);
    }
  };

  const execute = (
    peer: RTCPeerConnection,
    remoteUserId: string,
    iceRestart: boolean,
    waiters: Array<(sent: boolean) => void> = [],
  ): Promise<boolean> => {
    inFlight.add(peer);
    let offerSucceeded = false;
    return Promise.resolve()
      .then(() => runOffer(peer, remoteUserId, iceRestart))
      .then(
        (sent) => {
          offerSucceeded = Boolean(sent);
          return offerSucceeded;
        },
        () => {
          offerSucceeded = false;
          return false;
        },
      )
      .finally(() => {
        inFlight.delete(peer);
        settleWaiters(waiters, offerSucceeded);
        flush(peer);
      });
  };

  const flush = (peer: RTCPeerConnection) => {
    const request = pending.get(peer);
    if (!request) return;
    if (peer.connectionState === "closed" || peer.signalingState === "closed") {
      pending.delete(peer);
      settleWaiters(request.waiters, false);
      return;
    }
    if (peer.signalingState !== "stable" || inFlight.has(peer) || !canFlush(peer)) return;
    pending.delete(peer);
    void execute(peer, request.remoteUserId, request.iceRestart, request.waiters);
  };

  const enqueue = (
    peer: RTCPeerConnection,
    remoteUserId: string,
    iceRestart: boolean,
    waiter?: (sent: boolean) => void,
  ) => {
    const previous = pending.get(peer);
    const waiters = previous?.waiters ?? [];
    if (waiter) waiters.push(waiter);
    pending.set(peer, {
      remoteUserId,
      iceRestart: iceRestart || Boolean(previous?.iceRestart),
      waiters,
    });
  };

  const send = (peer: RTCPeerConnection, remoteUserId: string, iceRestart = false): Promise<boolean> => {
    if (peer.connectionState === "closed" || peer.signalingState === "closed") return Promise.resolve(false);
    if (inFlight.has(peer) || peer.signalingState !== "stable" || !canFlush(peer)) {
      enqueue(peer, remoteUserId, iceRestart);
      return Promise.resolve(true);
    }
    return execute(peer, remoteUserId, iceRestart);
  };

  const sendAndWait = (
    peer: RTCPeerConnection,
    remoteUserId: string,
    iceRestart = false,
    signal?: AbortSignal,
  ): Promise<boolean> => {
    if (signal?.aborted || peer.connectionState === "closed" || peer.signalingState === "closed") {
      return Promise.resolve(false);
    }
    if (!inFlight.has(peer) && peer.signalingState === "stable" && canFlush(peer)) {
      if (!signal) {
        return execute(peer, remoteUserId, iceRestart);
      }
      return new Promise<boolean>((resolve) => {
        let settled = false;
        const onAbort = () => {
          if (settled) return;
          settled = true;
          resolve(false);
        };
        signal.addEventListener("abort", onAbort, { once: true });
        void execute(peer, remoteUserId, iceRestart).then((sent) => {
          signal.removeEventListener("abort", onAbort);
          if (settled) return;
          settled = true;
          resolve(signal.aborted ? false : sent);
        });
      });
    }
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const waiter = (sent: boolean) => {
        signal?.removeEventListener("abort", onAbort);
        if (settled) return;
        settled = true;
        resolve(sent);
      };
      const onAbort = () => {
        const queued = pending.get(peer);
        if (queued) {
          const index = queued.waiters.indexOf(waiter);
          if (index >= 0) queued.waiters.splice(index, 1);
        }
        waiter(false);
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      enqueue(peer, remoteUserId, iceRestart, waiter);
    });
  };

  return {
    send,
    sendAndWait,
    isInFlight: (peer: RTCPeerConnection) => inFlight.has(peer),
    flush,
    clearPeer: (peer: RTCPeerConnection) => {
      const request = pending.get(peer);
      pending.delete(peer);
      if (request) {
        settleWaiters(request.waiters, false);
      }
    },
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

export type P2PAudioPublishQueue = {
  enqueue: <T>(task: () => Promise<T>) => Promise<T>;
  isIdle: () => boolean;
  waitForIdle: () => Promise<void>;
};

/** Strictly serializes P2P audio publish and rollback mutations without dropping in-flight ownership. */
export function createP2PAudioPublishQueue(): P2PAudioPublishQueue {
  let chain: Promise<void> = Promise.resolve();
  let activeOrQueued = 0;
  const decrement = () => {
    activeOrQueued = Math.max(0, activeOrQueued - 1);
  };
  return {
    enqueue<T>(task: () => Promise<T>): Promise<T> {
      activeOrQueued += 1;
      const run = chain.then(() => task());
      chain = run.then(decrement, decrement);
      return run;
    },
    isIdle(): boolean {
      return activeOrQueued === 0;
    },
    async waitForIdle(): Promise<void> {
      if (activeOrQueued === 0) return;
      while (activeOrQueued > 0) {
        await chain;
      }
    },
  };
}

export type CallStatePatchPayload = {
  muted: boolean;
  cameraOff?: boolean;
};

export type CoalescingCallStateRequest<TResult = unknown> = {
  roomId: string;
  patch: CallStatePatchPayload;
  opGen: number;
  isReconcile?: boolean;
  reconcileAttempts?: number;
  onSuccess?: (result: TResult, meta: { stateGen: number; isLatest: boolean }) => void;
  onError?: (cause: unknown, meta: { stateGen: number; isLatest: boolean }) => void;
};

export type CoalescingCallStateQueue<TResult = unknown> = {
  enqueue: (request: CoalescingCallStateRequest<TResult>) => Promise<void>;
  reset: () => void;
  advanceGen: () => number;
  getLatestGen: () => number;
  hasPendingOrInFlightUnmute: () => boolean;
  isBusy: () => boolean;
};

/**
 * Single-flight, coalescing queue for local participant state PATCH requests.
 * Guarantees at most one PATCH on the wire at a time and always applies the
 * latest intended mute state after any earlier in-flight request settles.
 */
export function createCoalescingCallStateQueue<TResult = unknown>(
  sendPatch: (roomId: string, patch: CallStatePatchPayload) => Promise<TResult>,
  canSend: (roomId: string) => boolean = () => true,
): CoalescingCallStateQueue<TResult> {
  type InternalEntry = CoalescingCallStateRequest<TResult> & {
    stateGen: number;
    waiters: Array<() => void>;
  };

  let latestGen = 0;
  let drainPromise: Promise<void> | null = null;
  let activeEntry: InternalEntry | null = null;
  let pendingEntry: InternalEntry | null = null;

  const settleWaiters = (waiters: readonly (() => void)[]) => {
    for (const resolve of waiters) {
      resolve();
    }
  };

  const startDrain = () => {
    if (drainPromise) return;
    drainPromise = (async () => {
      try {
        while (pendingEntry) {
          const current = pendingEntry;
          pendingEntry = null;
          if (!canSend(current.roomId)) {
            settleWaiters(current.waiters);
            continue;
          }
          activeEntry = current;
          try {
            const result = await sendPatch(current.roomId, current.patch);
            const isLatest = current.stateGen === latestGen && !pendingEntry;
            current.onSuccess?.(result, { stateGen: current.stateGen, isLatest });
          } catch (cause) {
            const isLatest = current.stateGen === latestGen && !pendingEntry;
            current.onError?.(cause, { stateGen: current.stateGen, isLatest });
          } finally {
            activeEntry = null;
            settleWaiters(current.waiters);
          }
        }
      } finally {
        drainPromise = null;
        if (pendingEntry) {
          startDrain();
        }
      }
    })();
  };

  return {
    enqueue(request: CoalescingCallStateRequest<TResult>): Promise<void> {
      latestGen += 1;
      const stateGen = latestGen;
      const waiters = pendingEntry && pendingEntry.roomId === request.roomId
        ? pendingEntry.waiters
        : [];
      if (pendingEntry && pendingEntry.roomId !== request.roomId) {
        settleWaiters(pendingEntry.waiters);
      }
      const mergedPatch: CallStatePatchPayload =
        pendingEntry &&
        pendingEntry.roomId === request.roomId &&
        pendingEntry.patch.cameraOff !== undefined &&
        request.patch.cameraOff === undefined
          ? { muted: request.patch.muted, cameraOff: pendingEntry.patch.cameraOff }
          : { ...request.patch };

      return new Promise<void>((resolve) => {
        waiters.push(resolve);
        pendingEntry = {
          ...request,
          patch: mergedPatch,
          stateGen,
          waiters,
        };
        startDrain();
      });
    },
    reset(): void {
      latestGen += 1;
      if (pendingEntry) {
        const dropped = pendingEntry;
        pendingEntry = null;
        settleWaiters(dropped.waiters);
      }
    },
    advanceGen(): number {
      latestGen += 1;
      return latestGen;
    },
    getLatestGen: () => latestGen,
    hasPendingOrInFlightUnmute: () =>
      activeEntry?.patch.muted === false || pendingEntry?.patch.muted === false,
    isBusy: () => Boolean(activeEntry || pendingEntry),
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

export const DEFAULT_P2P_AUDIO_CONSTRAINTS: MediaTrackConstraints = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
};

export class AudioOperationCancelledError extends Error {
  constructor() {
    super("Microphone operation was cancelled.");
    this.name = "AbortError";
  }
}

export type PeerTransceiverInspection = {
  sender?: RTCRtpSender;
  transceiver?: RTCRtpTransceiver;
  isUnnegotiated: boolean;
  needsDirectionUpgrade: boolean;
};

function isStoppedTransceiver(transceiver: RTCRtpTransceiver): boolean {
  const legacyStopped = (transceiver as RTCRtpTransceiver & { stopped?: boolean }).stopped;
  return Boolean(
    legacyStopped ||
    transceiver.direction === "stopped" ||
    transceiver.currentDirection === "stopped",
  );
}

function isSenderTransportClosed(sender: RTCRtpSender | null | undefined): boolean {
  return sender?.transport?.state === "closed";
}

function isTransceiverOfKind(transceiver: RTCRtpTransceiver, kind: "audio" | "video"): boolean {
  const explicitKind = (transceiver as RTCRtpTransceiver & { kind?: string }).kind;
  return Boolean(
    transceiver.sender &&
    (
      transceiver.sender.track?.kind === kind ||
      transceiver.receiver?.track?.kind === kind ||
      explicitKind === kind
    ),
  );
}

function getStoppedTransceiverSenders(peer: RTCPeerConnection): Set<RTCRtpSender> {
  if (typeof peer.getTransceivers !== "function") return new Set();
  const stopped = new Set<RTCRtpSender>();
  for (const transceiver of peer.getTransceivers()) {
    if (isStoppedTransceiver(transceiver) && transceiver.sender) {
      stopped.add(transceiver.sender);
    }
  }
  return stopped;
}

export function inspectPeerTransceiverByKind(
  peer: RTCPeerConnection,
  kind: "audio" | "video",
): PeerTransceiverInspection {
  const stoppedSenders = getStoppedTransceiverSenders(peer);
  if (typeof peer.getTransceivers === "function") {
    const transceivers = peer.getTransceivers().filter(
      (item) => !isStoppedTransceiver(item) && isTransceiverOfKind(item, kind),
    );
    const negotiatedSending =
      transceivers.find(
        (item) =>
          item.mid !== null &&
          !isSenderTransportClosed(item.sender) &&
          (item.direction === "sendrecv" || item.direction === "sendonly") &&
          item.sender?.track?.kind === kind,
      ) ??
      transceivers.find(
        (item) =>
          item.mid !== null &&
          (item.direction === "sendrecv" || item.direction === "sendonly") &&
          item.sender?.track?.kind === kind,
      );
    if (negotiatedSending) {
      return {
        sender: negotiatedSending.sender,
        transceiver: negotiatedSending,
        isUnnegotiated: false,
        needsDirectionUpgrade:
          negotiatedSending.currentDirection === "recvonly" || negotiatedSending.currentDirection === "inactive",
      };
    }

    // Prefer a sender already carrying an active track (including unnegotiated addTrack)
    // over empty retired recvonly/inactive transceivers to prevent duplicate audio senders.
    const senders = peer.getSenders?.() ?? [];
    const activeTrackSender =
      senders.find(
        (item) =>
          !stoppedSenders.has(item) &&
          !isSenderTransportClosed(item) &&
          item.track?.kind === kind &&
          item.track.readyState === "live",
      ) ??
      senders.find(
        (item) => !stoppedSenders.has(item) && !isSenderTransportClosed(item) && item.track?.kind === kind,
      ) ??
      senders.find(
        (item) => !stoppedSenders.has(item) && item.track?.kind === kind,
      );
    if (activeTrackSender) {
      const matchingTransceiver = transceivers.find((item) => item.sender === activeTrackSender);
      const isUnnegotiated =
        matchingTransceiver?.mid === null &&
        Boolean(peer.remoteDescription || peer.currentLocalDescription || peer.localDescription);
      return {
        sender: activeTrackSender,
        transceiver: matchingTransceiver,
        isUnnegotiated,
        needsDirectionUpgrade: Boolean(
          matchingTransceiver &&
          (
            matchingTransceiver.direction === "recvonly" ||
            matchingTransceiver.direction === "inactive" ||
            matchingTransceiver.currentDirection === "recvonly" ||
            matchingTransceiver.currentDirection === "inactive"
          ),
        ),
      };
    }

    const negotiated =
      transceivers.find((item) => item.mid !== null && !isSenderTransportClosed(item.sender)) ??
      transceivers.find((item) => item.mid !== null);
    if (negotiated) {
      const dir = negotiated.direction;
      const curDir = negotiated.currentDirection;
      return {
        sender: negotiated.sender,
        transceiver: negotiated,
        isUnnegotiated: false,
        needsDirectionUpgrade:
          dir === "recvonly" ||
          dir === "inactive" ||
          curDir === "recvonly" ||
          curDir === "inactive",
      };
    }

    const fallbackTransceiver =
      transceivers.find((item) => !isSenderTransportClosed(item.sender)) ??
      transceivers[0];
    if (fallbackTransceiver) {
      const dir = fallbackTransceiver.direction;
      const curDir = fallbackTransceiver.currentDirection;
      const isUnnegotiated =
        fallbackTransceiver.mid === null &&
        Boolean(peer.remoteDescription || peer.currentLocalDescription || peer.localDescription);
      return {
        sender: fallbackTransceiver.sender,
        transceiver: fallbackTransceiver,
        isUnnegotiated,
        needsDirectionUpgrade:
          dir === "recvonly" ||
          dir === "inactive" ||
          curDir === "recvonly" ||
          curDir === "inactive",
      };
    }
  }

  const sender =
    peer.getSenders?.().find(
      (item) => !stoppedSenders.has(item) && !isSenderTransportClosed(item) && item.track?.kind === kind,
    ) ??
    peer.getSenders?.().find(
      (item) => !stoppedSenders.has(item) && item.track?.kind === kind,
    );
  return {
    sender,
    transceiver: undefined,
    isUnnegotiated: false,
    needsDirectionUpgrade: false,
  };
}

export function findRtpSenderByKind(
  peer: RTCPeerConnection,
  kind: "audio" | "video",
): RTCRtpSender | undefined {
  return inspectPeerTransceiverByKind(peer, kind).sender;
}

export type OutgoingTrackPeerOutcomeStatus = "replaced" | "recovered" | "added" | "failed";

export type OutgoingTrackPeerOutcome = {
  peer: RTCPeerConnection;
  sender: RTCRtpSender | null;
  transceiver?: RTCRtpTransceiver;
  previousSender?: RTCRtpSender | null;
  previousTransceiver?: RTCRtpTransceiver;
  status: OutgoingTrackPeerOutcomeStatus;
  renegotiationRequired: boolean;
  renegotiated: boolean;
  alreadyAttached?: boolean;
  attachedDuringAttempt?: "replaced" | "recovered" | "added";
  attachedTrack?: MediaStreamTrack | null;
  previousDirection?: RTCRtpTransceiverDirection;
  hadDuplicateSender?: boolean;
  error?: string;
};

export type ReplaceOutgoingTrackOptions = {
  stream?: MediaStream | null;
  signal?: AbortSignal;
  recoverMissingOrFailedSenders?: boolean;
  renegotiatePeer?: (peer: RTCPeerConnection, signal?: AbortSignal) => Promise<boolean>;
};

export type ReplaceOutgoingTrackResult = {
  ok: boolean;
  kind: "audio" | "video";
  totalActivePeers: number;
  replacedCount: number;
  recoveredCount: number;
  addedCount: number;
  failedCount: number;
  replacedSenders: RTCRtpSender[];
  peersNeedingRenegotiation: RTCPeerConnection[];
  failedPeers: RTCPeerConnection[];
  outcomes: OutgoingTrackPeerOutcome[];
  error?: string;
};

function verifySenderHasExpectedTrack(
  sender: RTCRtpSender | null | undefined,
  expectedTrack: MediaStreamTrack | null,
  kind: "audio" | "video",
): sender is RTCRtpSender {
  if (!sender) return false;
  if (expectedTrack === null) {
    return sender.track === null;
  }
  return (
    !isSenderTransportClosed(sender) &&
    sender.track === expectedTrack &&
    sender.track.kind === kind &&
    sender.track.readyState === "live"
  );
}

export function countActiveSendingSendersByKind(peer: RTCPeerConnection, kind: "audio" | "video"): number {
  const stoppedSenders = getStoppedTransceiverSenders(peer);
  return (peer.getSenders?.() ?? []).filter(
    (item) => !stoppedSenders.has(item) && item.track?.kind === kind,
  ).length;
}

function findTransceiverForSender(peer: RTCPeerConnection, sender: RTCRtpSender): RTCRtpTransceiver | undefined {
  if (typeof peer.getTransceivers !== "function") return undefined;
  return peer.getTransceivers().find((item) => item.sender === sender);
}

function ensureSendDirectionOnTransceiver(
  transceiver: RTCRtpTransceiver | undefined,
): { needsRenegotiation: boolean; previousDirection?: RTCRtpTransceiverDirection } {
  if (!transceiver || isStoppedTransceiver(transceiver)) return { needsRenegotiation: false };
  let previousDirection: RTCRtpTransceiverDirection | undefined;
  let upgraded = false;
  if (transceiver.direction === "recvonly" || transceiver.direction === "inactive") {
    previousDirection = transceiver.direction;
    try {
      transceiver.direction = "sendrecv";
      upgraded = true;
    } catch {
      previousDirection = undefined;
    }
  }
  const needsRenegotiation =
    upgraded ||
    transceiver.direction === "recvonly" ||
    transceiver.direction === "inactive" ||
    transceiver.currentDirection === "recvonly" ||
    transceiver.currentDirection === "inactive";
  return { needsRenegotiation, previousDirection };
}

function retireSenderViaRemoveTrack(
  peer: RTCPeerConnection,
  sender: RTCRtpSender,
  transceiver: RTCRtpTransceiver | undefined,
): boolean {
  if (isSenderTransportClosed(sender) || typeof peer.removeTrack !== "function") {
    return false;
  }
  try {
    peer.removeTrack(sender);
    const stillListed = peer.getSenders?.().includes(sender) ?? false;
    const trackCleared = sender.track === null;
    const transceiverDetached =
      !transceiver ||
      isStoppedTransceiver(transceiver) ||
      transceiver.direction === "recvonly" ||
      transceiver.direction === "inactive";
    return !stillListed || (trackCleared && transceiverDetached);
  } catch {
    return false;
  }
}

function stopSenderTransceiver(transceiver: RTCRtpTransceiver | undefined): boolean {
  if (!transceiver) return false;
  if (isStoppedTransceiver(transceiver)) return true;
  if (typeof transceiver.stop !== "function") return false;
  try {
    transceiver.stop();
  } catch {
    return isStoppedTransceiver(transceiver);
  }
  return isStoppedTransceiver(transceiver);
}

function attachTrackViaAddOrTransceiver(
  peer: RTCPeerConnection,
  kind: "audio" | "video",
  nextTrack: MediaStreamTrack,
  stream?: MediaStream | null,
): RTCRtpSender | undefined {
  const attachStream = stream ?? (typeof MediaStream !== "undefined" ? new MediaStream([nextTrack]) : undefined);
  let addedSender: RTCRtpSender | undefined;
  if (typeof peer.addTrack === "function") {
    addedSender = attachStream ? peer.addTrack(nextTrack, attachStream) : peer.addTrack(nextTrack);
  } else if (typeof peer.addTransceiver === "function") {
    const transceiver = peer.addTransceiver(kind, {
      direction: "sendrecv",
      ...(attachStream ? { streams: [attachStream] } : {}),
    });
    addedSender = transceiver?.sender;
  }
  return addedSender ?? findRtpSenderByKind(peer, kind);
}

function createTrackAttachStream(track: MediaStreamTrack, baseStream?: MediaStream | null): MediaStream | undefined {
  if (baseStream) {
    if (typeof baseStream.getTracks === "function" && baseStream.getTracks().includes(track)) {
      return baseStream;
    }
    if (typeof MediaStream !== "undefined") {
      const preserved = typeof baseStream.getTracks === "function"
        ? baseStream.getTracks().filter((item) => item.kind !== track.kind && item.readyState !== "ended")
        : [];
      return new MediaStream([track, ...preserved]);
    }
    return baseStream;
  }
  return typeof MediaStream !== "undefined" ? new MediaStream([track]) : undefined;
}

export async function replaceOutgoingTrackByKind(
  peers: Iterable<RTCPeerConnection>,
  kind: "audio" | "video",
  nextTrack: MediaStreamTrack | null,
  options: ReplaceOutgoingTrackOptions = {},
): Promise<ReplaceOutgoingTrackResult> {
  const result: ReplaceOutgoingTrackResult = {
    ok: false,
    kind,
    totalActivePeers: 0,
    replacedCount: 0,
    recoveredCount: 0,
    addedCount: 0,
    failedCount: 0,
    replacedSenders: [],
    peersNeedingRenegotiation: [],
    failedPeers: [],
    outcomes: [],
  };

  if (options.signal?.aborted) {
    result.error = "Track replacement was cancelled.";
    return result;
  }

  if (nextTrack !== null && (nextTrack.kind !== kind || nextTrack.readyState !== "live")) {
    result.error = `Replacement ${kind} track is not live.`;
    return result;
  }

  const activePeers: RTCPeerConnection[] = [];
  for (const peer of peers) {
    if (peer.signalingState === "closed" || peer.connectionState === "closed") continue;
    activePeers.push(peer);
  }
  result.totalActivePeers = activePeers.length;

  const recoverMissingOrFailed = options.recoverMissingOrFailedSenders ?? true;
  const attachStream = nextTrack ? createTrackAttachStream(nextTrack, options.stream) : undefined;

  const recordPeerAttachmentAttempt = async (
    peer: RTCPeerConnection,
    mode: "recovered" | "added",
    fallbackSender: RTCRtpSender | null,
    fallbackErrorMessage: string,
  ): Promise<boolean> => {
    let newlyAttachedSender: RTCRtpSender | undefined;
    let newlyAttachedTransceiver: RTCRtpTransceiver | undefined;
    let duplicateDetected = false;
    try {
      newlyAttachedSender = attachTrackViaAddOrTransceiver(peer, kind, nextTrack!, attachStream);
      newlyAttachedTransceiver = newlyAttachedSender ? findTransceiverForSender(peer, newlyAttachedSender) : undefined;
      if (countActiveSendingSendersByKind(peer, kind) > 1) {
        duplicateDetected = true;
        throw new Error(`Duplicate outgoing ${kind} senders detected after ${mode === "added" ? "addTrack" : "recovery"}.`);
      }
      if (!verifySenderHasExpectedTrack(newlyAttachedSender, nextTrack!, kind)) {
        throw new Error(
          mode === "added"
            ? `Added ${kind} sender verification failed.`
            : `Recovered ${kind} sender verification failed.`,
        );
      }
      const directionUpgrade = ensureSendDirectionOnTransceiver(newlyAttachedTransceiver);
      if (options.signal?.aborted) {
        result.failedPeers.push(peer);
        result.failedCount += 1;
        result.outcomes.push({
          peer,
          sender: newlyAttachedSender,
          transceiver: newlyAttachedTransceiver,
          previousSender: fallbackSender,
          previousTransceiver: fallbackSender ? findTransceiverForSender(peer, fallbackSender) : undefined,
          status: "failed",
          renegotiationRequired: true,
          renegotiated: false,
          attachedDuringAttempt: mode,
          attachedTrack: nextTrack,
          previousDirection: directionUpgrade.previousDirection,
          error: "Track replacement was cancelled.",
        });
        return false;
      }
      if (options.renegotiatePeer) {
        const renegotiated = await (
          options.signal
            ? options.renegotiatePeer(peer, options.signal)
            : options.renegotiatePeer(peer)
        ).catch(() => false);
        if (options.signal?.aborted) {
          result.failedPeers.push(peer);
          result.failedCount += 1;
          result.outcomes.push({
            peer,
            sender: newlyAttachedSender,
            transceiver: newlyAttachedTransceiver,
            previousSender: fallbackSender,
            previousTransceiver: fallbackSender ? findTransceiverForSender(peer, fallbackSender) : undefined,
            status: "failed",
            renegotiationRequired: true,
            renegotiated: false,
            attachedDuringAttempt: mode,
            attachedTrack: nextTrack,
            previousDirection: directionUpgrade.previousDirection,
            error: "Track replacement was cancelled.",
          });
          return false;
        }
        if (!renegotiated || !verifySenderHasExpectedTrack(newlyAttachedSender, nextTrack!, kind)) {
          result.failedPeers.push(peer);
          result.failedCount += 1;
          result.outcomes.push({
            peer,
            sender: newlyAttachedSender,
            transceiver: newlyAttachedTransceiver,
            previousSender: fallbackSender,
            previousTransceiver: fallbackSender ? findTransceiverForSender(peer, fallbackSender) : undefined,
            status: "failed",
            renegotiationRequired: true,
            renegotiated: false,
            attachedDuringAttempt: mode,
            attachedTrack: nextTrack,
            previousDirection: directionUpgrade.previousDirection,
            error: `Could not renegotiate ${mode === "added" ? "added" : "recovered"} ${kind} track with participant.`,
          });
          return false;
        }
        result.replacedSenders.push(newlyAttachedSender);
        if (mode === "added") result.addedCount += 1;
        else result.recoveredCount += 1;
        result.outcomes.push({
          peer,
          sender: newlyAttachedSender,
          transceiver: newlyAttachedTransceiver,
          previousSender: fallbackSender,
          previousTransceiver: fallbackSender ? findTransceiverForSender(peer, fallbackSender) : undefined,
          status: mode,
          renegotiationRequired: true,
          renegotiated: true,
          attachedDuringAttempt: mode,
          attachedTrack: nextTrack,
          previousDirection: directionUpgrade.previousDirection,
        });
        return true;
      }
      result.peersNeedingRenegotiation.push(peer);
      result.replacedSenders.push(newlyAttachedSender);
      if (mode === "added") result.addedCount += 1;
      else result.recoveredCount += 1;
      result.outcomes.push({
        peer,
        sender: newlyAttachedSender,
        transceiver: newlyAttachedTransceiver,
        previousSender: fallbackSender,
        previousTransceiver: fallbackSender ? findTransceiverForSender(peer, fallbackSender) : undefined,
        status: mode,
        renegotiationRequired: true,
        renegotiated: false,
        attachedDuringAttempt: mode,
        attachedTrack: nextTrack,
        previousDirection: directionUpgrade.previousDirection,
      });
      return true;
    } catch (attachCause) {
      const attachedTrackOnFailure = Boolean(newlyAttachedSender && newlyAttachedSender.track === nextTrack);
      result.failedPeers.push(peer);
      result.failedCount += 1;
      result.outcomes.push({
        peer,
        sender: attachedTrackOnFailure ? newlyAttachedSender! : fallbackSender,
        transceiver: newlyAttachedTransceiver,
        previousSender: fallbackSender,
        previousTransceiver: fallbackSender ? findTransceiverForSender(peer, fallbackSender) : undefined,
        status: "failed",
        renegotiationRequired: false,
        renegotiated: false,
        attachedDuringAttempt: attachedTrackOnFailure ? mode : undefined,
        attachedTrack: attachedTrackOnFailure ? nextTrack : undefined,
        hadDuplicateSender: duplicateDetected || undefined,
        error: attachCause instanceof Error ? attachCause.message : fallbackErrorMessage,
      });
      return false;
    }
  };

  for (const peer of activePeers) {
    if (options.signal?.aborted) {
      result.failedPeers.push(peer);
      result.failedCount += 1;
      result.outcomes.push({
        peer,
        sender: null,
        status: "failed",
        renegotiationRequired: false,
        renegotiated: false,
        error: "Track replacement was cancelled.",
      });
      continue;
    }
    if (peer.signalingState === "closed" || peer.connectionState === "closed") {
      result.failedPeers.push(peer);
      result.failedCount += 1;
      result.outcomes.push({
        peer,
        sender: null,
        status: "failed",
        renegotiationRequired: false,
        renegotiated: false,
        error: "Peer connection closed before track replacement completed.",
      });
      continue;
    }

    const inspection = inspectPeerTransceiverByKind(peer, kind);
    let renegotiationRequired = inspection.isUnnegotiated || inspection.needsDirectionUpgrade;
    let previousDirection: RTCRtpTransceiverDirection | undefined;

    if (inspection.sender) {
      const sender = inspection.sender;
      const transportClosed = isSenderTransportClosed(sender);
      const alreadyAttached = nextTrack !== null && verifySenderHasExpectedTrack(sender, nextTrack, kind);
      const duplicateActiveOtherSender = Boolean(
        nextTrack !== null &&
        sender.track?.kind !== kind &&
        countActiveSendingSendersByKind(peer, kind) > 0,
      );

      if (duplicateActiveOtherSender) {
        result.failedPeers.push(peer);
        result.failedCount += 1;
        result.outcomes.push({
          peer,
          sender: null,
          status: "failed",
          renegotiationRequired: false,
          renegotiated: false,
          error: `Existing ${kind} sender already owns the outgoing track.`,
        });
        continue;
      }

      if (nextTrack !== null && inspection.transceiver) {
        const directionResult = ensureSendDirectionOnTransceiver(inspection.transceiver);
        if (directionResult.needsRenegotiation) {
          renegotiationRequired = true;
        }
        previousDirection = directionResult.previousDirection;
      }

      let replaceErrorMessage: string | undefined;
      let replaced = false;

      if (alreadyAttached) {
        replaced = true;
      } else if (transportClosed) {
        replaceErrorMessage = `Outgoing ${kind} sender transport is closed.`;
      } else {
        try {
          await sender.replaceTrack(nextTrack);
          if (options.signal?.aborted) {
            const attachedOnAbort = Boolean(nextTrack !== null && sender.track === nextTrack);
            result.failedPeers.push(peer);
            result.failedCount += 1;
            result.outcomes.push({
              peer,
              sender,
              transceiver: inspection.transceiver,
              previousSender: sender,
              previousTransceiver: inspection.transceiver,
              status: "failed",
              renegotiationRequired,
              renegotiated: false,
              attachedDuringAttempt: attachedOnAbort ? "replaced" : undefined,
              attachedTrack: attachedOnAbort ? nextTrack : undefined,
              previousDirection,
              error: "Track replacement was cancelled.",
            });
            continue;
          }
          if (verifySenderHasExpectedTrack(sender, nextTrack, kind)) {
            replaced = true;
          } else {
            replaceErrorMessage = `Outgoing ${kind} sender verification failed after replaceTrack.`;
          }
        } catch (cause) {
          if (options.signal?.aborted) {
            const attachedOnAbort = Boolean(nextTrack !== null && sender.track === nextTrack);
            result.failedPeers.push(peer);
            result.failedCount += 1;
            result.outcomes.push({
              peer,
              sender,
              transceiver: inspection.transceiver,
              previousSender: sender,
              previousTransceiver: inspection.transceiver,
              status: "failed",
              renegotiationRequired,
              renegotiated: false,
              attachedDuringAttempt: attachedOnAbort ? "replaced" : undefined,
              attachedTrack: attachedOnAbort ? nextTrack : undefined,
              previousDirection,
              error: "Track replacement was cancelled.",
            });
            continue;
          }
          replaceErrorMessage = cause instanceof Error ? cause.message : `Could not replace outgoing ${kind} track.`;
        }
      }

      if (replaced) {
        if (renegotiationRequired && options.renegotiatePeer) {
          const renegotiated = await (
            options.signal
              ? options.renegotiatePeer(peer, options.signal)
              : options.renegotiatePeer(peer)
          ).catch(() => false);
          if (options.signal?.aborted) {
            result.failedPeers.push(peer);
            result.failedCount += 1;
            result.outcomes.push({
              peer,
              sender,
              transceiver: inspection.transceiver,
              previousSender: sender,
              previousTransceiver: inspection.transceiver,
              status: "failed",
              renegotiationRequired: true,
              renegotiated: false,
              alreadyAttached,
              attachedDuringAttempt: alreadyAttached ? undefined : "replaced",
              attachedTrack: alreadyAttached ? undefined : nextTrack,
              previousDirection,
              error: "Track replacement was cancelled.",
            });
            continue;
          }
          if (!renegotiated || !verifySenderHasExpectedTrack(sender, nextTrack, kind)) {
            result.failedPeers.push(peer);
            result.failedCount += 1;
            result.outcomes.push({
              peer,
              sender,
              transceiver: inspection.transceiver,
              previousSender: sender,
              previousTransceiver: inspection.transceiver,
              status: "failed",
              renegotiationRequired: true,
              renegotiated: false,
              alreadyAttached,
              attachedDuringAttempt: alreadyAttached ? undefined : "replaced",
              attachedTrack: alreadyAttached ? undefined : nextTrack,
              previousDirection,
              error: `Could not renegotiate outgoing ${kind} track with participant.`,
            });
            continue;
          }
          result.replacedSenders.push(sender);
          result.replacedCount += 1;
          result.outcomes.push({
            peer,
            sender,
            transceiver: inspection.transceiver,
            previousSender: sender,
            previousTransceiver: inspection.transceiver,
            status: "replaced",
            renegotiationRequired: true,
            renegotiated: true,
            alreadyAttached,
            attachedDuringAttempt: alreadyAttached ? undefined : "replaced",
            attachedTrack: alreadyAttached ? undefined : nextTrack,
            previousDirection,
          });
          continue;
        }
        if (renegotiationRequired) {
          result.peersNeedingRenegotiation.push(peer);
        }
        result.replacedSenders.push(sender);
        result.replacedCount += 1;
        result.outcomes.push({
          peer,
          sender,
          transceiver: inspection.transceiver,
          previousSender: sender,
          previousTransceiver: inspection.transceiver,
          status: "replaced",
          renegotiationRequired,
          renegotiated: false,
          alreadyAttached,
          attachedDuringAttempt: alreadyAttached ? undefined : "replaced",
          attachedTrack: alreadyAttached ? undefined : nextTrack,
          previousDirection,
        });
        continue;
      }

      if (nextTrack === null || !recoverMissingOrFailed) {
        result.failedPeers.push(peer);
        result.failedCount += 1;
        result.outcomes.push({
          peer,
          sender,
          transceiver: inspection.transceiver,
          status: "failed",
          renegotiationRequired: false,
          renegotiated: false,
          attachedDuringAttempt: nextTrack !== null && sender.track === nextTrack ? "replaced" : undefined,
          attachedTrack: nextTrack !== null && sender.track === nextTrack ? nextTrack : undefined,
          previousDirection,
          error: replaceErrorMessage ?? `Could not replace outgoing ${kind} track.`,
        });
        continue;
      }

      const retiredViaRemove = retireSenderViaRemoveTrack(peer, sender, inspection.transceiver);
      if (retiredViaRemove && countActiveSendingSendersByKind(peer, kind) === 0) {
        const recovered = await recordPeerAttachmentAttempt(
          peer,
          "recovered",
          sender,
          replaceErrorMessage ?? `Could not recover outgoing ${kind} sender.`,
        );
        if (recovered || options.signal?.aborted) {
          continue;
        }
        // Reversible removeTrack did not yield a valid sender; check stop() fallback availability
        // BEFORE clearing sender track ownership so rollback can restore previousTrack if stop() cannot proceed.
        const removeFailureOutcome = result.outcomes[result.outcomes.length - 1];
        const canStopFallback = Boolean(
          inspection.transceiver &&
          !isStoppedTransceiver(inspection.transceiver) &&
          typeof inspection.transceiver.stop === "function",
        );
        if (!canStopFallback || !stopSenderTransceiver(inspection.transceiver)) {
          continue;
        }
        if (
          removeFailureOutcome?.attachedDuringAttempt === "recovered" &&
          removeFailureOutcome.sender &&
          removeFailureOutcome.sender.track === nextTrack
        ) {
          try {
            await removeFailureOutcome.sender.replaceTrack(null);
          } catch {
            // Best-effort clear before verifying remaining active senders
          }
        }
        if (removeFailureOutcome?.transceiver && removeFailureOutcome.transceiver !== inspection.transceiver) {
          stopSenderTransceiver(removeFailureOutcome.transceiver);
        }
        if (countActiveSendingSendersByKind(peer, kind) > 0) {
          continue;
        }
        // Pop provisional removeTrack failure outcome so stop()-based retry records the final outcome for this peer.
        result.outcomes.pop();
        result.failedPeers.pop();
        result.failedCount = Math.max(0, result.failedCount - 1);
        await recordPeerAttachmentAttempt(
          peer,
          "recovered",
          sender,
          replaceErrorMessage ?? `Could not recover outgoing ${kind} sender.`,
        );
        continue;
      }

      const stopped = stopSenderTransceiver(inspection.transceiver);
      if (!stopped || countActiveSendingSendersByKind(peer, kind) > 0) {
        result.failedPeers.push(peer);
        result.failedCount += 1;
        result.outcomes.push({
          peer,
          sender,
          transceiver: inspection.transceiver,
          status: "failed",
          renegotiationRequired: false,
          renegotiated: false,
          previousDirection,
          error: replaceErrorMessage ?? `Could not safely retire failed ${kind} sender without duplicating tracks.`,
        });
        continue;
      }

      await recordPeerAttachmentAttempt(
        peer,
        "recovered",
        sender,
        replaceErrorMessage ?? `Could not recover outgoing ${kind} sender.`,
      );
      continue;
    }

    if (nextTrack === null) {
      continue;
    }

    if (!recoverMissingOrFailed) {
      result.failedPeers.push(peer);
      result.failedCount += 1;
      result.outcomes.push({
        peer,
        sender: null,
        status: "failed",
        renegotiationRequired: false,
        renegotiated: false,
        error: `No active ${kind} sender found on peer connection.`,
      });
      continue;
    }

    if (countActiveSendingSendersByKind(peer, kind) > 0) {
      result.failedPeers.push(peer);
      result.failedCount += 1;
      result.outcomes.push({
        peer,
        sender: null,
        status: "failed",
        renegotiationRequired: false,
        renegotiated: false,
        error: `Existing ${kind} sender could not be safely replaced without creating duplicates.`,
      });
      continue;
    }

    await recordPeerAttachmentAttempt(peer, "added", null, `Could not add outgoing ${kind} track.`);
  }

  result.ok = result.failedCount === 0 && !options.signal?.aborted;
  if (!result.ok) {
    result.error =
      result.outcomes.find((outcome) => outcome.status === "failed" && outcome.error)?.error ??
      `Could not attach outgoing ${kind} track to all active peer connections.`;
  }
  return result;
}

export type AcquireP2PAudioTrackOptions = {
  preferredDeviceId?: string;
  allowDefaultFallback?: boolean;
  signal?: AbortSignal;
};

export type AcquireP2PAudioTrackResult = {
  track: MediaStreamTrack;
  stream: MediaStream;
  usedDefaultFallback: boolean;
  deviceId: string | undefined;
};

function stopStreamTracks(stream: MediaStream | null | undefined, keepTrack?: MediaStreamTrack | null): void {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    if (track !== keepTrack && track.readyState !== "ended") {
      track.stop();
    }
  }
}

function isAudioDeviceUnavailableError(cause: unknown): boolean {
  const name = cause && typeof cause === "object" && "name" in cause ? String(cause.name) : "";
  return (
    name === "OverconstrainedError" ||
    name === "ConstraintNotSatisfiedError" ||
    name === "NotFoundError" ||
    name === "DevicesNotFoundError" ||
    name === "NotReadableError" ||
    name === "TrackStartError"
  );
}

function isConstraintRejectedError(cause: unknown): boolean {
  const name = cause && typeof cause === "object" && "name" in cause ? String(cause.name) : "";
  return name === "OverconstrainedError" || name === "ConstraintNotSatisfiedError";
}

async function captureAudioTrackForConstraints(
  audioConstraints: MediaTrackConstraints | boolean,
  signal?: AbortSignal,
): Promise<{ track: MediaStreamTrack; stream: MediaStream; deviceId: string | undefined }> {
  if (signal?.aborted) throw new AudioOperationCancelledError();
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
    throw new Error("Microphone access is not supported by this browser.");
  }
  const stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints, video: false });
  if (signal?.aborted) {
    stopStreamTracks(stream);
    throw new AudioOperationCancelledError();
  }
  const track = stream.getAudioTracks()[0] ?? null;
  if (!track || track.kind !== "audio" || track.readyState !== "live") {
    stopStreamTracks(stream);
    const unavailable = new Error("Microphone did not provide a live audio track.");
    unavailable.name = "NotFoundError";
    throw unavailable;
  }
  stopStreamTracks(stream, track);
  let deviceId: string | undefined;
  try {
    deviceId = track.getSettings?.()?.deviceId || undefined;
  } catch {
    deviceId = undefined;
  }
  return { track, stream, deviceId };
}

export async function acquireP2PAudioTrack(
  options: AcquireP2PAudioTrackOptions = {},
): Promise<AcquireP2PAudioTrackResult> {
  if (options.signal?.aborted) throw new AudioOperationCancelledError();
  const preferredDeviceId = options.preferredDeviceId?.trim();
  const allowDefaultFallback = options.allowDefaultFallback !== false;

  const captureDefaultAudio = async (): Promise<{ track: MediaStreamTrack; stream: MediaStream; deviceId: string | undefined }> => {
    try {
      return await captureAudioTrackForConstraints(DEFAULT_P2P_AUDIO_CONSTRAINTS, options.signal);
    } catch (defaultErr) {
      if (options.signal?.aborted) throw new AudioOperationCancelledError();
      if (isConstraintRejectedError(defaultErr)) {
        return await captureAudioTrackForConstraints(true, options.signal);
      }
      throw defaultErr;
    }
  };

  if (preferredDeviceId) {
    try {
      const preferred = await captureAudioTrackForConstraints(
        { deviceId: { exact: preferredDeviceId } },
        options.signal,
      );
      return { ...preferred, usedDefaultFallback: false };
    } catch (preferredErr) {
      if (options.signal?.aborted) throw new AudioOperationCancelledError();
      if (allowDefaultFallback && isAudioDeviceUnavailableError(preferredErr)) {
        const fallback = await captureDefaultAudio();
        return { ...fallback, usedDefaultFallback: true };
      }
      throw preferredErr;
    }
  }

  const defaultCapture = await captureDefaultAudio();
  return { ...defaultCapture, usedDefaultFallback: false };
}

export type PublishP2PAudioTrackOptions = {
  peers: Iterable<readonly [string, RTCPeerConnection]>;
  nextTrack: MediaStreamTrack;
  stream?: MediaStream | null;
  previousTrack?: MediaStreamTrack | null;
  signal?: AbortSignal;
  isCurrent?: () => boolean;
  publishQueue?: P2PAudioPublishQueue;
  renegotiatePeer: (peer: RTCPeerConnection, remoteUserId: string, signal?: AbortSignal) => Promise<boolean>;
};

export type PublishP2PAudioTrackResult = {
  ok: boolean;
  cancelled?: boolean;
  rollbackOk?: boolean;
  replacement: ReplaceOutgoingTrackResult;
  error?: string;
};

export async function rollbackPublishedAudioPeers(
  outcomes: readonly OutgoingTrackPeerOutcome[],
  previousTrack: MediaStreamTrack | null | undefined,
  expectedOwnedTrack?: MediaStreamTrack | null,
  options: { renegotiatePeer?: (peer: RTCPeerConnection) => Promise<boolean> } = {},
): Promise<{ ok: boolean; failedPeers: RTCPeerConnection[] }> {
  const failedPeers: RTCPeerConnection[] = [];
  const markFailed = (peer: RTCPeerConnection) => {
    if (!failedPeers.includes(peer)) failedPeers.push(peer);
  };

  for (const outcome of outcomes) {
    if (!outcome.attachedDuringAttempt || outcome.alreadyAttached || !outcome.sender) continue;
    if (outcome.peer.signalingState === "closed" || outcome.peer.connectionState === "closed") continue;

    // Ownership guard: do not clobber a sender that was already taken over by a newer track.
    const ownedTrack = expectedOwnedTrack ?? outcome.attachedTrack;
    if (ownedTrack && outcome.sender.track !== ownedTrack) {
      continue;
    }

    const rollbackTarget = previousTrack && previousTrack.readyState === "live" ? previousTrack : null;
    const target = outcome.hadDuplicateSender ? null : rollbackTarget;

    const originalSender = outcome.previousSender ?? outcome.sender;
    const originalTransceiver = outcome.previousTransceiver ?? findTransceiverForSender(outcome.peer, originalSender);
    const originalTransceiverUnavailable = Boolean(
      originalTransceiver && (
        isStoppedTransceiver(originalTransceiver) ||
        isSenderTransportClosed(originalSender)
      ),
    );

    let sender = outcome.sender;
    let transceiver = outcome.transceiver ?? findTransceiverForSender(outcome.peer, sender);
    if (target !== null && (originalTransceiverUnavailable || !transceiver || isStoppedTransceiver(transceiver) || isSenderTransportClosed(sender))) {
      const activeAudioSenders = (outcome.peer.getSenders?.() ?? []).filter((candidate) => {
        const candidateTransceiver = findTransceiverForSender(outcome.peer, candidate);
        return (
          candidate.track?.kind === "audio" &&
          candidateTransceiver &&
          !isStoppedTransceiver(candidateTransceiver) &&
          !isSenderTransportClosed(candidate)
        );
      });
      if (activeAudioSenders.length > 1) {
        markFailed(outcome.peer);
        continue;
      }
      if (activeAudioSenders.length === 1) {
        const candidate = activeAudioSenders[0];
        if (candidate.track !== ownedTrack && candidate.track !== target) {
          markFailed(outcome.peer);
          continue;
        }
        sender = candidate;
        transceiver = findTransceiverForSender(outcome.peer, sender);
      } else {
        sender = attachTrackViaAddOrTransceiver(outcome.peer, "audio", target) ?? outcome.sender;
        transceiver = findTransceiverForSender(outcome.peer, sender);
        if (!sender || sender.track !== target || !transceiver || isStoppedTransceiver(transceiver) || isSenderTransportClosed(sender)) {
          markFailed(outcome.peer);
          continue;
        }
      }
    }

    let restored = sender.track === target;
    try {
      if (!restored) {
        await sender.replaceTrack(target);
        restored = target === null
          ? sender.track === null
          : verifySenderHasExpectedTrack(sender, target, "audio");
      }
    } catch {
      restored = false;
    }

    if (!restored) {
      if (target !== null) markFailed(outcome.peer);
      try {
        await sender.replaceTrack(null);
      } catch {
        if (typeof outcome.peer.removeTrack === "function") {
          try {
            outcome.peer.removeTrack(sender);
          } catch {
            // Ignore cleanup failure on closing peer
          }
        }
      }
      if (target === null && sender.track !== null) {
        markFailed(outcome.peer);
      }
      continue;
    }

    if (target === null && outcome.previousDirection && transceiver && !isStoppedTransceiver(transceiver)) {
      try {
        transceiver.direction = outcome.previousDirection;
      } catch {
        // Ignore engines where direction restoration is disallowed
      }
    }

    if (target === null) continue;

    const direction = ensureSendDirectionOnTransceiver(transceiver);
    const needsRenegotiation = Boolean(
      originalTransceiverUnavailable ||
      direction.needsRenegotiation ||
      !transceiver ||
      transceiver.mid === null ||
      transceiver.currentDirection === null ||
      transceiver.currentDirection === "recvonly" ||
      transceiver.currentDirection === "inactive",
    );
    if (needsRenegotiation) {
      if (!options.renegotiatePeer) {
        markFailed(outcome.peer);
        continue;
      }
      const renegotiated = await options.renegotiatePeer(outcome.peer).catch(() => false);
      if (!renegotiated || outcome.peer.signalingState !== "stable") {
        markFailed(outcome.peer);
        continue;
      }
    }

    const restoredTransceiver = findTransceiverForSender(outcome.peer, sender);
    const restoredDirection = restoredTransceiver?.currentDirection;
    const currentDirectionCanSend = restoredDirection === "sendrecv" || restoredDirection === "sendonly";
    const activeSenders = (outcome.peer.getSenders?.() ?? []).filter((candidate) => {
      const candidateTransceiver = findTransceiverForSender(outcome.peer, candidate);
      return candidate.track?.kind === "audio" && candidateTransceiver && !isStoppedTransceiver(candidateTransceiver) && !isSenderTransportClosed(candidate);
    });
    const publicationVerified =
      sender.track === target &&
      target.readyState === "live" &&
      !isSenderTransportClosed(sender) &&
      Boolean(restoredTransceiver) &&
      restoredTransceiver !== undefined &&
      !isStoppedTransceiver(restoredTransceiver) &&
      restoredTransceiver?.mid !== null &&
      (restoredTransceiver?.direction === "sendrecv" || restoredTransceiver?.direction === "sendonly") &&
      (needsRenegotiation ? currentDirectionCanSend : restoredDirection === null || restoredDirection === undefined || currentDirectionCanSend) &&
      activeSenders.length === 1 &&
      activeSenders[0] === sender &&
      (!needsRenegotiation || outcome.peer.signalingState === "stable");
    if (!publicationVerified) {
      markFailed(outcome.peer);
    }
  }

  return { ok: failedPeers.length === 0, failedPeers };
}

export async function publishP2PAudioTrack(
  options: PublishP2PAudioTrackOptions,
): Promise<PublishP2PAudioTrackResult> {
  const execute = async (): Promise<PublishP2PAudioTrackResult> => {
    const peerIdByPeer = new Map<RTCPeerConnection, string>();
    const peerList: RTCPeerConnection[] = [];
    for (const [remoteUserId, peer] of options.peers) {
      if (!peerIdByPeer.has(peer)) {
        peerIdByPeer.set(peer, remoteUserId);
        peerList.push(peer);
      }
    }

    const isStillCurrent = () => !options.signal?.aborted && (options.isCurrent ? options.isCurrent() : true);
    const rollback = (outcomes: readonly OutgoingTrackPeerOutcome[]) =>
      rollbackPublishedAudioPeers(outcomes, options.previousTrack, options.nextTrack, {
        renegotiatePeer: (peer) => {
          const remoteUserId = peerIdByPeer.get(peer);
          return remoteUserId ? options.renegotiatePeer(peer, remoteUserId) : Promise.resolve(false);
        },
      });
    if (!isStillCurrent()) {
      return {
        ok: false,
        cancelled: true,
        rollbackOk: true,
        replacement: {
          ok: false,
          kind: "audio",
          totalActivePeers: peerList.length,
          replacedCount: 0,
          recoveredCount: 0,
          addedCount: 0,
          failedCount: 0,
          replacedSenders: [],
          peersNeedingRenegotiation: [],
          failedPeers: [],
          outcomes: [],
          error: "Microphone publishing was cancelled.",
        },
        error: "Microphone publishing was cancelled.",
      };
    }

    const replacement = await replaceOutgoingTrackByKind(peerList, "audio", options.nextTrack, {
      stream: options.stream,
      signal: options.signal,
      recoverMissingOrFailedSenders: true,
      renegotiatePeer: (peer, signal) => {
        if (!isStillCurrent()) return Promise.resolve(false);
        const remoteUserId = peerIdByPeer.get(peer);
        if (!remoteUserId) return Promise.resolve(false);
        return options.renegotiatePeer(peer, remoteUserId, signal);
      },
    });

    if (!isStillCurrent()) {
      const rollbackResult = await rollback(replacement.outcomes);
      return {
        ok: false,
        cancelled: true,
        rollbackOk: rollbackResult.ok,
        replacement: { ...replacement, ok: false, error: "Microphone publishing was cancelled." },
        error: "Microphone publishing was cancelled.",
      };
    }

    if (!replacement.ok || options.nextTrack.readyState !== "live") {
      const rollbackResult = await rollback(replacement.outcomes);
      const errorMessage =
        options.nextTrack.readyState !== "live"
          ? "Microphone track ended before it could be published."
          : replacement.error ?? "Could not attach outgoing microphone track to call participants.";
      return {
        ok: false,
        rollbackOk: rollbackResult.ok,
        replacement: { ...replacement, ok: false, error: errorMessage },
        error: errorMessage,
      };
    }

    return { ok: true, rollbackOk: true, replacement };
  };

  return options.publishQueue ? options.publishQueue.enqueue(execute) : execute();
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
