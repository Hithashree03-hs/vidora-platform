import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  claimP2PCameraRecoveryAttempt,
  createAndSendOffer,
  createPeerOfferCoordinator,
  createPeerRecoveryController,
  createSerialTaskQueue,
  findRtpSenderByKind,
  flushPendingIceCandidates,
  getCallElapsedSeconds,
  getEffectivePeerState,
  ICE_DISCONNECTED_GRACE_MS,
  ICE_RESTART_WAIT_MS,
  isInitialNegotiationUnstarted,
  isTrackEnded,
  MAX_INITIAL_OFFER_RETRIES,
  MAX_ICE_RESTART_ATTEMPTS,
  replaceOutgoingTrackByKind,
  resetP2PCameraRecoveryAttempt,
  shouldAcceptIncomingOffer,
  shouldAttemptIceRestart,
  shouldAutoJoinMeeting,
  shouldDispatchUnloadLeave,
  shouldReconcileMissingPeer,
  canUseP2PFallback,
  MAX_P2P_MESH_PARTICIPANTS,
} from "./callRecovery";

const callsPageSource = readFileSync(new URL("./CallsPage.tsx", import.meta.url), "utf8");
const callRecoverySource = readFileSync(new URL("./callRecovery.ts", import.meta.url), "utf8");

function mockPeer(overrides: Partial<RTCPeerConnection> = {}) {
  const peer = {
    signalingState: "stable",
    connectionState: "new",
    localDescription: { type: "offer", sdp: "offer-sdp" } as RTCSessionDescription,
    restartIce: vi.fn(),
    createOffer: vi.fn().mockResolvedValue({ type: "offer", sdp: "offer-sdp" }),
    setLocalDescription: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
  return peer as unknown as RTCPeerConnection;
}

describe("call refresh recovery", () => {
  it("allows P2P fallback only for small rooms", () => {
    expect(MAX_P2P_MESH_PARTICIPANTS).toBe(4);
    expect(canUseP2PFallback(1)).toBe(true);
    expect(canUseP2PFallback(4)).toBe(true);
    expect(canUseP2PFallback(5)).toBe(false);
    expect(canUseP2PFallback(0)).toBe(false);
    expect(canUseP2PFallback(4.5)).toBe(false);
  });

  it("automatically rejoins a meeting URL once after page refresh", () => {
    expect(shouldAutoJoinMeeting("ABC123", false)).toBe(true);
    expect(shouldAutoJoinMeeting("ABC123", true)).toBe(false);
    expect(shouldAutoJoinMeeting("  ", false)).toBe(false);
  });

  it("negotiates and sends a fresh offer when another participant rejoins", async () => {
    const peer = mockPeer();
    const sendOffer = vi.fn().mockResolvedValue(undefined);

    await expect(createAndSendOffer(peer, sendOffer)).resolves.toBe(true);
    expect(peer.createOffer).toHaveBeenCalledWith(undefined);
    expect(sendOffer).toHaveBeenCalledWith(peer.localDescription);
  });

  it("restarts ICE and reports failed recovery without throwing", async () => {
    const peer = mockPeer({ createOffer: vi.fn().mockRejectedValue(new Error("offer failed")) });
    const sendOffer = vi.fn();

    await expect(createAndSendOffer(peer, sendOffer, true)).resolves.toBe(false);
    expect(peer.restartIce).toHaveBeenCalledOnce();
    expect(sendOffer).not.toHaveBeenCalled();
  });

  it("does not start overlapping negotiation or mark a failed send as recovered", async () => {
    const unstablePeer = mockPeer({ signalingState: "have-local-offer" });
    const peer = mockPeer();

    await expect(createAndSendOffer(unstablePeer, vi.fn())).resolves.toBe(false);
    await expect(createAndSendOffer(peer, vi.fn().mockRejectedValue(new Error("signal failed")))).resolves.toBe(false);
    expect(unstablePeer.createOffer).not.toHaveBeenCalled();
  });

  it("rolls back an offer that failed to reach signaling so a bounded initial retry can run", async () => {
    const state: {
      signalingState: RTCSignalingState;
      connectionState: RTCPeerConnectionState;
      localDescription: RTCSessionDescription | null;
      remoteDescription: RTCSessionDescription | null;
    } = {
      signalingState: "stable",
      connectionState: "new",
      localDescription: null,
      remoteDescription: null,
    };
    const peer = {
      ...state,
      get signalingState() { return state.signalingState; },
      get connectionState() { return state.connectionState; },
      get localDescription() { return state.localDescription; },
      get remoteDescription() { return state.remoteDescription; },
      createOffer: vi.fn().mockResolvedValue({ type: "offer", sdp: "fresh-offer" }),
      setLocalDescription: vi.fn(async (description: RTCSessionDescriptionInit) => {
        if (description.type === "rollback") {
          state.signalingState = "stable";
          state.localDescription = null;
        } else {
          state.signalingState = "have-local-offer";
          state.localDescription = description as RTCSessionDescription;
        }
      }),
    } as unknown as RTCPeerConnection;

    await expect(createAndSendOffer(peer, vi.fn().mockRejectedValue(new Error("HTTP signaling unavailable")))).resolves.toBe(false);

    expect(peer.setLocalDescription).toHaveBeenCalledTimes(2);
    expect(peer.setLocalDescription).toHaveBeenLastCalledWith({ type: "rollback" });
    expect(isInitialNegotiationUnstarted(peer)).toBe(true);
    expect(MAX_INITIAL_OFFER_RETRIES).toBe(2);
  });

  it("does not send an offer after its peer is closed during local description setup", async () => {
    const state = { signalingState: "stable" as RTCSignalingState, connectionState: "new" as RTCPeerConnectionState };
    const peer = {
      get signalingState() { return state.signalingState; },
      get connectionState() { return state.connectionState; },
      localDescription: { type: "offer", sdp: "fresh-offer" } as RTCSessionDescription,
      createOffer: vi.fn().mockResolvedValue({ type: "offer", sdp: "fresh-offer" }),
      setLocalDescription: vi.fn(async () => {
        state.signalingState = "closed";
        state.connectionState = "closed";
      }),
    } as unknown as RTCPeerConnection;
    const sendOffer = vi.fn().mockResolvedValue(undefined);

    await expect(createAndSendOffer(peer, sendOffer)).resolves.toBe(false);
    expect(sendOffer).not.toHaveBeenCalled();
  });

  it("calculates call duration from the room timestamp so refreshes retain elapsed time", () => {
    const startedAt = Date.parse("2026-10-21T10:00:00.000Z");
    const beforeRefresh = getCallElapsedSeconds(startedAt, startedAt + 125_000);
    const afterRefresh = getCallElapsedSeconds(startedAt, startedAt + 128_000);

    expect(beforeRefresh).toBe(125);
    expect(afterRefresh).toBe(128);
    expect(getCallElapsedSeconds("2026-10-21T10:00:00.000Z", startedAt + 60_000)).toBe(60);
    expect(getCallElapsedSeconds(startedAt + 60_000, startedAt)).toBe(0);
  });

  it("limits ICE restarts to two per disconnected recovery cycle", () => {
    expect(shouldAttemptIceRestart("connected", 0)).toBe(false);
    expect(shouldAttemptIceRestart("disconnected", 0)).toBe(true);
    expect(shouldAttemptIceRestart("failed", MAX_ICE_RESTART_ATTEMPTS - 1)).toBe(true);
    expect(shouldAttemptIceRestart("failed", MAX_ICE_RESTART_ATTEMPTS)).toBe(false);
  });

  it("allows one controlled P2P camera recovery attempt per episode", () => {
    const latch = { current: false };

    expect(claimP2PCameraRecoveryAttempt(latch)).toBe(true);
    expect(latch.current).toBe(true);
    expect(claimP2PCameraRecoveryAttempt(latch)).toBe(false);
    expect(latch.current).toBe(true);
  });

  it("resets the recovery latch at new call connection setup without stopping retained tracks", () => {
    const latch = { current: true };
    resetP2PCameraRecoveryAttempt(latch);

    expect(latch.current).toBe(false);
    expect(claimP2PCameraRecoveryAttempt(latch)).toBe(true);

    const resetStart = callRecoverySource.indexOf("export function resetP2PCameraRecoveryAttempt(");
    const resetEnd = callRecoverySource.indexOf("\n}", resetStart) + 2;
    const resetSource = callRecoverySource.slice(resetStart, resetEnd);
    expect(resetSource).toContain("latch.current = false;");
    expect(resetSource).not.toMatch(/track|stop\(/i);

    const initializeStart = callsPageSource.indexOf("const initializeCallConnection =");
    const startMeetingStart = callsPageSource.indexOf("const startMeeting =", initializeStart);
    const joinMeetingStart = callsPageSource.indexOf("const joinMeeting =", startMeetingStart);
    const initializeSource = callsPageSource.slice(initializeStart, startMeetingStart);
    const startMeetingSource = callsPageSource.slice(startMeetingStart, joinMeetingStart);
    const joinMeetingEnd = callsPageSource.indexOf("const handleSignal =", joinMeetingStart);
    const joinMeetingSource = callsPageSource.slice(joinMeetingStart, joinMeetingEnd);

    expect(initializeSource).toContain("resetP2PCameraRecoveryAttempt(p2pCameraRecoveryAttemptedRef);");
    expect(startMeetingSource).toContain("initializeCallConnection(");
    expect(joinMeetingSource).toContain("initializeCallConnection(");
    expect(callsPageSource).toContain("await initializeCallConnection(response.data.id, undefined, encryptionKey);");
  });

  it("keeps the recovery button and leave-and-rejoin guard tied to the current attempt", () => {
    const leaveStart = callsPageSource.indexOf("const leaveLocal = async");
    const recoveryStart = callsPageSource.indexOf("const rejoinAfterP2PCameraRecovery =");
    const shareFileStart = callsPageSource.indexOf("const shareFile =", recoveryStart);
    const leaveSource = callsPageSource.slice(leaveStart, recoveryStart);
    const recoverySource = callsPageSource.slice(recoveryStart, shareFileStart);

    expect(leaveSource).not.toContain("resetP2PCameraRecoveryAttempt");
    expect(recoverySource).toContain("claimP2PCameraRecoveryAttempt(p2pCameraRecoveryAttemptedRef)");
    expect(recoverySource).toContain('callProviderRef.current !== "p2p"');
    expect(recoverySource).toContain("await leaveLocalRef.current?.(true)");
    expect(recoverySource).toContain("Camera recovery is ready. Review your devices to rejoin the call.");
    expect(callsPageSource).toContain("disabled={busy || p2pCameraRecoveryAttemptedRef.current}");
    expect(callsPageSource).toContain("{p2pCameraRecoveryRequired && meeting && (");
  });

  it("uses resolved HTTPS/WSS signaling URLs and preserves meeting creation when local camera/mic are unavailable", () => {
    const startLocalStart = callsPageSource.indexOf("const startLocalMedia =");
    const syncStateStart = callsPageSource.indexOf("const syncLocalDeviceState =", startLocalStart);
    const startLocalSource = callsPageSource.slice(startLocalStart, syncStateStart);

    expect(startLocalSource).toContain("acquireWithBusyRetry");
    expect(startLocalSource).toContain("stream = new MediaStream()");
    expect(callsPageSource).toContain("resolveApiWebSocketUrl(`/calls/ws?roomId=${encodeURIComponent(meeting.id)}`, API_BASE_URL)");
    expect(callsPageSource).toContain("dispatchUnloadBeacon(meeting.id, token, API_BASE_URL)");
  });
});

describe("mobile & WebRTC P2P connection resilience", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function createStatefulMockPeer(overrides: Partial<RTCPeerConnection> = {}) {
    const peer = {
      signalingState: "stable" as RTCSignalingState,
      connectionState: "connected" as RTCPeerConnectionState,
      iceConnectionState: "connected" as RTCIceConnectionState,
      remoteDescription: null as RTCSessionDescription | null,
      localDescription: { type: "offer", sdp: "ice-restart-sdp" } as RTCSessionDescription,
      restartIce: vi.fn(),
      setConfiguration: vi.fn(),
      createOffer: vi.fn().mockResolvedValue({ type: "offer", sdp: "ice-restart-sdp" }),
      setLocalDescription: vi.fn().mockImplementation(async (desc) => {
        if (desc?.type === "offer") {
          peer.signalingState = "have-local-offer";
        } else if (desc?.type === "rollback") {
          peer.signalingState = "stable";
        }
      }),
      addIceCandidate: vi.fn().mockResolvedValue(undefined),
      getSenders: vi.fn().mockReturnValue([]),
      ...overrides,
    };
    return peer as unknown as RTCPeerConnection & {
      signalingState: RTCSignalingState;
      connectionState: RTCPeerConnectionState;
      iceConnectionState: RTCIceConnectionState;
      remoteDescription: RTCSessionDescription | null;
    };
  }

  it("coalesces requests behind an active offer and discards queued work for a closed peer", async () => {
    const peer = createStatefulMockPeer({ signalingState: "have-local-offer" });
    let finishFirstOffer: (() => void) | undefined;
    let activeOffers = 0;
    let maxActiveOffers = 0;
    const runOffer = vi.fn(async (currentPeer: RTCPeerConnection, _remoteUserId: string, _iceRestart: boolean) => {
      activeOffers += 1;
      maxActiveOffers = Math.max(maxActiveOffers, activeOffers);
      if (runOffer.mock.calls.length === 1) {
        await new Promise<void>((resolve) => { finishFirstOffer = resolve; });
        (currentPeer as RTCPeerConnection & { signalingState: RTCSignalingState }).signalingState = "stable";
      }
      activeOffers -= 1;
      return true;
    });
    const coordinator = createPeerOfferCoordinator(runOffer);

    await expect(coordinator.send(peer, "peer-1")).resolves.toBe(true);
    expect(runOffer).not.toHaveBeenCalled();
    (peer as RTCPeerConnection & { signalingState: RTCSignalingState }).signalingState = "stable";
    coordinator.flush(peer);
    await vi.waitFor(() => expect(runOffer).toHaveBeenCalledTimes(1));
    expect(coordinator.isInFlight(peer)).toBe(true);

    (peer as RTCPeerConnection & { signalingState: RTCSignalingState }).signalingState = "have-local-offer";
    await expect(coordinator.send(peer, "peer-1")).resolves.toBe(true);
    await expect(coordinator.send(peer, "peer-1", true)).resolves.toBe(true);
    finishFirstOffer?.();
    await vi.waitFor(() => expect(runOffer).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(coordinator.isInFlight(peer)).toBe(false));
    expect(runOffer.mock.calls[1]).toEqual([peer, "peer-1", true]);
    expect(maxActiveOffers).toBe(1);

    const stalePeer = createStatefulMockPeer({ signalingState: "have-local-offer" });
    await coordinator.send(stalePeer, "peer-2", true);
    coordinator.clearPeer(stalePeer);
    (stalePeer as RTCPeerConnection & { connectionState: RTCPeerConnectionState }).connectionState = "closed";
    (stalePeer as RTCPeerConnection & { signalingState: RTCSignalingState }).signalingState = "stable";
    coordinator.flush(stalePeer);
    expect(runOffer).toHaveBeenCalledTimes(2);
  });

  it("keeps queued offers paused while an incoming offer answer is still being signaled", async () => {
    const peer = createStatefulMockPeer();
    let incomingOfferInProgress = true;
    const runOffer = vi.fn().mockResolvedValue(true);
    const coordinator = createPeerOfferCoordinator(runOffer, () => !incomingOfferInProgress);

    await expect(coordinator.send(peer, "peer-1")).resolves.toBe(true);
    expect(runOffer).not.toHaveBeenCalled();
    coordinator.flush(peer);
    expect(runOffer).not.toHaveBeenCalled();

    incomingOfferInProgress = false;
    coordinator.flush(peer);
    await vi.waitFor(() => expect(runOffer).toHaveBeenCalledTimes(1));
  });

  it("ignores transient disconnects that self-heal within the grace window", async () => {
    vi.useFakeTimers();
    const peer = createStatefulMockPeer();
    const sendOffer = vi.fn().mockResolvedValue(undefined);
    const states: string[] = [];
    const controller = createPeerRecoveryController({
      getPeer: (id) => (id === "peer-1" ? peer : undefined),
      refreshIceConfig: vi.fn().mockResolvedValue(undefined),
      sendOffer,
      onConnectionStateChange: (_id, state) => states.push(state),
      onRemoteStreamCleared: vi.fn(),
      onNotice: vi.fn(),
      onFailure: vi.fn(),
    });

    peer.connectionState = "disconnected";
    peer.iceConnectionState = "disconnected";
    controller.syncPeerState("peer-1", peer);
    expect(states.at(-1)).toBe("reconnecting");

    await vi.advanceTimersByTimeAsync(ICE_DISCONNECTED_GRACE_MS - 500);
    expect(sendOffer).not.toHaveBeenCalled();

    peer.connectionState = "connected";
    peer.iceConnectionState = "connected";
    controller.syncPeerState("peer-1", peer);
    await vi.advanceTimersByTimeAsync(ICE_DISCONNECTED_GRACE_MS + ICE_RESTART_WAIT_MS);

    expect(sendOffer).not.toHaveBeenCalled();
    expect(controller.getAttempts("peer-1")).toBe(0);
    expect(states.at(-1)).toBe("connected");
    controller.clearAll();
  });

  it("holds single-flight ICE restart lock across connecting states and allows two bounded retries before failing", async () => {
    vi.useFakeTimers();
    const peer = createStatefulMockPeer();
    const sendOffer = vi.fn().mockResolvedValue(undefined);
    const onFailure = vi.fn();
    const controller = createPeerRecoveryController({
      getPeer: (id) => (id === "peer-1" ? peer : undefined),
      refreshIceConfig: vi.fn().mockResolvedValue(undefined),
      sendOffer,
      onConnectionStateChange: vi.fn(),
      onRemoteStreamCleared: vi.fn(),
      onNotice: vi.fn(),
      onFailure,
    });

    peer.connectionState = "failed";
    peer.iceConnectionState = "failed";
    controller.syncPeerState("peer-1", peer);
    await vi.advanceTimersByTimeAsync(0);

    expect(sendOffer).toHaveBeenCalledTimes(1);
    expect(controller.isRecovering("peer-1")).toBe(true);
    expect(controller.getAttempts("peer-1")).toBe(1);

    // Rapid intermediate state events must not immediately exhaust attempt 2.
    peer.connectionState = "connecting";
    controller.syncPeerState("peer-1", peer);
    peer.connectionState = "disconnected";
    controller.syncPeerState("peer-1", peer);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sendOffer).toHaveBeenCalledTimes(1);

    // Simulate remote peer finishing answer back to stable before retry 2 fires.
    peer.signalingState = "stable";
    peer.connectionState = "disconnected";
    await vi.advanceTimersByTimeAsync(ICE_RESTART_WAIT_MS);
    await vi.advanceTimersByTimeAsync(0);

    expect(sendOffer).toHaveBeenCalledTimes(2);
    expect(controller.getAttempts("peer-1")).toBe(2);
    expect(onFailure).not.toHaveBeenCalled();

    peer.signalingState = "stable";
    peer.connectionState = "failed";
    await vi.advanceTimersByTimeAsync(ICE_RESTART_WAIT_MS);

    expect(onFailure).toHaveBeenCalledTimes(1);
    expect(onFailure.mock.calls[0]?.[1]).toContain("Could not restore a participant connection after two ICE restart attempts");
    controller.clearAll();
  });

  it("defers ICE restart while a camera or initial offer is in flight without consuming an attempt", async () => {
    vi.useFakeTimers();
    const peer = createStatefulMockPeer();
    peer.connectionState = "failed";
    peer.iceConnectionState = "failed";
    let offerInFlight = true;
    const createOffer = vi.fn().mockResolvedValue(true);
    const controller = createPeerRecoveryController({
      getPeer: () => peer,
      refreshIceConfig: vi.fn().mockResolvedValue(undefined),
      sendOffer: vi.fn().mockResolvedValue(undefined),
      isNegotiationInFlight: () => offerInFlight,
      createAndSendOffer: createOffer,
      onConnectionStateChange: vi.fn(),
      onRemoteStreamCleared: vi.fn(),
      onNotice: vi.fn(),
      onFailure: vi.fn(),
    });

    controller.syncPeerState("peer-1", peer);
    expect(controller.getAttempts("peer-1")).toBe(0);
    expect(controller.isRecovering("peer-1")).toBe(false);
    expect(createOffer).not.toHaveBeenCalled();

    offerInFlight = false;
    controller.handleSignalingStable("peer-1", peer);
    await vi.advanceTimersByTimeAsync(0);

    expect(createOffer).toHaveBeenCalledWith("peer-1", peer, true);
    expect(controller.getAttempts("peer-1")).toBe(1);
    controller.clearAll();
  });

  it("defers ICE restart without wasting an attempt when signaling is non-stable and triggers on stable", async () => {
    vi.useFakeTimers();
    const peer = createStatefulMockPeer({ signalingState: "have-local-offer" });
    const sendOffer = vi.fn().mockResolvedValue(undefined);
    const controller = createPeerRecoveryController({
      getPeer: (id) => (id === "peer-1" ? peer : undefined),
      refreshIceConfig: vi.fn().mockResolvedValue(undefined),
      sendOffer,
      onConnectionStateChange: vi.fn(),
      onRemoteStreamCleared: vi.fn(),
      onNotice: vi.fn(),
      onFailure: vi.fn(),
    });

    peer.connectionState = "failed";
    peer.iceConnectionState = "failed";
    controller.syncPeerState("peer-1", peer);
    expect(sendOffer).not.toHaveBeenCalled();
    expect(controller.getAttempts("peer-1")).toBe(0);

    peer.signalingState = "stable";
    controller.handleSignalingStable("peer-1", peer);
    await vi.advanceTimersByTimeAsync(0);

    expect(sendOffer).toHaveBeenCalledTimes(1);
    expect(controller.getAttempts("peer-1")).toBe(1);
    controller.clearAll();
  });

  it("detects ICE-only failure and evaluates offer glare cleanly", () => {
    expect(getEffectivePeerState({ connectionState: "connecting", iceConnectionState: "failed" })).toBe("failed");
    expect(getEffectivePeerState({ connectionState: "new", iceConnectionState: "completed" })).toBe("connected");
    expect(getEffectivePeerState({ connectionState: "connecting", iceConnectionState: "connected" })).toBe("connecting");

    expect(shouldAcceptIncomingOffer({ signalingState: "stable", connectionState: "connected" }, false)).toBe("accept");
    expect(shouldAcceptIncomingOffer({ signalingState: "have-local-offer", connectionState: "connecting" }, true)).toBe("rollback");
    expect(shouldAcceptIncomingOffer({ signalingState: "have-local-offer", connectionState: "connecting" }, false)).toBe("ignore");
    expect(shouldAcceptIncomingOffer({ signalingState: "have-local-offer", connectionState: "failed" }, false)).toBe("reset-and-accept");
    expect(shouldAcceptIncomingOffer({ signalingState: "have-local-offer", connectionState: "closed" }, false)).toBe("reset-and-accept");
  });

  it("serializes async signaling tasks and drains buffered ICE candidates safely", async () => {
    const order: string[] = [];
    const queue = createSerialTaskQueue();
    let releaseFirst: (() => void) | undefined;

    const first = queue.enqueue(
      () => new Promise<void>((resolve) => {
        releaseFirst = () => {
          order.push("offer");
          resolve();
        };
      }),
    );
    const second = queue.enqueue(async () => {
      throw new Error("transient signal failure");
    });
    const third = queue.enqueue(async () => {
      order.push("ice");
    });

    await Promise.resolve();
    releaseFirst?.();
    await Promise.all([first, second, third]);
    expect(order).toEqual(["offer", "ice"]);

    const peer = createStatefulMockPeer({ remoteDescription: { type: "offer", sdp: "sdp" } as RTCSessionDescription });
    const pending = new Map<string, RTCIceCandidateInit[]>([
      ["peer-2", [{ candidate: "candidate:1" }, { candidate: "candidate:2" }]],
    ]);
    await flushPendingIceCandidates(peer, pending, "peer-2");
    expect(peer.addIceCandidate).toHaveBeenCalledTimes(2);
    expect(pending.has("peer-2")).toBe(false);
  });

  it("renders a clickable production invitation and copies the same URL without logging its encryption fragment", () => {
    expect(callsPageSource).toContain('href={getMeetingInviteUrl()}');
    expect(callsPageSource).toContain('await navigator.clipboard.writeText(invitationUrl)');
    expect(callsPageSource).toContain('getMeetingInviteBaseUrl(window.location.href, import.meta.env.PROD)');
    expect(callsPageSource).toContain('referrerPolicy="no-referrer"');
    expect(callsPageSource).not.toMatch(/console\.(?:log|info|debug)\([^\n]*(?:meetingEncryptionKey|invitationUrl)/u);
  });

  it("distinguishes mobile bfcache suspension from unload departure and replaces interrupted tracks across peers", async () => {
    expect(shouldDispatchUnloadLeave({ persisted: true })).toBe(false);
    expect(shouldDispatchUnloadLeave({ persisted: false })).toBe(true);
    expect(shouldDispatchUnloadLeave()).toBe(true);

    const oldTrack = { kind: "audio", readyState: "ended" } as MediaStreamTrack;
    const newTrack = { kind: "audio", readyState: "live" } as MediaStreamTrack;
    expect(isTrackEnded(oldTrack)).toBe(true);
    expect(isTrackEnded(newTrack)).toBe(false);

    const activeSender = { track: oldTrack, replaceTrack: vi.fn().mockResolvedValue(undefined) } as unknown as RTCRtpSender;
    const transceiverSender = { track: null, replaceTrack: vi.fn().mockResolvedValue(undefined) } as unknown as RTCRtpSender;
    const activePeer = {
      signalingState: "stable",
      connectionState: "connected",
      getSenders: () => [activeSender],
    } as unknown as RTCPeerConnection;
    const transceiverPeer = {
      signalingState: "stable",
      connectionState: "connected",
      getSenders: () => [transceiverSender],
      getTransceivers: () => [{ sender: transceiverSender, receiver: { track: { kind: "audio" } } }],
    } as unknown as RTCPeerConnection;
    const closedPeer = {
      signalingState: "closed",
      connectionState: "closed",
      getSenders: () => [{ track: oldTrack, replaceTrack: vi.fn() }],
    } as unknown as RTCPeerConnection;

    expect(findRtpSenderByKind(transceiverPeer, "audio")).toBe(transceiverSender);
    const replaced = await replaceOutgoingTrackByKind([activePeer, transceiverPeer, closedPeer], "audio", newTrack);
    expect(replaced).toBe(2);
    expect(activeSender.replaceTrack).toHaveBeenCalledWith(newTrack);
    expect(transceiverSender.replaceTrack).toHaveBeenCalledWith(newTrack);

    expect(shouldReconcileMissingPeer({ localUserId: "a", remoteUserId: "b", missingSinceMs: 1_000, nowMs: 3_500 })).toBe(true);
    expect(shouldReconcileMissingPeer({ localUserId: "b", remoteUserId: "a", missingSinceMs: 1_000, nowMs: 3_500 })).toBe(false);
    expect(shouldReconcileMissingPeer({ localUserId: "b", remoteUserId: "a", missingSinceMs: 1_000, nowMs: 7_000 })).toBe(true);
  });

  it("wires CallsPage outgoing camera switching to renegotiation, answerer sendrecv upgrade, and stalled-sender recovery", () => {
    const getPeerStart = callsPageSource.indexOf("const getPeer =");
    const startLocalMediaStart = callsPageSource.indexOf("const startLocalMedia =", getPeerStart);
    const getPeerSource = callsPageSource.slice(getPeerStart, startLocalMediaStart);
    expect(getPeerSource).toContain("if (initiateFileChannel && typeof peer.addTransceiver === \"function\")");

    const offerStart = callsPageSource.indexOf('signal.kind === "OFFER"');
    const answerStart = callsPageSource.indexOf('signal.kind === "ANSWER"', offerStart);
    const offerSource = callsPageSource.slice(offerStart, answerStart);
    expect(offerSource).toContain('transceiver.direction = "sendrecv"');

    const applyStart = callsPageSource.indexOf("const applyP2pCameraReplacement =");
    const recoverStart = callsPageSource.indexOf("const recoverInterruptedLocalMedia =", applyStart);
    const applySource = callsPageSource.slice(applyStart, recoverStart);
    expect(applySource).toContain("replacementResult.peersWithoutVideoSender");
    expect(applySource).toContain("peer.addTrack(nextTrack, combined)");
    expect(applySource).toContain("peersToRenegotiate");
    expect(applySource).toContain("verifyOutgoingVideoAfterSwitch(nextTrack)");
    expect(callsPageSource).toContain("stalled-sender-detected");
    expect(callsPageSource).toContain("await sender.replaceTrack(null)");
    const diagnosticBlocks = callsPageSource.match(/recordCameraSwitchDiagnostic\(\{[\s\S]*?\n\s*\}\);/gu) ?? [];
    expect(diagnosticBlocks.length).toBeGreaterThanOrEqual(3);
    for (const block of diagnosticBlocks) {
      expect(block).not.toMatch(/meetingEncryptionKey|invitationUrl|Bearer|\btoken\b|password/iu);
    }
  });

  it("reports P2P peers as connecting until ICE completes, loads ICE before media capture, and verifies peer RTP stats", () => {
    expect(callsPageSource).toContain('connectionStates[p.userId] ?? (callProvider === "p2p" ? "connecting" : "connected")');
    expect(callsPageSource).toContain('connectionStates[participant.userId] ?? (callProvider === "p2p" ? "connecting" : "connected")');
    expect(callsPageSource).not.toContain('connectionStates[p.userId] ?? "connected"');
    expect(callsPageSource).not.toContain('connectionStates[participant.userId] ?? "connected"');
    expect(callsPageSource).toContain("schedulePeerMediaVerification(remoteUserId, peer");
    expect(callsPageSource).toContain("inspectPeerTransportStats(peer)");

    const p2pFallbackStart = callsPageSource.indexOf("// 3. Fallback: Local P2P WebRTC mesh");
    const p2pFallbackSection = callsPageSource.slice(p2pFallbackStart, p2pFallbackStart + 500);
    expect(p2pFallbackSection.indexOf("loadIceConfiguration(roomId)")).toBeLessThan(p2pFallbackSection.indexOf("startLocalMedia(settings)"));
    expect(callsPageSource).toContain("CAMERA_HARDWARE_RELEASE_RETRY_DELAYS_MS");
    expect(callsPageSource).toContain("missingOrBlockedVideo || missingAudio");
    expect(callsPageSource).not.toContain('LiveKit SFU not configured on backend.');
  });

  it("reconciles an idle peer after a failed initial offer without retrying indefinitely", () => {
    expect(callsPageSource).toContain("isInitialNegotiationUnstarted(peer)");
    expect(callsPageSource).toContain("initialOfferRetryCountsRef");
    expect(callsPageSource).toContain("MAX_INITIAL_OFFER_RETRIES");
    expect(callsPageSource).toContain("sendPeerOffer(peer, remoteId)");
    expect(callsPageSource).toContain("failedInitialOffersRef.current.add(remoteId)");
    expect(callsPageSource).toContain("isNegotiationInFlight: (peer) => peerOfferCoordinatorRef.current?.isInFlight(peer) ?? false");
    expect(callsPageSource).toContain("createAndSendOffer: (remoteUserId, peer, iceRestart) => sendPeerOffer(peer, remoteUserId, iceRestart)");
    expect(callsPageSource).toContain("peerOfferCoordinatorRef.current?.flush(peer)");
    expect(callsPageSource).toContain("peerOfferCoordinatorRef.current?.clearPeer(peer)");
    expect(callsPageSource).toContain("if (!remoteOfferInProgressRef.current.has(peer))");
    expect(callsPageSource).toContain("remoteOfferInProgressRef.current.add(peer)");
    const cameraRenegotiation = callsPageSource.slice(
      callsPageSource.indexOf("const peersToRenegotiate = new Set<RTCPeerConnection>"),
      callsPageSource.indexOf("const activeMeeting = meetingRef.current", callsPageSource.indexOf("const peersToRenegotiate = new Set<RTCPeerConnection>")),
    );
    expect(cameraRenegotiation).toContain("await sendPeerOffer(peer, remoteUserId)");
    expect(cameraRenegotiation).not.toContain('peer.signalingState === "stable"');
  });
});
