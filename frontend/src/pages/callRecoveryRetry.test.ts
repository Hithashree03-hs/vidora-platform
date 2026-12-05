import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const { mockedPrisma } = vi.hoisted(() => ({
  mockedPrisma: {
    user: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => ({
        id: where.id,
        name: where.id,
        username: where.id,
      })),
    },
  },
}));
vi.mock("../../../backend/src/config/prisma.js", () => ({ default: mockedPrisma }));

import {
  clearPeerNegotiationWork,
  createAndSendOffer,
  createNegotiationResetController,
  createInitialOfferRetryController,
  createPeerNegotiationId,
  createPeerOfferCoordinator,
  createPeerRecoveryController,
  getNegotiationRecoveryFailureMessage,
  getInitialOfferRetryDelayMs,
  isInitialNegotiationUnstarted,
  MAX_INITIAL_OFFER_RETRIES,
  parsePeerNegotiationDescription,
  shouldAcceptIncomingOffer,
  supportsNegotiationReset,
  sendRecoveryNoticeOverChat,
  sendIncomingAnswerWithRecovery,
  sendIncomingAnswerWithRetry,
} from "./callRecovery";
import { postSignal } from "../../../backend/src/controllers/call.controller";
import { createMeeting, joinMeeting, onCallSignal, type Signal } from "../../../backend/src/services/call.service";

function makePeer() {
  const state: {
    connectionState: RTCPeerConnectionState;
    iceConnectionState: RTCIceConnectionState;
    signalingState: RTCSignalingState;
    localDescription: RTCSessionDescription | null;
    remoteDescription: RTCSessionDescription | null;
  } = {
    connectionState: "new",
    iceConnectionState: "new",
    signalingState: "stable",
    localDescription: null,
    remoteDescription: null,
  };
  let descriptionSequence = 0;
  const peer = {
    get connectionState() { return state.connectionState; },
    get signalingState() { return state.signalingState; },
    get localDescription() { return state.localDescription; },
    get remoteDescription() { return state.remoteDescription; },
    async createOffer() {
      descriptionSequence += 1;
      return { type: "offer", sdp: `mock-offer-${descriptionSequence}` } as RTCSessionDescription;
    },
    async createAnswer() {
      descriptionSequence += 1;
      return { type: "answer", sdp: `mock-answer-${descriptionSequence}` } as RTCSessionDescription;
    },
    async setLocalDescription(description?: RTCSessionDescriptionInit) {
      if (!description) throw new Error("A description is required by the mock peer.");
      if (description.type === "rollback") {
        if (state.signalingState !== "have-local-offer") throw new Error("Rollback requires a local offer.");
        state.localDescription = null;
        state.signalingState = "stable";
        return;
      }
      if (description.type === "offer" && state.signalingState === "stable") {
        state.localDescription = description as RTCSessionDescription;
        state.signalingState = "have-local-offer";
        return;
      }
      if (description.type === "answer" && state.signalingState === "have-remote-offer") {
        state.localDescription = description as RTCSessionDescription;
        state.signalingState = "stable";
        return;
      }
      throw new Error(`Cannot set a local ${description.type} in ${state.signalingState}.`);
    },
    async setRemoteDescription(description: RTCSessionDescriptionInit) {
      if (description.type === "offer" && state.signalingState === "stable") {
        state.remoteDescription = description as RTCSessionDescription;
        state.signalingState = "have-remote-offer";
        return;
      }
      if (description.type === "answer" && state.signalingState === "have-local-offer") {
        state.remoteDescription = description as RTCSessionDescription;
        state.signalingState = "stable";
        return;
      }
      throw new Error(`Cannot set a remote ${description.type} in ${state.signalingState}.`);
    },
    close() {
      state.connectionState = "closed";
      state.signalingState = "closed";
    },
  } as unknown as RTCPeerConnection;
  return { peer, state };
}

type MockSignalResponse = {
  statusCode: number;
  payload: unknown;
  status: (statusCode: number) => MockSignalResponse;
  json: (payload: unknown) => MockSignalResponse;
};

async function postSignalThroughController(
  userId: string | undefined,
  roomId: string,
  toUserId: string,
  kind: string,
  payload: unknown,
): Promise<MockSignalResponse> {
  const response: MockSignalResponse = {
    statusCode: 200,
    payload: undefined,
    status(statusCode) { this.statusCode = statusCode; return this; },
    json(body) { this.payload = body; return this; },
  };
  await postSignal({
    userId,
    params: { roomId },
    body: { toUserId, kind, payload },
  } as never, response as never);
  return response;
}

function takeSignal(inbox: Map<string, Signal[]>, userId: string, kind: string): Signal {
  const messages = inbox.get(userId) ?? [];
  const index = messages.findIndex((signal) => signal.kind === kind);
  if (index < 0) throw new Error(`No ${kind} signal was relayed to ${userId}.`);
  return messages.splice(index, 1)[0];
}

describe("P2P offer and incoming-answer retries", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockedPrisma.user.findUnique.mockClear();
  });
  afterEach(() => {
    onCallSignal(null);
    vi.useRealTimers();
  });

  it("executes at most two initial offer retries at the role-specific delay", async () => {
    const { peer } = makePeer();
    const peers = new Map([["remote", peer]]);
    const retryCounts = new Map<string, number>();
    const failedPeers = new Set<string>();
    const sendOffer = vi.fn().mockResolvedValue(false);
    const onFailure = vi.fn();
    const retry = createInitialOfferRetryController({
      retryCounts,
      failedPeers,
      maxRetries: MAX_INITIAL_OFFER_RETRIES,
      getPeer: (id) => peers.get(id),
      canRetry: () => true,
      sendOffer,
      onFailure,
    });

    expect(getInitialOfferRetryDelayMs("a", "remote")).toBe(2_500);
    expect(getInitialOfferRetryDelayMs("z", "remote")).toBe(6_000);
    retry.schedule("remote", peer, "z");
    await vi.advanceTimersByTimeAsync(5_999);
    expect(sendOffer).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(sendOffer).toHaveBeenCalledTimes(1);
    expect(retry.getAttempts("remote")).toBe(1);
    expect(onFailure).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(6_000);
    expect(sendOffer).toHaveBeenCalledTimes(2);
    expect(retry.getAttempts("remote")).toBe(MAX_INITIAL_OFFER_RETRIES);
    expect(failedPeers.has("remote")).toBe(true);
    expect(onFailure).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(sendOffer).toHaveBeenCalledTimes(2);
    retry.clearAll();
  });

  it("cancels a pending initial retry when the peer leaves or is replaced", async () => {
    const { peer } = makePeer();
    const peers = new Map([["remote", peer]]);
    const retryCounts = new Map<string, number>();
    const failedPeers = new Set<string>();
    const sendOffer = vi.fn().mockResolvedValue(false);
    const retry = createInitialOfferRetryController({
      retryCounts,
      failedPeers,
      getPeer: (id) => peers.get(id),
      canRetry: () => true,
      sendOffer,
      onFailure: vi.fn(),
    });

    retry.schedule("remote", peer, "z");
    expect(retry.isScheduled("remote")).toBe(true);
    peers.delete("remote");
    retry.clearPeer("remote");
    await vi.advanceTimersByTimeAsync(10_000);

    expect(sendOffer).not.toHaveBeenCalled();
    expect(retry.getAttempts("remote")).toBe(0);
    expect(retry.isScheduled("remote")).toBe(false);
  });

  it("resets retry counts after the page records a successful reconnection", async () => {
    const first = makePeer();
    let activePeer = first.peer;
    const retryCounts = new Map<string, number>();
    const failedPeers = new Set<string>();
    const sendOffer = vi.fn().mockResolvedValue(true);
    const retry = createInitialOfferRetryController({
      retryCounts,
      failedPeers,
      getPeer: () => activePeer,
      canRetry: () => true,
      sendOffer,
      onFailure: vi.fn(),
    });

    retry.schedule("remote", first.peer, "a");
    await vi.advanceTimersByTimeAsync(2_500);
    expect(retry.getAttempts("remote")).toBe(1);
    first.state.signalingState = "have-local-offer";
    retry.clearPeer("remote");
    expect(retry.getAttempts("remote")).toBe(0);

    const reconnected = makePeer();
    activePeer = reconnected.peer;
    retry.schedule("remote", reconnected.peer, "a");
    await vi.advanceTimersByTimeAsync(2_500);
    expect(sendOffer).toHaveBeenCalledTimes(2);
    expect(retry.getAttempts("remote")).toBe(1);
    retry.clearAll();
  });

  it("retries the same answer sequentially after a transient signaling failure", async () => {
    const { peer, state } = makePeer();
    const answerSdp = "answer-sdp";
    state.signalingState = "stable";
    state.localDescription = { type: "answer", sdp: answerSdp } as RTCSessionDescription;
    const controller = new AbortController();
    let activeSends = 0;
    let maxActiveSends = 0;
    const sendAnswer = vi.fn(async () => {
      activeSends += 1;
      maxActiveSends = Math.max(maxActiveSends, activeSends);
      try {
        if (sendAnswer.mock.calls.length === 1) throw new Error("temporary signaling failure");
      } finally {
        activeSends -= 1;
      }
    });
    const canSend = () => peer.signalingState === "stable" && peer.localDescription?.sdp === answerSdp;
    const result = sendIncomingAnswerWithRetry(sendAnswer, canSend, controller.signal);

    expect(sendAnswer).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(250);
    await expect(result).resolves.toBe("sent");
    expect(sendAnswer).toHaveBeenCalledTimes(2);
    expect(maxActiveSends).toBe(1);
    expect(isInitialNegotiationUnstarted(peer)).toBe(false);
  });

  it("bounds failed answer sends and stops retrying when the peer is closed", async () => {
    const { peer, state } = makePeer();
    state.localDescription = { type: "answer", sdp: "answer-sdp" } as RTCSessionDescription;
    const controller = new AbortController();
    const sendAnswer = vi.fn().mockRejectedValue(new Error("signaling unavailable"));
    const canSend = () => peer.connectionState !== "closed" && peer.signalingState === "stable";
    const result = sendIncomingAnswerWithRetry(sendAnswer, canSend, controller.signal);

    expect(sendAnswer).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(250);
    expect(sendAnswer).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(750);
    await expect(result).resolves.toBe("failed");
    expect(sendAnswer).toHaveBeenCalledTimes(3);

    const abortController = new AbortController();
    const abortedSend = vi.fn().mockRejectedValue(new Error("offline"));
    const abortedResult = sendIncomingAnswerWithRetry(abortedSend, canSend, abortController.signal);
    expect(abortedSend).toHaveBeenCalledTimes(1);
    state.connectionState = "closed";
    abortController.abort();
    await expect(abortedResult).resolves.toBe("cancelled");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(abortedSend).toHaveBeenCalledTimes(1);
  });

  it("reports legacy reset support only from an unversioned negotiation and discards queued work", async () => {
    const discardDeferredWork = vi.fn();
    const requestReset = vi.fn(() => "reset-12345678");
    const answerResult = await sendIncomingAnswerWithRecovery({
      sendAnswer: vi.fn().mockRejectedValue(new Error("offline")),
      canSend: () => true,
      signal: new AbortController().signal,
      retryDelaysMs: [],
      context: null,
      resetSupport: "unsupported",
      requestReset,
      discardDeferredWork,
    });

    expect(answerResult).toEqual({ answer: "failed", recovery: "unsupported" });
    expect(requestReset).not.toHaveBeenCalled();
    expect(discardDeferredWork).toHaveBeenCalledTimes(1);
    expect(getNegotiationRecoveryFailureMessage("unsupported")).toContain("does not advertise coordinated reset support");
    expect(getNegotiationRecoveryFailureMessage("unknown")).toContain("does not necessarily mean the other app is outdated");
    expect(supportsNegotiationReset({ type: "offer", negotiationResetVersion: 1 })).toBe(true);
    expect(supportsNegotiationReset({ type: "offer", roomId: "ROOM", negotiationId: "offer-context-0001" })).toBe(false);

    const supportedWithoutContext = await sendIncomingAnswerWithRecovery({
      sendAnswer: vi.fn().mockRejectedValue(new Error("offline")),
      canSend: () => true,
      signal: new AbortController().signal,
      retryDelaysMs: [],
      context: null,
      resetSupport: "supported",
      requestReset,
      discardDeferredWork,
    });
    expect(supportedWithoutContext).toEqual({ answer: "failed", recovery: "unavailable" });
    expect(requestReset).not.toHaveBeenCalled();
  });

  it("sends a compatible encrypted chat notice only while the room and peer remain current", async () => {
    let current = true;
    const send = vi.fn().mockResolvedValue(undefined);
    const result = await sendRecoveryNoticeOverChat({
      text: "Please update Vidora, then rejoin.",
      encryptionKey: "meeting-key",
      canSend: () => current,
      encrypt: async (text, key) => `enc:v1:${key}:${text}`,
      send,
    });
    expect(result).toBe(true);
    expect(send).toHaveBeenCalledWith("enc:v1:meeting-key:Please update Vidora, then rejoin.");

    current = false;
    expect(await sendRecoveryNoticeOverChat({
      text: "stale notice",
      encryptionKey: "meeting-key",
      canSend: () => current,
      encrypt: vi.fn(async (text) => text),
      send,
    })).toBe(false);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("relays answer failure recovery through authenticated backend handlers and completes a fresh impolite-glare exchange", async () => {
    const offererId = "z-offerer";
    const answererId = "a-answerer";
    const room = await createMeeting(offererId, { type: "ONE_TO_ONE" });
    await joinMeeting(answererId, room.id);
    const roomId = room.id;
    const participantIds = new Set([offererId, answererId]);
    const inbox = new Map<string, Signal[]>([[offererId, []], [answererId, []]]);
    const relayedResetPhases: string[] = [];
    onCallSignal((emittedRoomId, signal) => {
      if (emittedRoomId !== roomId) return;
      if (signal.kind === "NEGOTIATION_RESET") {
        relayedResetPhases.push((signal.payload as { phase?: string }).phase ?? "missing");
      }
      inbox.get(signal.toUserId)?.push(signal);
    });

    const unauthenticated = await postSignalThroughController(undefined, roomId, answererId, "NEGOTIATION_RESET", {
      version: 1, phase: "request", roomId, negotiationId: "auth-check-0001", recoveryId: "auth-check-reset-0001",
    });
    expect(unauthenticated.statusCode).toBe(401);
    const unauthorized = await postSignalThroughController("not-a-participant", roomId, answererId, "NEGOTIATION_RESET", {
      version: 1, phase: "request", roomId, negotiationId: "auth-check-0001", recoveryId: "auth-check-reset-0001",
    });
    expect(unauthorized.statusCode).toBe(403);
    const wrongRoom = await postSignalThroughController(offererId, roomId, answererId, "NEGOTIATION_RESET", {
      version: 1, phase: "request", roomId: "OTHER-ROOM", negotiationId: "auth-check-0001", recoveryId: "auth-check-reset-0001",
    });
    expect(wrongRoom.statusCode).toBe(400);

    const postSignalOk = async (senderId: string, targetId: string, kind: string, payload: unknown) => {
      const response = await postSignalThroughController(senderId, roomId, targetId, kind, payload);
      if (response.statusCode !== 200) {
        const failure = response.payload as { message?: string };
        throw new Error(failure.message ?? `Signal failed with status ${response.statusCode}.`);
      }
      return response;
    };
    const peerMaps = new Map<string, Map<string, RTCPeerConnection>>([
      [offererId, new Map()],
      [answererId, new Map()],
    ]);
    const localContexts = new Map<string, WeakMap<RTCPeerConnection, { roomId: string; negotiationId: string }>>([
      [offererId, new WeakMap()],
      [answererId, new WeakMap()],
    ]);
    const remoteContexts = new Map<string, WeakMap<RTCPeerConnection, { roomId: string; negotiationId: string }>>([
      [offererId, new WeakMap()],
      [answererId, new WeakMap()],
    ]);
    const candidateQueues = new Map<string, Map<string, RTCIceCandidateInit[]>>([
      [offererId, new Map([[answererId, [{ candidate: "stale-offerer-candidate" }]]])],
      [answererId, new Map([[offererId, [{ candidate: "stale-answerer-candidate" }]]])],
    ]);
    const resetControllers = new Map<string, ReturnType<typeof createNegotiationResetController>>();
    const resetCounts = new Map<string, number>([[offererId, 0], [answererId, 0]]);
    const readyUsers = new Set<string>();
    let releaseResetDelivery!: () => void;
    const resetDeliveryGate = new Promise<void>((resolve) => { releaseResetDelivery = resolve; });

    const sendResetThroughBackend = (senderId: string) => async (targetId: string, payload: { version: 1; phase: "request" | "ack"; roomId: string; negotiationId: string; recoveryId: string }) => {
      await resetDeliveryGate;
      await postSignalOk(senderId, targetId, "NEGOTIATION_RESET", payload);
      const relayed = takeSignal(inbox, targetId, "NEGOTIATION_RESET");
      const receiver = resetControllers.get(targetId);
      if (!receiver) throw new Error(`No reset handler is installed for ${targetId}.`);
      receiver.handleMessage(relayed.fromUserId, relayed.payload);
    };

    const createPeerFor = (localId: string, remoteId: string) => {
      const peer = makePeer().peer;
      peerMaps.get(localId)!.set(remoteId, peer);
      return peer;
    };

    const makeResetController = (localId: string, remoteId: string) => createNegotiationResetController({
      getRoomId: () => roomId,
      getPeer: (id) => peerMaps.get(localId)?.get(id),
      getLocalOfferContext: (peer) => localContexts.get(localId)!.get(peer),
      getRemoteOfferContext: (peer) => remoteContexts.get(localId)!.get(peer),
      canRecover: (id, peer) => participantIds.has(id) && peerMaps.get(localId)?.get(id) === peer,
      sendSignal: sendResetThroughBackend(localId),
      onPeerReset: (id, peer, payload) => {
        if (peerMaps.get(localId)?.get(id) !== peer) return;
        resetCounts.set(localId, resetCounts.get(localId)! + 1);
        clearPeerNegotiationWork(id, peer, {
          pendingCandidates: candidateQueues.get(localId)!,
          negotiationReset: resetControllers.get(localId),
        }, payload.recoveryId);
        peer.close();
        peerMaps.get(localId)!.delete(id);
        localContexts.get(localId)!.delete(peer);
        remoteContexts.get(localId)!.delete(peer);
      },
      onPeerReady: (id, currentRoomId) => {
        if (currentRoomId !== roomId || !participantIds.has(id)) return;
        if (!peerMaps.get(localId)!.has(id)) createPeerFor(localId, id);
        readyUsers.add(localId);
      },
      onFailure: vi.fn(),
      retryDelaysMs: [25, 50],
      createRecoveryId: () => "recovery-integration-0001",
    });

    const offererPeer = createPeerFor(offererId, answererId);
    const answererPeer = createPeerFor(answererId, offererId);
    const initialContext = { roomId, negotiationId: "initial-offer-integration-0001" };
    localContexts.get(offererId)!.set(offererPeer, initialContext);
    const offerSent = await createAndSendOffer(offererPeer, async (description) => {
      await postSignalOk(offererId, answererId, "OFFER", {
        type: description.type,
        sdp: description.sdp,
        negotiationResetVersion: 1,
        ...initialContext,
      });
    });
    expect(offerSent).toBe(true);

    const deliveredOffer = takeSignal(inbox, answererId, "OFFER");
    const parsedInitialOffer = parsePeerNegotiationDescription(deliveredOffer.payload, roomId, "offer");
    expect(parsedInitialOffer?.context).toEqual(initialContext);
    await answererPeer.setRemoteDescription(parsedInitialOffer!.description);
    remoteContexts.get(answererId)!.set(answererPeer, initialContext);
    const initialAnswer = await answererPeer.createAnswer();
    await answererPeer.setLocalDescription(initialAnswer);
    expect(answererPeer.signalingState).toBe("stable");
    expect(offererPeer.signalingState).toBe("have-local-offer");

    const answererController = makeResetController(answererId, offererId);
    const offererController = makeResetController(offererId, answererId);
    resetControllers.set(answererId, answererController);
    resetControllers.set(offererId, offererController);
    const sendAnswer = vi.fn().mockRejectedValue(new Error("answer delivery failed"));
    const answerRecovery = sendIncomingAnswerWithRecovery({
      sendAnswer,
      canSend: () => answererPeer.signalingState === "stable" && answererPeer.localDescription?.type === "answer",
      signal: new AbortController().signal,
      retryDelaysMs: [250, 750],
      context: initialContext,
      requestReset: (context) => answererController.requestReset(offererId, answererPeer, context.roomId, context.negotiationId),
      discardDeferredWork: vi.fn(),
    });
    expect(sendAnswer).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(250);
    expect(sendAnswer).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(750);
    await expect(answerRecovery).resolves.toMatchObject({ answer: "failed", recovery: "requested" });
    expect(sendAnswer).toHaveBeenCalledTimes(3);
    expect(offererPeer.signalingState).toBe("have-local-offer");

    releaseResetDelivery();
    await vi.advanceTimersByTimeAsync(0);
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
    expect(relayedResetPhases).toEqual(["request", "ack"]);
    expect(resetCounts.get(offererId)).toBe(1);
    expect(resetCounts.get(answererId)).toBe(1);
    expect(offererPeer.connectionState).toBe("closed");
    expect(answererPeer.connectionState).toBe("closed");
    expect(candidateQueues.get(offererId)!.has(answererId)).toBe(false);
    expect(candidateQueues.get(answererId)!.has(offererId)).toBe(false);
    expect(readyUsers).toEqual(new Set([offererId, answererId]));

    const freshOffererPeer = peerMaps.get(offererId)!.get(answererId)!;
    const freshAnswererPeer = peerMaps.get(answererId)!.get(offererId)!;
    const freshOffererContext = { roomId, negotiationId: createPeerNegotiationId() };
    const freshAnswererContext = { roomId, negotiationId: createPeerNegotiationId() };
    localContexts.get(offererId)!.set(freshOffererPeer, freshOffererContext);
    localContexts.get(answererId)!.set(freshAnswererPeer, freshAnswererContext);
    expect(await createAndSendOffer(freshOffererPeer, async (description) => {
      await postSignalOk(offererId, answererId, "OFFER", { type: description.type, sdp: description.sdp, negotiationResetVersion: 1, ...freshOffererContext });
    })).toBe(true);
    expect(await createAndSendOffer(freshAnswererPeer, async (description) => {
      await postSignalOk(answererId, offererId, "OFFER", { type: description.type, sdp: description.sdp, negotiationResetVersion: 1, ...freshAnswererContext });
    })).toBe(true);

    const offerToPolitePeer = takeSignal(inbox, answererId, "OFFER");
    const parsedOfferToPolite = parsePeerNegotiationDescription(offerToPolitePeer.payload, roomId, "offer");
    expect(shouldAcceptIncomingOffer(freshAnswererPeer, answererId < offererId)).toBe("rollback");
    await freshAnswererPeer.setLocalDescription({ type: "rollback" });
    localContexts.get(answererId)!.delete(freshAnswererPeer);
    await freshAnswererPeer.setRemoteDescription(parsedOfferToPolite!.description);
    remoteContexts.get(answererId)!.set(freshAnswererPeer, parsedOfferToPolite!.context!);
    const finalAnswer = await freshAnswererPeer.createAnswer();
    await freshAnswererPeer.setLocalDescription(finalAnswer);
    await postSignalOk(answererId, offererId, "ANSWER", {
      type: finalAnswer.type,
      sdp: finalAnswer.sdp,
      negotiationResetVersion: 1,
      ...parsedOfferToPolite!.context,
    });

    const collidingOfferToImpolite = takeSignal(inbox, offererId, "OFFER");
    expect(parsePeerNegotiationDescription(collidingOfferToImpolite.payload, roomId, "offer")?.context).toEqual(freshAnswererContext);
    expect(shouldAcceptIncomingOffer(freshOffererPeer, offererId < answererId)).toBe("ignore");
    expect(freshOffererPeer.signalingState).toBe("have-local-offer");

    const relayedAnswer = takeSignal(inbox, offererId, "ANSWER");
    const parsedFinalAnswer = parsePeerNegotiationDescription(relayedAnswer.payload, roomId, "answer");
    expect(parsedFinalAnswer?.context).toEqual(freshOffererContext);
    expect(localContexts.get(offererId)!.get(freshOffererPeer)).toEqual(freshOffererContext);
    await freshOffererPeer.setRemoteDescription(parsedFinalAnswer!.description);
    expect(freshAnswererPeer.signalingState).toBe("stable");
    expect(freshOffererPeer.signalingState).toBe("stable");

    const legacyNotice = getNegotiationRecoveryFailureMessage("unsupported");
    const chatNoticeSent = await sendRecoveryNoticeOverChat({
      text: legacyNotice,
      encryptionKey: "test-meeting-key",
      canSend: () => participantIds.has(offererId),
      encrypt: async () => `enc:v1:${"A".repeat(64)}`,
      send: async (encryptedText) => {
        const response = await postSignalThroughController(answererId, roomId, "ALL", "CHAT", { text: encryptedText });
        if (response.statusCode !== 200) throw new Error("Compatible recovery notice could not be relayed.");
      },
    });
    expect(chatNoticeSent).toBe(true);
    const compatibleChat = takeSignal(inbox, offererId, "CHAT");
    expect(compatibleChat.fromUserId).toBe(answererId);
    expect((compatibleChat.payload as { text: string }).text).toMatch(/^enc:v1:/u);

    answererController.clearAll();
    offererController.clearAll();
  });

  it("ignores reset messages for an older room or negotiation context", async () => {
    const roomId = "ROOM-CURRENT";
    const { peer, state } = makePeer();
    state.localDescription = { type: "offer", sdp: "new-offer" } as RTCSessionDescription;
    state.signalingState = "have-local-offer";
    const peers = new Map([["remote", peer]]);
    const closePeer = vi.fn();
    const sendSignal = vi.fn().mockResolvedValue(undefined);
    const controller = createNegotiationResetController({
      getRoomId: () => roomId,
      getPeer: (id) => peers.get(id),
      getLocalOfferContext: () => ({ roomId, negotiationId: "new-negotiation-0002" }),
      getRemoteOfferContext: () => undefined,
      canRecover: () => true,
      sendSignal,
      onPeerReset: closePeer,
      onPeerReady: vi.fn(),
      onFailure: vi.fn(),
    });

    expect(controller.handleMessage("remote", {
      version: 1, phase: "request", roomId, negotiationId: "old-negotiation-0001", recoveryId: "stale-recovery-0001",
    })).toBe("ignored");
    expect(controller.handleMessage("remote", {
      version: 1, phase: "request", roomId: "ROOM-OLD", negotiationId: "new-negotiation-0002", recoveryId: "stale-recovery-0002",
    })).toBe("ignored");
    expect(closePeer).not.toHaveBeenCalled();
    expect(sendSignal).not.toHaveBeenCalled();
    controller.clearAll();

    const answerPeer = makePeer();
    answerPeer.state.localDescription = { type: "answer", sdp: "answer" } as RTCSessionDescription;
    answerPeer.state.remoteDescription = { type: "offer", sdp: "offer" } as RTCSessionDescription;
    const answerPeers = new Map([["remote", answerPeer.peer]]);
    const remoteContexts = new WeakMap<RTCPeerConnection, { roomId: string; negotiationId: string }>();
    remoteContexts.set(answerPeer.peer, { roomId, negotiationId: "negotiation-context-0003" });
    const reset = vi.fn();
    const requester = createNegotiationResetController({
      getRoomId: () => roomId,
      getPeer: (id) => answerPeers.get(id),
      getLocalOfferContext: () => undefined,
      getRemoteOfferContext: (candidate) => remoteContexts.get(candidate),
      canRecover: (id, candidate) => answerPeers.get(id) === candidate,
      sendSignal: vi.fn().mockResolvedValue(undefined),
      onPeerReset: reset,
      onPeerReady: vi.fn(),
      onFailure: vi.fn(),
      createRecoveryId: () => "stale-ack-recovery-0001",
    });
    requester.requestReset("remote", answerPeer.peer, roomId, "negotiation-context-0003");
    await vi.advanceTimersByTimeAsync(0);
    answerPeers.set("remote", makePeer().peer);
    expect(requester.handleMessage("remote", {
      version: 1,
      phase: "ack",
      roomId,
      negotiationId: "negotiation-context-0003",
      recoveryId: "stale-ack-recovery-0001",
    })).toBe("ignored");
    expect(reset).not.toHaveBeenCalled();
    requester.cancelPeer("remote");
    requester.clearAll();
  });

  it("applies duplicate reset messages once and cancels pending recovery when a peer closes", async () => {
    const roomId = "ROOM-DUPLICATES";
    const oldPeer = makePeer();
    oldPeer.state.localDescription = { type: "offer", sdp: "offer-for-reset" } as RTCSessionDescription;
    oldPeer.state.signalingState = "have-local-offer";
    const peers = new Map([["remote", oldPeer.peer]]);
    const closePeer = vi.fn((_id: string, peer: RTCPeerConnection) => {
      if (peers.get("remote") === peer) peers.delete("remote");
      oldPeer.state.connectionState = "closed";
    });
    const receiver = createNegotiationResetController({
      getRoomId: () => roomId,
      getPeer: (id) => peers.get(id),
      getLocalOfferContext: () => ({ roomId, negotiationId: "offer-duplicate-0001" }),
      getRemoteOfferContext: () => undefined,
      canRecover: (id, peer) => peers.get(id) === peer,
      sendSignal: vi.fn().mockResolvedValue(undefined),
      onPeerReset: closePeer,
      onPeerReady: vi.fn(),
      onFailure: vi.fn(),
    });
    const request = {
      version: 1, phase: "request", roomId, negotiationId: "offer-duplicate-0001", recoveryId: "recovery-duplicate-0001",
    } as const;
    expect(receiver.handleMessage("remote", request)).toBe("reset");
    expect(receiver.handleMessage("remote", request)).toBe("duplicate");
    expect(closePeer).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(0);
    receiver.clearAll();

    const answerPeer = makePeer();
    answerPeer.state.localDescription = { type: "answer", sdp: "pending-answer" } as RTCSessionDescription;
    answerPeer.state.remoteDescription = { type: "offer", sdp: "pending-offer" } as RTCSessionDescription;
    const answerPeers = new Map([["remote", answerPeer.peer]]);
    const remoteContexts = new WeakMap<RTCPeerConnection, { roomId: string; negotiationId: string }>();
    remoteContexts.set(answerPeer.peer, { roomId, negotiationId: "offer-pending-0001" });
    const sendReset = vi.fn().mockResolvedValue(undefined);
    const requester = createNegotiationResetController({
      getRoomId: () => roomId,
      getPeer: (id) => answerPeers.get(id),
      getLocalOfferContext: () => undefined,
      getRemoteOfferContext: (peer) => remoteContexts.get(peer),
      canRecover: (id, peer) => answerPeers.get(id) === peer,
      sendSignal: sendReset,
      onPeerReset: vi.fn(),
      onPeerReady: vi.fn(),
      onFailure: vi.fn(),
      retryDelaysMs: [100, 200],
      createRecoveryId: () => "recovery-cancel-0001",
    });
    requester.requestReset("remote", answerPeer.peer, roomId, "offer-pending-0001");
    await vi.advanceTimersByTimeAsync(0);
    expect(sendReset).toHaveBeenCalledTimes(1);
    requester.cancelPeer("remote");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(sendReset).toHaveBeenCalledTimes(1);
    expect(requester.getPendingRecoveryId("remote")).toBeNull();
    requester.clearAll();
  });

  it("bounds reset requests and can complete when a matching acknowledgement arrives late", async () => {
    const roomId = "ROOM-BOUNDED-RESET";
    const { peer, state } = makePeer();
    state.localDescription = { type: "answer", sdp: "answer" } as RTCSessionDescription;
    state.remoteDescription = { type: "offer", sdp: "offer" } as RTCSessionDescription;
    const peers = new Map([["remote", peer]]);
    const remoteContexts = new WeakMap<RTCPeerConnection, { roomId: string; negotiationId: string }>();
    remoteContexts.set(peer, { roomId, negotiationId: "offer-bounded-0001" });
    const sendSignal = vi.fn().mockResolvedValue(undefined);
    const onFailure = vi.fn();
    const onPeerReset = vi.fn();
    const controller = createNegotiationResetController({
      getRoomId: () => roomId,
      getPeer: (id) => peers.get(id),
      getLocalOfferContext: () => undefined,
      getRemoteOfferContext: (candidate) => remoteContexts.get(candidate),
      canRecover: (id, candidate) => peers.get(id) === candidate,
      sendSignal,
      onPeerReset,
      onPeerReady: vi.fn(),
      onFailure,
      retryDelaysMs: [10, 20],
      createRecoveryId: () => "recovery-bounded-0001",
    });

    controller.requestReset("remote", peer, roomId, "offer-bounded-0001");
    await vi.advanceTimersByTimeAsync(50);
    expect(sendSignal).toHaveBeenCalledTimes(3);
    expect(onFailure).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sendSignal).toHaveBeenCalledTimes(3);
    expect(controller.getPendingRecoveryId("remote")).toBe("recovery-bounded-0001");

    expect(controller.handleMessage("remote", {
      version: 1,
      phase: "ack",
      roomId,
      negotiationId: "offer-bounded-0001",
      recoveryId: "recovery-bounded-0001",
    })).toBe("acknowledged");
    expect(onPeerReset).toHaveBeenCalledTimes(1);
    expect(controller.getPendingRecoveryId("remote")).toBeNull();
    controller.clearAll();
  });

  it("clears queued candidates, offers, initial retries, and ICE recovery timers with a peer", async () => {
    const { peer, state } = makePeer();
    state.connectionState = "new";
    const peers = new Map([["remote", peer]]);
    const pendingCandidates = new Map([["remote", [{ candidate: "stale-candidate" } as RTCIceCandidateInit]]]);
    let canFlushOffer = false;
    const offerSender = vi.fn().mockResolvedValue(true);
    const offerCoordinator = createPeerOfferCoordinator(offerSender, () => canFlushOffer);
    await offerCoordinator.send(peer, "remote");

    const retryCounts = new Map<string, number>();
    const failedPeers = new Set<string>();
    const initialRetrySender = vi.fn().mockResolvedValue(false);
    const initialRetries = createInitialOfferRetryController({
      retryCounts,
      failedPeers,
      getPeer: (id) => peers.get(id),
      canRetry: () => true,
      sendOffer: initialRetrySender,
      onFailure: vi.fn(),
    });
    initialRetries.schedule("remote", peer, "z");
    expect(initialRetries.isScheduled("remote")).toBe(true);

    let finishRefresh!: () => void;
    const iceOffer = vi.fn().mockResolvedValue(true);
    const peerRecovery = createPeerRecoveryController({
      getPeer: (id) => peers.get(id),
      refreshIceConfig: () => new Promise<void>((resolve) => { finishRefresh = resolve; }),
      sendOffer: vi.fn().mockResolvedValue(undefined),
      createAndSendOffer: iceOffer,
      onConnectionStateChange: vi.fn(),
      onRemoteStreamCleared: vi.fn(),
      onNotice: vi.fn(),
      onFailure: vi.fn(),
    });
    state.connectionState = "disconnected";
    state.iceConnectionState = "disconnected";
    peerRecovery.attemptIceRestart("remote", peer);
    expect(peerRecovery.getAttempts("remote")).toBe(1);

    clearPeerNegotiationWork("remote", peer, {
      pendingCandidates,
      offerCoordinator,
      initialOfferRetries: initialRetries,
      peerRecovery,
    });
    peers.delete("remote");
    state.connectionState = "closed";
    state.iceConnectionState = "closed";
    canFlushOffer = true;
    offerCoordinator.flush(peer);
    await vi.advanceTimersByTimeAsync(10_000);
    finishRefresh();
    await Promise.resolve();
    await Promise.resolve();

    expect(pendingCandidates.has("remote")).toBe(false);
    expect(offerSender).not.toHaveBeenCalled();
    expect(initialRetrySender).not.toHaveBeenCalled();
    expect(iceOffer).not.toHaveBeenCalled();
    expect(peerRecovery.getAttempts("remote")).toBe(0);
    initialRetries.clearAll();
    peerRecovery.clearAll();
  });
});
