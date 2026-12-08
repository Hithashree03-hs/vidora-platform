import { afterEach, describe, expect, it, vi } from "vitest";

const hookHarness = vi.hoisted(() => {
  type HookSlot = {
    kind: "ref" | "state" | "callback" | "effect";
    value?: unknown;
    deps?: readonly unknown[];
    callback?: () => void | (() => void);
    cleanup?: () => void;
    pending?: boolean;
  };

  const slots: HookSlot[] = [];
  let cursor = 0;
  let stateChanged = false;

  const depsMatch = (left: readonly unknown[] | undefined, right: readonly unknown[] | undefined) =>
    Boolean(left && right && left.length === right.length && left.every((value, index) => Object.is(value, right[index])));

  const next = () => cursor++;

  return {
    beginRender() {
      cursor = 0;
      stateChanged = false;
    },
    consumeStateChanged() {
      const changed = stateChanged;
      stateChanged = false;
      return changed;
    },
    flushEffects() {
      for (const slot of slots) {
        if (slot?.kind === "effect" && slot.pending) {
          slot.pending = false;
          slot.cleanup?.();
          slot.cleanup = undefined;
          const cleanup = slot.callback?.();
          if (typeof cleanup === "function") {
            slot.cleanup = cleanup;
          }
        }
      }
    },
    reset() {
      for (const slot of slots) {
        if (slot?.kind === "effect") {
          slot.cleanup?.();
        }
      }
      cursor = 0;
      stateChanged = false;
      slots.length = 0;
    },
    useRef<T>(initialValue: T) {
      const index = next();
      if (slots[index]?.kind !== "ref") {
        slots[index] = { kind: "ref", value: { current: initialValue } };
      }
      return slots[index].value as { current: T };
    },
    useState<T>(initialValue: T | (() => T)) {
      const index = next();
      if (slots[index]?.kind !== "state") {
        slots[index] = {
          kind: "state",
          value: typeof initialValue === "function" ? (initialValue as () => T)() : initialValue,
        };
      }
      const slot = slots[index];
      return [
        slot.value as T,
        (nextValue: T | ((value: T) => T)) => {
          const resolved = typeof nextValue === "function"
            ? (nextValue as (value: T) => T)(slot.value as T)
            : nextValue;
          if (!Object.is(slot.value, resolved)) {
            slot.value = resolved;
            stateChanged = true;
          }
        },
      ] as const;
    },
    useCallback<T extends (...args: never[]) => unknown>(callback: T, deps: readonly unknown[]) {
      const index = next();
      const current = slots[index];
      if (current?.kind === "callback" && depsMatch(current.deps, deps)) {
        return current.value as T;
      }
      slots[index] = { kind: "callback", value: callback, deps };
      return callback;
    },
    useEffect(callback: () => void | (() => void), deps?: readonly unknown[]) {
      const index = next();
      const current = slots[index];
      const changed = current?.kind !== "effect" || deps === undefined || !depsMatch(current.deps, deps);
      slots[index] = {
        kind: "effect",
        callback,
        deps,
        cleanup: current?.cleanup,
        pending: changed,
      };
    },
  };
});

const apiMock = vi.hoisted(() => ({
  handler: vi.fn(),
}));

const livekitMock = vi.hoisted(() => ({
  instances: [] as Array<{
    connect: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
    isMicrophoneEnabled: ReturnType<typeof vi.fn>;
    setMicrophoneEnabled: ReturnType<typeof vi.fn>;
    isCameraEnabled: ReturnType<typeof vi.fn>;
    setCameraEnabled: ReturnType<typeof vi.fn>;
    setScreenShareEnabled: ReturnType<typeof vi.fn>;
    switchMicrophone: ReturnType<typeof vi.fn>;
    switchCamera: ReturnType<typeof vi.fn>;
    getActiveVideoTrack: ReturnType<typeof vi.fn>;
    getLocalMediaStream: ReturnType<typeof vi.fn>;
    getPreferredVideoDeviceId: ReturnType<typeof vi.fn>;
    getCameraVerification: ReturnType<typeof vi.fn>;
    getRoom: ReturnType<typeof vi.fn>;
  }>,
  micEnabled: false,
  camEnabled: false,
}));

vi.mock("./livekitCallClient", () => {
  const LiveKitCallSession = vi.fn(function () {
    const instance = {
      connect: vi.fn(async (_url: string, _token: string, opts?: { microphoneEnabled?: boolean; cameraEnabled?: boolean }) => {
        livekitMock.micEnabled = opts?.microphoneEnabled !== false;
        livekitMock.camEnabled = opts?.cameraEnabled !== false;
      }),
      disconnect: vi.fn(async () => {}),
      isMicrophoneEnabled: vi.fn(() => livekitMock.micEnabled),
      setMicrophoneEnabled: vi.fn(async (enabled: boolean) => {
        livekitMock.micEnabled = enabled;
        return true;
      }),
      isCameraEnabled: vi.fn(() => livekitMock.camEnabled),
      setCameraEnabled: vi.fn(async (enabled: boolean) => {
        livekitMock.camEnabled = enabled;
        return true;
      }),
      setScreenShareEnabled: vi.fn(async () => false),
      switchMicrophone: vi.fn(async () => true),
      switchCamera: vi.fn(async () => true),
      getActiveVideoTrack: vi.fn(() => null),
      getLocalMediaStream: vi.fn(() => null),
      getPreferredVideoDeviceId: vi.fn(() => undefined),
      getCameraVerification: vi.fn(() => "idle" as const),
      getRoom: vi.fn(() => ({ localParticipant: { setMicrophoneEnabled: vi.fn() } })),
    };
    livekitMock.instances.push(instance);
    return instance;
  });
  return { LiveKitCallSession };
});

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useRef: hookHarness.useRef,
    useState: hookHarness.useState,
    useCallback: hookHarness.useCallback,
    useEffect: hookHarness.useEffect,
  };
});

vi.mock("../services/api", () => ({
  API_BASE_URL: "https://api.vidora.test/api/v1",
  apiFetch: (...args: unknown[]) => apiMock.handler(...args),
  resolveApiWebSocketUrl: (path: string) => `wss://api.vidora.test${path}`,
}));

import CallsPage from "./CallsPage";
import { ParticipantVideoGrid, type GridParticipant } from "./ParticipantVideoGrid";
import { PreJoinPreview, type PreJoinSettings } from "./PreJoinPreview";
import { ACTIVE_MEETING_STORAGE_KEY } from "./callRecovery";

type MockTrack = MediaStreamTrack & {
  _listeners: Map<string, Set<EventListener>>;
  _triggerEnded: () => void;
  stop: ReturnType<typeof vi.fn>;
};

let trackSeq = 0;

function createMockTrack(options: {
  id?: string;
  kind?: "audio" | "video";
  deviceId?: string;
  label?: string;
  enabled?: boolean;
  readyState?: MediaStreamTrackState;
} = {}): MockTrack {
  trackSeq += 1;
  let readyState: MediaStreamTrackState = options.readyState ?? "live";
  let enabled = options.enabled ?? true;
  const listeners = new Map<string, Set<EventListener>>();

  const track = {
    id: options.id ?? `track-${trackSeq}`,
    kind: options.kind ?? "audio",
    label: options.label ?? "Mock Microphone",
    muted: false,
    get enabled() { return enabled; },
    set enabled(value: boolean) { enabled = value; },
    get readyState() { return readyState; },
    getSettings: () => (options.deviceId ? { deviceId: options.deviceId } : {}),
    getCapabilities: () => ({}),
    getConstraints: () => ({}),
    stop: vi.fn(() => {
      readyState = "ended";
    }),
    addEventListener: vi.fn((eventName: string, listener: EventListener) => {
      if (!listeners.has(eventName)) listeners.set(eventName, new Set());
      listeners.get(eventName)!.add(listener);
    }),
    removeEventListener: vi.fn((eventName: string, listener: EventListener) => {
      listeners.get(eventName)?.delete(listener);
    }),
    _listeners: listeners,
    _triggerEnded() {
      readyState = "ended";
      for (const listener of listeners.get("ended") ?? []) {
        listener(new Event("ended"));
      }
    },
  };
  return track as unknown as MockTrack;
}

class MockMediaStream {
  private readonly tracks: MediaStreamTrack[];

  constructor(tracks: MediaStreamTrack[] = []) {
    this.tracks = [...tracks];
  }

  getTracks() {
    return [...this.tracks];
  }

  getAudioTracks() {
    return this.tracks.filter((track) => track.kind === "audio");
  }

  getVideoTracks() {
    return this.tracks.filter((track) => track.kind === "video");
  }

  addTrack(track: MediaStreamTrack) {
    if (!this.tracks.includes(track)) this.tracks.push(track);
  }

  removeTrack(track: MediaStreamTrack) {
    const idx = this.tracks.indexOf(track);
    if (idx >= 0) this.tracks.splice(idx, 1);
  }

  addEventListener() {}
  removeEventListener() {}
}

type MockSender = RTCRtpSender & {
  track: MediaStreamTrack | null;
  transport?: { state: string };
  replaceTrack: ReturnType<typeof vi.fn>;
  _markReattached?: () => void;
};

type MockTransceiver = RTCRtpTransceiver & {
  mid: string | null;
  stopped?: boolean;
  _retiredViaRemove?: boolean;
  direction: RTCRtpTransceiverDirection;
  currentDirection: RTCRtpTransceiverDirection | null;
  sender: MockSender;
  receiver: { track: { kind: "audio" | "video" } };
  stop: ReturnType<typeof vi.fn>;
};

type MockPeerBehavior = {
  noAudioSender?: boolean;
  replaceError?: Error;
  silentNoOpReplace?: boolean;
  disallowStopAndRemove?: boolean;
  useRemoveTrackFallbackOnly?: boolean;
  recvOnlyAudioTransceiver?: boolean;
  noReuseRemovedSender?: boolean;
  onReplaceTrack?: (track: MediaStreamTrack | null, defaultImpl: () => Promise<void>) => Promise<void>;
};

type MockPeerInstance = RTCPeerConnection & {
  _senders: MockSender[];
  _transceivers: MockTransceiver[];
  _behavior: MockPeerBehavior;
  _remoteReceivedTracks: MediaStreamTrack[];
  _setStats: (reports: Array<Record<string, unknown>>) => void;
  _setStates: (next: { connectionState?: RTCPeerConnectionState; iceConnectionState?: RTCIceConnectionState; signalingState?: RTCSignalingState }) => void;
  addTrack: ReturnType<typeof vi.fn>;
  addTransceiver: ReturnType<typeof vi.fn>;
  removeTrack: ReturnType<typeof vi.fn>;
  createOffer: ReturnType<typeof vi.fn>;
  createAnswer: ReturnType<typeof vi.fn>;
  setLocalDescription: ReturnType<typeof vi.fn>;
  getStats: ReturnType<typeof vi.fn>;
};

function createMockPeerFactory(behaviors: MockPeerBehavior[] = []) {
  const createdPeers: MockPeerInstance[] = [];
  let behaviorIndex = 0;

  function makeSender(initialTrack: MediaStreamTrack | null, behavior: MockPeerBehavior): MockSender {
    let reattached = false;
    const sender: MockSender = {
      track: initialTrack,
      _markReattached() {
        reattached = true;
      },
      replaceTrack: vi.fn(async (nextTrack: MediaStreamTrack | null) => {
        const defaultImpl = async () => {
          if (nextTrack !== null && !reattached && behavior.replaceError) {
            throw behavior.replaceError;
          }
          if (!reattached && behavior.silentNoOpReplace) {
            return;
          }
          sender.track = nextTrack;
        };
        if (behavior.onReplaceTrack) {
          return behavior.onReplaceTrack(nextTrack, defaultImpl);
        }
        return defaultImpl();
      }),
    } as unknown as MockSender;
    return sender;
  }

  const MockRTCPeerConnection = vi.fn(function () {
    const behavior = behaviors[behaviorIndex] ?? {};
    behaviorIndex += 1;

    const senders: MockSender[] = [];
    const transceivers: MockTransceiver[] = [];
    const remoteReceivedTracks: MediaStreamTrack[] = [];
    let statsReports: Array<Record<string, unknown>> = [];
    let signalingState: RTCSignalingState = "stable";
    let connectionState: RTCPeerConnectionState = "connected";
    let iceConnectionState: RTCIceConnectionState = "connected";
    let localDescription: RTCSessionDescription | null = null;
    let remoteDescription: RTCSessionDescription | null = null;
    let midCounter = 0;

    if (behavior.recvOnlyAudioTransceiver) {
      const sender = makeSender(null, behavior);
      const transceiver: MockTransceiver = {
        mid: String(midCounter++),
        stopped: false,
        direction: "recvonly",
        currentDirection: "recvonly",
        sender,
        receiver: { track: { kind: "audio" } },
        stop: behavior.disallowStopAndRemove
          ? (undefined as unknown as ReturnType<typeof vi.fn>)
          : vi.fn(() => {
              transceiver.stopped = true;
              transceiver.direction = "stopped";
            }),
      } as unknown as MockTransceiver;
      senders.push(sender);
      transceivers.push(transceiver);
    }

    const peer: MockPeerInstance = {
      get signalingState() { return signalingState; },
      get connectionState() { return connectionState; },
      get iceConnectionState() { return iceConnectionState; },
      get localDescription() { return localDescription; },
      get remoteDescription() { return remoteDescription; },
      _senders: senders,
      _transceivers: transceivers,
      _behavior: behavior,
      _remoteReceivedTracks: remoteReceivedTracks,
      _setStats(reports: Array<Record<string, unknown>>) {
        statsReports = reports;
      },
      _setStates(next) {
        if (next.connectionState) connectionState = next.connectionState;
        if (next.iceConnectionState) iceConnectionState = next.iceConnectionState;
        if (next.signalingState) signalingState = next.signalingState;
        peer.onconnectionstatechange?.(new Event("connectionstatechange"));
        peer.oniceconnectionstatechange?.(new Event("iceconnectionstatechange"));
        peer.onsignalingstatechange?.(new Event("signalingstatechange"));
      },
      getSenders: () => [...senders],
      getTransceivers: () => [...transceivers],
      getStats: vi.fn(async () => new Map(statsReports.map((report, index) => [String(index), report]))),
      createDataChannel: vi.fn(() => ({
        binaryType: "arraybuffer",
        bufferedAmountLowThreshold: 0,
        readyState: "open",
        close: vi.fn(),
        send: vi.fn(),
      })),
      setConfiguration: vi.fn(),
      addTrack: vi.fn((track: MediaStreamTrack) => {
        const sender = makeSender(track, {
          ...behavior,
          replaceError: undefined,
          silentNoOpReplace: false,
        });
        const transceiver: MockTransceiver = {
          mid: null,
          stopped: false,
          direction: "sendrecv",
          currentDirection: "sendrecv",
          sender,
          receiver: { track: { kind: track.kind as "audio" | "video" } },
          stop: vi.fn(() => {
            transceiver.stopped = true;
            transceiver.direction = "stopped";
          }),
        } as unknown as MockTransceiver;
        senders.push(sender);
        transceivers.push(transceiver);
        return sender;
      }),
      addTransceiver: vi.fn((kind: "audio" | "video", init?: RTCRtpTransceiverInit) => {
        if (behavior.noAudioSender && kind === "audio" && init?.direction === "sendrecv" && !init.streams?.length) {
          // Simulate initial peer created without audio m-line when testing missing audio sender
          return undefined as unknown as RTCRtpTransceiver;
        }
        const sender = makeSender(null, behavior);
        const transceiver: MockTransceiver = {
          mid: String(midCounter++),
          stopped: false,
          direction: init?.direction ?? "sendrecv",
          currentDirection: init?.direction ?? "sendrecv",
          sender,
          receiver: { track: { kind } },
          stop: vi.fn(() => {
            transceiver.stopped = true;
            transceiver.direction = "stopped";
          }),
        } as unknown as MockTransceiver;
        if (behavior.useRemoveTrackFallbackOnly) {
          (transceiver as { stop?: unknown }).stop = undefined;
        }
        senders.push(sender);
        transceivers.push(transceiver);
        return transceiver;
      }),
      removeTrack: behavior.disallowStopAndRemove
        ? undefined
        : vi.fn((senderToRemove: MockSender) => {
            senderToRemove.track = null;
            const matching = transceivers.find((item) => item.sender === senderToRemove);
            if (matching) {
              matching.direction = "recvonly";
              matching._retiredViaRemove = true;
            }
          }),
      createOffer: vi.fn(async () => ({
        type: "offer",
        sdp: `v=0\nm=audio 9 RTP/SAVPF 111\nsenders=${senders.filter((s) => s.track?.kind === "audio").length}`,
      })),
      createAnswer: vi.fn(async () => ({
        type: "answer",
        sdp: "v=0\r\nm=audio 9 RTP/SAVPF 111\r\n",
      })),
      setLocalDescription: vi.fn(async (desc?: RTCSessionDescriptionInit) => {
        if (desc?.type === "rollback") {
          signalingState = "stable";
          localDescription = null;
          for (const t of transceivers) {
            if (!t.stopped && t.direction !== "stopped" && t.currentDirection === null) {
              t.mid = null;
            }
          }
          return;
        }
        localDescription = desc as RTCSessionDescription;
        signalingState = desc?.type === "offer" ? "have-local-offer" : "stable";
        if (desc?.type === "offer") {
          for (const t of transceivers) {
            if (!t.stopped && t.direction !== "stopped" && t.mid === null) {
              t.mid = String(midCounter++);
            }
          }
        }
      }),
      setRemoteDescription: vi.fn(async (desc: RTCSessionDescriptionInit) => {
        remoteDescription = desc as RTCSessionDescription;
        signalingState = desc.type === "offer" ? "have-remote-offer" : "stable";
        if (desc.type === "answer") {
          for (const t of transceivers) {
            if (!t.stopped && t.direction !== "stopped") {
              if (t.mid === null) t.mid = String(midCounter++);
              t.currentDirection = t.direction;
            }
          }
          peer.onsignalingstatechange?.(new Event("signalingstatechange"));
        }
      }),
      close: vi.fn(() => {
        connectionState = "closed";
        signalingState = "closed";
      }),
    } as unknown as MockPeerInstance;

    const originalAddTrack = peer.addTrack;
    let initialPeerSetupDone = false;
    queueMicrotask(() => { initialPeerSetupDone = true; });
    peer.addTrack = vi.fn((track: MediaStreamTrack, ..._rest: MediaStream[]) => {
      if (behavior.noAudioSender && !initialPeerSetupDone && track.kind === "audio") {
        return undefined as unknown as MockSender;
      }
      if (!behavior.noReuseRemovedSender) {
        const reusable = transceivers.find(
          (t) =>
            t._retiredViaRemove &&
            !t.stopped &&
            t.direction !== "stopped" &&
            t.receiver?.track?.kind === track.kind &&
            t.sender.track === null,
        );
        if (reusable) {
          reusable._retiredViaRemove = false;
          reusable.direction = "sendrecv";
          reusable.sender._markReattached?.();
          reusable.sender.track = track;
          return reusable.sender;
        }
      }
      const hasExistingAudio = senders.some((s) => s.track?.kind === "audio") || transceivers.some((t) => t.receiver?.track?.kind === "audio");
      const sender = makeSender(track, (initialPeerSetupDone || hasExistingAudio)
        ? { ...behavior, replaceError: undefined, silentNoOpReplace: false }
        : behavior);
      const transceiver: MockTransceiver = {
        mid: null,
        stopped: false,
        direction: "sendrecv",
        currentDirection: null,
        sender,
        receiver: { track: { kind: track.kind as "audio" | "video" } },
        stop: behavior.disallowStopAndRemove || behavior.useRemoveTrackFallbackOnly
          ? (undefined as unknown as ReturnType<typeof vi.fn>)
          : vi.fn(() => {
              transceiver.stopped = true;
              transceiver.direction = "stopped";
            }),
      } as unknown as MockTransceiver;
      senders.push(sender);
      transceivers.push(transceiver);
      return sender;
    });
    void originalAddTrack;

    createdPeers.push(peer);
    return peer;
  });

  return { MockRTCPeerConnection, createdPeers };
}

type ElementNode = { type: unknown; props: Record<string, any> };

function collectNodes(node: unknown, predicate: (el: ElementNode) => boolean, out: ElementNode[] = []): ElementNode[] {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const item of node) collectNodes(item, predicate, out);
    return out;
  }
  const el = node as ElementNode;
  if ("type" in el && "props" in el) {
    if (predicate(el)) out.push(el);
    collectNodes(el.props?.children, predicate, out);
  }
  return out;
}

function textContent(node: unknown): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textContent).join("");
  if (typeof node === "object" && "props" in (node as ElementNode)) {
    return textContent((node as ElementNode).props?.children);
  }
  return "";
}

function findButtonByText(tree: unknown, text: string): ElementNode | undefined {
  return collectNodes(tree, (el) => el.type === "button" && textContent(el).trim() === text)[0];
}

function findButtonContainingText(tree: unknown, text: string): ElementNode | undefined {
  return collectNodes(tree, (el) => el.type === "button" && textContent(el).includes(text))[0];
}

function findSelectById(tree: unknown, id: string): ElementNode | undefined {
  return collectNodes(tree, (el) => el.type === "select" && el.props?.id === id)[0];
}

function findGridProps(tree: unknown): { participants: GridParticipant[] } | undefined {
  return collectNodes(tree, (el) => el.type === ParticipantVideoGrid)[0]?.props as { participants: GridParticipant[] } | undefined;
}

function findPreJoinProps(tree: unknown): { onJoin: (settings: PreJoinSettings) => void } | undefined {
  return collectNodes(tree, (el) => el.type === PreJoinPreview)[0]?.props as { onJoin: (settings: PreJoinSettings) => void } | undefined;
}

function findAlerts(tree: unknown): string[] {
  return collectNodes(tree, (el) => el.props?.role === "alert").map((el) => textContent(el).trim());
}

function findParticipantRowText(tree: unknown, namePrefix: string): string {
  const row = collectNodes(tree, (el) => el.type === "article" && String(el.props?.className ?? "").includes("call-participant") && textContent(el).includes(namePrefix))[0];
  return row ? textContent(row) : "";
}

describe("CallsPage P2P microphone unmute and recovery regression suite", () => {
  const mediaDeviceListeners = new Map<string, Set<EventListener>>();
  const docListeners = new Map<string, Set<EventListener>>();
  let visibilityState: DocumentVisibilityState = "visible";

  function setupEnvironment(options: {
    getUserMedia: ReturnType<typeof vi.fn>;
    enumerateDevices?: ReturnType<typeof vi.fn>;
    peerFactory: ReturnType<typeof createMockPeerFactory>;
    initialParticipants?: Array<{ userId: string; name: string; muted: boolean; cameraOff: boolean }>;
    resumeSavedMeeting?: boolean;
    patchDelayMs?: number;
    deferAnswer?: boolean;
    onPatchState?: (body: Record<string, unknown>, callNumber: number) => void;
    onOfferSent?: (toUserId: string, payload: unknown, callCount: number) => void | Promise<void>;
    onPollSignals?: () => Array<{ id: string; fromUserId: string; toUserId?: string; kind: string; payload?: unknown }>;
    tokenResponse?: {
      token: string;
      provider: "livekit" | "webrtc-signaling";
      fallbackReason?: string | null;
      serverUrl: string;
      roomCode: string;
      role: string;
    };
  }) {
    const roomId = "ROOM-MIC-1";
    const participants = (options.initialParticipants ?? [
      { userId: "user-local", name: "Alice", muted: true, cameraOff: true },
      { userId: "user-remote", name: "Bob", muted: false, cameraOff: true },
    ]).map((p) => ({
      ...p,
      joinedAt: "2026-12-07T00:00:00.000Z",
      handRaised: false,
    }));

    const statePatchCalls: Array<{ muted?: boolean; cameraOff?: boolean }> = [];
    const sentSignals: Array<{ toUserId: string; kind: string; payload: any }> = [];
    const lastOfferByPeer = new Map<string, any>();
    const bufferedPollSignals: Array<{ id: string; seq: number; fromUserId: string; toUserId?: string; kind: string; payload?: unknown }> = [];
    let patchCounter = 0;
    let offerCounter = 0;
    let signalSeq = 100;
    let deferAnswer = Boolean(options.deferAnswer);
    const wsClients: Array<{
      readyState: number;
      onopen?: () => void;
      onmessage?: (event: { data: string }) => void;
      onclose?: (event: any) => void;
      onerror?: (event: any) => void;
      send: (raw: string) => void;
      close: () => void;
    }> = [];

    const deliverAnswer = (fromUserId: string, offerPayload?: any) => {
      const payload = offerPayload ?? lastOfferByPeer.get(fromUserId);
      const answerSignal = {
        id: `ans-${signalSeq}`,
        seq: signalSeq++,
        fromUserId,
        toUserId: "user-local",
        kind: "ANSWER",
        payload: {
          type: "answer",
          sdp: "v=0\r\nm=audio 9 RTP/SAVPF 111\r\n",
          negotiationResetVersion: 1,
          roomId: payload?.roomId ?? roomId,
          negotiationId: payload?.negotiationId ?? "neg-default",
        },
      };
      const ws = wsClients.at(-1);
      if (ws && ws.readyState === 1) {
        ws.onmessage?.({
          data: JSON.stringify({
            type: "SIGNAL",
            signal: answerSignal,
          }),
        });
      } else {
        bufferedPollSignals.push(answerSignal);
      }
    };

    apiMock.handler.mockImplementation(async (path: string, _token: string, init?: RequestInit) => {
      if (path === "/calls" && init?.method === "POST") {
        return {
          data: {
            id: roomId,
            title: "Vidora meeting",
            hostId: "user-local",
            host: true,
            startedAt: Date.now(),
            participants: participants.map((p) => ({ ...p })),
            signalCursor: 0,
          },
        };
      }
      if (path === `/calls/${roomId}/join` && init?.method === "POST") {
        return {
          data: {
            id: roomId,
            title: "Vidora meeting",
            hostId: "user-local",
            host: true,
            startedAt: Date.now(),
            participants: participants.map((participant) => ({ ...participant })),
            signalCursor: 0,
            chat: [],
          },
        };
      }
      if (path === `/calls/${roomId}/token`) {
        return {
          data: options.tokenResponse ?? {
            token: "p2p-token",
            provider: "webrtc-signaling",
            fallbackReason: "livekit_not_configured",
            serverUrl: "",
            roomCode: roomId,
            role: "host",
          },
        };
      }
      if (path === `/calls/${roomId}/ice-config`) {
        return { data: { iceServers: [] } };
      }
      if (path.startsWith(`/calls/${roomId}/signals`) && (!init?.method || init.method === "GET")) {
        const customPolled = options.onPollSignals ? options.onPollSignals() : [];
        const flushedBuffered = bufferedPollSignals.splice(0, bufferedPollSignals.length);
        return { data: [...customPolled, ...flushedBuffered] };
      }
      if (path === `/calls/${roomId}/signals` && init?.method === "POST") {
        const body = JSON.parse(String(init.body ?? "{}")) as { toUserId: string; kind: string; payload: any };
        sentSignals.push(body);
        if (body.kind === "OFFER") {
          offerCounter += 1;
          lastOfferByPeer.set(body.toUserId, body.payload);
          await options.onOfferSent?.(body.toUserId, body.payload, offerCounter);
          if (!deferAnswer) {
            queueMicrotask(() => deliverAnswer(body.toUserId, body.payload));
          }
        }
        return { data: { ok: true } };
      }
      if (path === `/calls/${roomId}/state` && init?.method === "PATCH") {
        patchCounter += 1;
        const callIndex = patchCounter;
        const patch = JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>;
        statePatchCalls.push(patch as { muted?: boolean; cameraOff?: boolean });
        options.onPatchState?.(patch, callIndex);
        if (options.patchDelayMs) {
          await new Promise((resolve) => setTimeout(resolve, options.patchDelayMs));
        }
        const local = participants.find((p) => p.userId === "user-local");
        if (local) {
          Object.assign(local, patch);
        }
        return { data: { ...local } };
      }
      if (path === `/calls/${roomId}/state` && (!init?.method || init.method === "GET")) {
        return {
          data: {
            id: roomId,
            title: "Vidora meeting",
            hostId: "user-local",
            host: true,
            startedAt: Date.now(),
            participants: participants.map((p) => ({ ...p })),
            chat: [],
          },
        };
      }
      if (path === `/calls/${roomId}/chat` || path === `/calls/${roomId}/files`) {
        return { data: [] };
      }
      if (path === `/calls/${roomId}/leave`) {
        return { data: { ok: true } };
      }
      return { data: {} };
    });

    vi.stubGlobal("MediaStream", MockMediaStream);
    vi.stubGlobal("RTCPeerConnection", options.peerFactory.MockRTCPeerConnection);
    const MockWs = vi.fn(function () {
      const ws = {
        readyState: 1,
        onopen: undefined as (() => void) | undefined,
        onmessage: undefined as ((event: { data: string }) => void) | undefined,
        onclose: undefined as ((event: any) => void) | undefined,
        onerror: undefined as ((event: any) => void) | undefined,
        send: vi.fn((raw: string) => {
          try {
            const msg = JSON.parse(raw) as { type?: string; toUserId?: string; kind?: string; payload?: any };
            if (msg.type === "SIGNAL" && msg.toUserId && msg.kind) {
              sentSignals.push({ toUserId: msg.toUserId, kind: msg.kind, payload: msg.payload });
              if (msg.kind === "OFFER") {
                offerCounter += 1;
                lastOfferByPeer.set(msg.toUserId, msg.payload);
                const maybePromise = options.onOfferSent?.(msg.toUserId, msg.payload, offerCounter);
                if (!deferAnswer) {
                  void Promise.resolve(maybePromise).then(() => {
                    deliverAnswer(msg.toUserId!, msg.payload);
                  });
                }
              }
            }
          } catch {
            // Ignore malformed WS message
          }
        }),
        close: vi.fn(() => {
          ws.readyState = 3;
        }),
      };
      wsClients.push(ws);
      queueMicrotask(() => ws.onopen?.());
      return ws;
    }) as unknown as typeof WebSocket;
    (MockWs as unknown as { OPEN: number }).OPEN = 1;
    vi.stubGlobal("WebSocket", MockWs);

    let timerSeq = 1;
    const intervals = new Map<number, () => void>();
    const mockStorage = new Map<string, string>();
    if (options.resumeSavedMeeting) {
      mockStorage.set(ACTIVE_MEETING_STORAGE_KEY, JSON.stringify({
        id: roomId,
        title: "Vidora meeting",
        timestamp: Date.now(),
      }));
    }
    vi.stubGlobal("window", {
      location: { search: "", hash: "", href: "https://vidora.test/calls", origin: "https://vidora.test", hostname: "vidora.test" },
      history: { replaceState: vi.fn() },
      sessionStorage: {
        getItem: (key: string) => mockStorage.get(key) ?? null,
        setItem: (key: string, val: string) => { mockStorage.set(key, val); },
        removeItem: (key: string) => { mockStorage.delete(key); },
      },
      setInterval: vi.fn((cb: () => void) => {
        const id = timerSeq++;
        intervals.set(id, cb);
        return id;
      }),
      clearInterval: vi.fn((id: number) => {
        intervals.delete(id);
      }),
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });

    visibilityState = "visible";
    docListeners.clear();
    vi.stubGlobal("document", {
      get visibilityState() { return visibilityState; },
      addEventListener: vi.fn((eventName: string, listener: EventListener) => {
        if (!docListeners.has(eventName)) docListeners.set(eventName, new Set());
        docListeners.get(eventName)!.add(listener);
      }),
      removeEventListener: vi.fn((eventName: string, listener: EventListener) => {
        docListeners.get(eventName)?.delete(listener);
      }),
    });

    mediaDeviceListeners.clear();
    vi.stubGlobal("navigator", {
      onLine: true,
      mediaDevices: {
        getUserMedia: options.getUserMedia,
        enumerateDevices: options.enumerateDevices ?? vi.fn().mockResolvedValue([]),
        addEventListener: vi.fn((eventName: string, listener: EventListener) => {
          if (!mediaDeviceListeners.has(eventName)) mediaDeviceListeners.set(eventName, new Set());
          mediaDeviceListeners.get(eventName)!.add(listener);
        }),
        removeEventListener: vi.fn((eventName: string, listener: EventListener) => {
          mediaDeviceListeners.get(eventName)?.delete(listener);
        }),
      },
    });

    let latestTree: unknown = null;
    const render = () => {
      for (let pass = 0; pass < 8; pass += 1) {
        hookHarness.beginRender();
        latestTree = CallsPage({ token: "jwt-token", userId: "user-local", userName: "Alice" });
        hookHarness.flushEffects();
        if (!hookHarness.consumeStateChanged()) break;
      }
      return latestTree;
    };

    const flushMicrotasksAndRender = async (rounds = 60) => {
      const drainMicrotasks = async () => {
        for (let round = 0; round < rounds; round += 1) {
          await Promise.resolve();
        }
      };
      await drainMicrotasks();
      render();
      // State updates and async effects triggered by the first render may schedule another promise chain.
      await drainMicrotasks();
      return render();
    };

    const joinP2PCall = async (settings: PreJoinSettings) => {
      let tree = render();
      const startBtn = findButtonByText(tree, "Start a video call");
      expect(startBtn).toBeDefined();
      startBtn!.props.onClick();
      tree = render();
      const prejoin = findPreJoinProps(tree);
      expect(prejoin).toBeDefined();
      prejoin!.onJoin(settings);
      const expectedPeers = Math.max(0, participants.length - 1);
      for (let attempt = 0; attempt < 10; attempt += 1) {
        tree = await flushMicrotasksAndRender(10);
        if (options.peerFactory.createdPeers.length >= expectedPeers) break;
      }
      return tree;
    };

    return {
      render,
      flushMicrotasksAndRender,
      joinP2PCall,
      getLatestTree: () => latestTree,
      statePatchCalls,
      sentSignals,
      participants,
      triggerVisibility(nextState: DocumentVisibilityState) {
        visibilityState = nextState;
        for (const listener of docListeners.get("visibilitychange") ?? []) {
          listener(new Event("visibilitychange"));
        }
      },
      triggerDeviceChange() {
        for (const listener of mediaDeviceListeners.get("devicechange") ?? []) {
          listener(new Event("devicechange"));
        }
      },
      runIntervals() {
        for (const cb of intervals.values()) {
          cb();
        }
      },
      setDeferAnswer(next: boolean) {
        deferAnswer = next;
      },
      closeWsForHttpFallback() {
        for (const ws of wsClients) {
          ws.readyState = 3;
        }
      },
      deliverAnswer,
      pushSignal(signal: { id?: string; seq?: number; fromUserId: string; toUserId?: string; kind: string; payload?: unknown }) {
        const ws = wsClients.at(-1);
        ws?.onmessage?.({
          data: JSON.stringify({
            type: "SIGNAL",
            signal: {
              id: signal.id ?? `sig-${signalSeq}`,
              seq: signal.seq ?? signalSeq++,
              toUserId: "user-local",
              ...signal,
            },
          }),
        });
      },
      pushServerState(nextParticipants?: Array<{ userId: string; name: string; muted: boolean; cameraOff: boolean }>) {
        if (nextParticipants) {
          participants.length = 0;
          participants.push(
            ...nextParticipants.map((p) => ({
              ...p,
              joinedAt: "2026-12-07T00:00:00.000Z",
              handRaised: false,
            })),
          );
        }
        const ws = wsClients.at(-1);
        ws?.onmessage?.({
          data: JSON.stringify({
            type: "STATE",
            state: {
              id: roomId,
              title: "Vidora meeting",
              hostId: "user-local",
              host: true,
              startedAt: Date.now(),
              participants: participants.map((p) => ({ ...p })),
              chat: [],
            },
          }),
        });
      },
    };
  }

  afterEach(() => {
    hookHarness.reset();
    apiMock.handler.mockReset();
    livekitMock.instances.length = 0;
    livekitMock.micEnabled = false;
    livekitMock.camEnabled = false;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("1. performs a successful P2P microphone unmute and syncs mute state only after attachment succeeds", async () => {
    const micTrack = createMockTrack({ id: "mic-1", deviceId: "mic-dev-1" });
    const getUserMedia = vi.fn().mockResolvedValue(new MockMediaStream([micTrack]));
    const peerFactory = createMockPeerFactory([{ recvOnlyAudioTransceiver: true }]);
    const env = setupEnvironment({ getUserMedia, peerFactory });

    // Start muted with no microphone captured initially
    getUserMedia.mockRejectedValueOnce(Object.assign(new Error("Initially blocked"), { name: "NotAllowedError" }));
    let tree = await env.joinP2PCall({ cameraEnabled: false, microphoneEnabled: false });

    expect(findButtonByText(tree, "Turn microphone on")?.props["aria-pressed"]).toBe(true);
    expect(env.statePatchCalls).toEqual([{ muted: true, cameraOff: true }]);
    expect(peerFactory.createdPeers).toHaveLength(1);
    const remotePeer = peerFactory.createdPeers[0];

    // Now allow capture and click Turn microphone on
    getUserMedia.mockResolvedValueOnce(new MockMediaStream([micTrack]));
    findButtonByText(tree, "Turn microphone on")!.props.onClick();
    tree = await env.flushMicrotasksAndRender();

    expect(findButtonByText(tree, "Mute microphone")?.props["aria-pressed"]).toBe(false);
    expect(remotePeer._senders[0].track).toBe(micTrack);
    expect(remotePeer._transceivers[0].direction).toBe("sendrecv");
    expect(env.sentSignals.some((s) => s.toUserId === "user-remote" && s.kind === "OFFER")).toBe(true);
    expect(env.statePatchCalls.at(-1)).toEqual({ muted: false });

    const grid = findGridProps(tree)!;
    const localParticipant = grid.participants.find((p) => p.isLocal)!;
    const remoteParticipant = grid.participants.find((p) => !p.isLocal)!;
    expect(localParticipant.isMuted).toBe(false);
    expect(remoteParticipant.isMuted).toBe(false);
    expect(findParticipantRowText(tree, "Alice")).toContain("Microphone: On");
  });

  it("2. recovers when existing sender replaceTrack fails via safe transceiver retirement and renegotiation without duplicates", async () => {
    const brokenTrack = createMockTrack({ id: "mic-broken", deviceId: "mic-1" });
    const replacementTrack = createMockTrack({ id: "mic-repaired", deviceId: "mic-1" });
    const getUserMedia = vi.fn()
      .mockResolvedValueOnce(new MockMediaStream([brokenTrack]))
      .mockResolvedValueOnce(new MockMediaStream([replacementTrack]));
    const peerFactory = createMockPeerFactory([{ replaceError: new Error("replaceTrack rejected") }]);
    const env = setupEnvironment({ getUserMedia, peerFactory });

    let tree = await env.joinP2PCall({ cameraEnabled: false, microphoneEnabled: true });
    const peer = peerFactory.createdPeers[0];
    const initialAudioSenders = peer._senders.filter((s, idx) => peer._transceivers[idx]?.receiver?.track?.kind === "audio");
    expect(initialAudioSenders).toHaveLength(1);
    const brokenSender = initialAudioSenders[0];

    // End broken track so recovery/unmute acquires replacementTrack against the failing replaceTrack sender
    brokenTrack._triggerEnded();
    tree = await env.flushMicrotasksAndRender();

    expect(brokenSender.replaceTrack).toHaveBeenCalledWith(replacementTrack);
    expect(peer.removeTrack).toHaveBeenCalledWith(brokenSender);
    expect(peer._transceivers[0].direction).toBe("sendrecv");
    const activeAudioSenders = peer.getSenders().filter((sender, idx) => {
      const t = peer.getTransceivers()[idx];
      return t?.direction !== "stopped" && t?.currentDirection !== "stopped" && sender.track?.kind === "audio";
    });
    expect(activeAudioSenders).toHaveLength(1);
    expect(activeAudioSenders[0].track).toBe(replacementTrack);
    expect(peer.signalingState).toBe("stable");
    expect(env.sentSignals.some((s) => s.toUserId === "user-remote" && s.kind === "OFFER")).toBe(true);
    expect(findButtonByText(tree, "Mute microphone")).toBeDefined();
  });

  it("3. attaches audio and renegotiates when the peer connection has a missing audio sender", async () => {
    const micTrack = createMockTrack({ id: "mic-added", deviceId: "mic-1" });
    const getUserMedia = vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error("No mic at join"), { name: "NotFoundError" }))
      .mockResolvedValueOnce(new MockMediaStream([micTrack]));
    const peerFactory = createMockPeerFactory([{ noAudioSender: true }]);
    const env = setupEnvironment({ getUserMedia, peerFactory });

    let tree = await env.joinP2PCall({ cameraEnabled: false, microphoneEnabled: false });
    const peer = peerFactory.createdPeers[0];
    const initialAudioSenders = peer._senders.filter((s, idx) => peer._transceivers[idx]?.receiver?.track?.kind === "audio");
    expect(initialAudioSenders).toHaveLength(0);

    findButtonByText(tree, "Turn microphone on")!.props.onClick();
    tree = await env.flushMicrotasksAndRender();

    const addedAudioSenders = peer._senders.filter((s, idx) => peer._transceivers[idx]?.receiver?.track?.kind === "audio");
    expect(peer.addTrack).toHaveBeenCalledTimes(1);
    expect(addedAudioSenders).toHaveLength(1);
    expect(addedAudioSenders[0].track).toBe(micTrack);
    expect(env.sentSignals.some((s) => s.toUserId === "user-remote" && s.kind === "OFFER")).toBe(true);
    expect(findButtonByText(tree, "Mute microphone")).toBeDefined();
    expect(env.statePatchCalls.at(-1)).toEqual({ muted: false });
  });

  it("4. recovers ended microphone track, cleans up the old track only after replacement succeeds, and updates UI", async () => {
    const initialTrack = createMockTrack({ id: "mic-initial", deviceId: "mic-1" });
    const recoveredTrack = createMockTrack({ id: "mic-recovered", deviceId: "mic-1" });
    let resolveCapture!: (stream: MediaStream) => void;
    const getUserMedia = vi.fn()
      .mockResolvedValueOnce(new MockMediaStream([initialTrack]))
      .mockImplementationOnce(() => new Promise<MediaStream>((resolve) => { resolveCapture = resolve; }));
    const peerFactory = createMockPeerFactory([{}]);
    const env = setupEnvironment({ getUserMedia, peerFactory });

    let tree = await env.joinP2PCall({ cameraEnabled: false, microphoneEnabled: true });
    const peer = peerFactory.createdPeers[0];
    expect(peer._senders[0].track).toBe(initialTrack);

    // Simulate OS/hardware audio interruption
    initialTrack._triggerEnded();
    tree = env.render();
    // While recovery is still pending, UI does not falsely report mic as active
    expect(findButtonByText(tree, "Turn microphone on")).toBeDefined();
    expect(initialTrack.stop).not.toHaveBeenCalled();

    resolveCapture(new MockMediaStream([recoveredTrack]));
    tree = await env.flushMicrotasksAndRender(20);

    expect(peer._senders[0].track).toBe(recoveredTrack);
    expect(findButtonByText(tree, "Mute microphone")).toBeDefined();
    expect(findParticipantRowText(tree, "Alice")).toContain("Microphone: On");
    expect(env.statePatchCalls.at(-1)).toEqual({ muted: false });
  });

  it("5. falls back to the browser default microphone when the selected device ID is stale", async () => {
    const defaultTrack = createMockTrack({ id: "mic-default", deviceId: "default-mic-id" });
    const staleErr = Object.assign(new Error("Requested device not found"), { name: "OverconstrainedError" });
    const joinBlockedErr = Object.assign(new Error("Join denied"), { name: "NotAllowedError" });
    const getUserMedia = vi.fn()
      // startLocalMedia tries selected device, then default fallback while joining
      .mockRejectedValueOnce(joinBlockedErr)
      .mockRejectedValueOnce(joinBlockedErr)
      // Manual unmute tries stale selected device, then falls back to default microphone
      .mockRejectedValueOnce(staleErr)
      .mockResolvedValueOnce(new MockMediaStream([defaultTrack]));
    const peerFactory = createMockPeerFactory([{}]);
    const env = setupEnvironment({ getUserMedia, peerFactory });

    let tree = await env.joinP2PCall({
      cameraEnabled: false,
      microphoneEnabled: false,
      audioDeviceId: "stale-usb-mic",
    });

    getUserMedia.mockClear();
    findButtonByText(tree, "Turn microphone on")!.props.onClick();
    tree = await env.flushMicrotasksAndRender(20);

    expect(getUserMedia).toHaveBeenNthCalledWith(1, {
      audio: { deviceId: { exact: "stale-usb-mic" } },
      video: false,
    });
    expect(getUserMedia).toHaveBeenNthCalledWith(2, {
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false,
    });
    expect(peerFactory.createdPeers[0]._senders[0].track).toBe(defaultTrack);
    expect(findButtonByText(tree, "Mute microphone")).toBeDefined();
  });

  it("6. keeps UI muted and shows permission error when microphone permission is denied", async () => {
    const deniedErr = Object.assign(new Error("Permission denied"), { name: "NotAllowedError" });
    const getUserMedia = vi.fn().mockRejectedValue(deniedErr);
    const peerFactory = createMockPeerFactory([{}]);
    const env = setupEnvironment({ getUserMedia, peerFactory });

    let tree = await env.joinP2PCall({ cameraEnabled: false, microphoneEnabled: false });
    const initialPatchCount = env.statePatchCalls.length;
    getUserMedia.mockClear();

    findButtonByText(tree, "Turn microphone on")!.props.onClick();
    tree = await env.flushMicrotasksAndRender(20);

    // Must not retry with default mic on NotAllowedError
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(findButtonByText(tree, "Turn microphone on")).toBeDefined();
    expect(findGridProps(tree)!.participants.find((p) => p.isLocal)!.isMuted).toBe(true);
    expect(findGridProps(tree)!.participants.find((p) => !p.isLocal)!.isMuted).toBe(false);
    expect(env.statePatchCalls).toHaveLength(initialPatchCount);
    expect(findAlerts(tree).join(" ")).toContain("permissions");
  });

  it("7. keeps UI muted and shows missing-device error when no microphone device is available", async () => {
    const notFoundErr = Object.assign(new Error("Requested device not found"), { name: "NotFoundError" });
    const getUserMedia = vi.fn().mockRejectedValue(notFoundErr);
    const peerFactory = createMockPeerFactory([{}]);
    const env = setupEnvironment({ getUserMedia, peerFactory });

    let tree = await env.joinP2PCall({
      cameraEnabled: false,
      microphoneEnabled: false,
      audioDeviceId: "missing-mic",
    });
    const initialPatchCount = env.statePatchCalls.length;

    findButtonByText(tree, "Turn microphone on")!.props.onClick();
    tree = await env.flushMicrotasksAndRender(20);

    expect(findButtonByText(tree, "Turn microphone on")).toBeDefined();
    expect(findGridProps(tree)!.participants.find((p) => p.isLocal)!.isMuted).toBe(true);
    expect(env.statePatchCalls).toHaveLength(initialPatchCount);
    expect(findAlerts(tree).join(" ")).toContain("No camera or microphone was found");
  });

  it("8, 10, 11. handles multiple peers independently, cleans up newly captured track, and keeps UI muted when one peer fails", async () => {
    const failedJoinErr = Object.assign(new Error("Not found"), { name: "NotFoundError" });
    const capturedTrack = createMockTrack({ id: "mic-new-fail", deviceId: "mic-1" });
    const getUserMedia = vi.fn()
      .mockRejectedValueOnce(failedJoinErr)
      .mockResolvedValueOnce(new MockMediaStream([capturedTrack]));

    // Peer 1 succeeds, Peer 2 fails both replaceTrack and sender retirement
    const peerFactory = createMockPeerFactory([
      { recvOnlyAudioTransceiver: true },
      { recvOnlyAudioTransceiver: true, replaceError: new Error("Peer 2 replace failed"), disallowStopAndRemove: true },
    ]);
    const env = setupEnvironment({
      getUserMedia,
      peerFactory,
      initialParticipants: [
        { userId: "user-local", name: "Alice", muted: true, cameraOff: true },
        { userId: "user-remote-1", name: "Bob", muted: false, cameraOff: true },
        { userId: "user-remote-2", name: "Carol", muted: true, cameraOff: true },
      ],
    });

    let tree = await env.joinP2PCall({ cameraEnabled: false, microphoneEnabled: false });
    expect(peerFactory.createdPeers).toHaveLength(2);
    const [peer1, peer2] = peerFactory.createdPeers;
    const patchCountBeforeUnmute = env.statePatchCalls.length;

    findButtonByText(tree, "Turn microphone on")!.props.onClick();
    tree = await env.flushMicrotasksAndRender(40);

    // Both peers were attempted independently
    expect(peer1._senders[0].replaceTrack).toHaveBeenCalledWith(capturedTrack);
    expect(peer2._senders[0].replaceTrack).toHaveBeenCalledWith(capturedTrack);

    // Cleanup after failed publishing: captured track is stopped and peer1 is rolled back
    expect(capturedTrack.stop).toHaveBeenCalledOnce();
    expect(peer1._senders[0].track).toBeNull();

    // UI remains muted, remote mute states remain independent, no { muted: false } call service sync
    expect(findButtonByText(tree, "Turn microphone on")?.props["aria-pressed"]).toBe(true);
    expect(findGridProps(tree)!.participants.find((p) => p.userId === "user-local")!.isMuted).toBe(true);
    expect(findGridProps(tree)!.participants.find((p) => p.userId === "user-remote-1")!.isMuted).toBe(false);
    expect(findGridProps(tree)!.participants.find((p) => p.userId === "user-remote-2")!.isMuted).toBe(true);
    expect(findParticipantRowText(tree, "Alice")).toContain("Microphone: Muted");
    expect(env.statePatchCalls).toHaveLength(patchCountBeforeUnmute);
    expect(findAlerts(tree).join(" ")).toContain("Peer 2 replace failed");
  });

  it("9. prevents stale rapid mute/unmute operations and slow state sync responses from overwriting newer microphone state", async () => {
    const initialTrack = createMockTrack({ id: "mic-rapid-1", deviceId: "mic-1" });
    const getUserMedia = vi.fn().mockResolvedValue(new MockMediaStream([initialTrack]));
    const peerFactory = createMockPeerFactory([{}]);

    let resolveSlowMutePatch!: (val: unknown) => void;
    const slowPatchGate = new Promise((resolve) => { resolveSlowMutePatch = resolve; });
    let patchIndex = 0;

    const env = setupEnvironment({
      getUserMedia,
      peerFactory,
      onPatchState: (_body, callNumber) => {
        patchIndex = callNumber;
      },
    });

    const originalHandler = env;
    void originalHandler;
    let tree = await env.joinP2PCall({ cameraEnabled: false, microphoneEnabled: false });

    // Unmute (with initial live track muted -> enabled)
    findButtonByText(tree, "Turn microphone on")!.props.onClick();
    tree = await env.flushMicrotasksAndRender(15);
    expect(findButtonByText(tree, "Mute microphone")).toBeDefined();

    // Override apiFetch PATCH temporarily so the mute PATCH is slower than the subsequent unmute PATCH
    const baseImpl = apiMock.handler.getMockImplementation()!;
    let slowMutePending = true;
    apiMock.handler.mockImplementation(async (path: string, tokenArg: string, init?: RequestInit) => {
      if (path === "/calls/ROOM-MIC-1/state" && init?.method === "PATCH") {
        const body = JSON.parse(String(init.body ?? "{}")) as { muted?: boolean };
        if (body.muted === true && slowMutePending) {
          slowMutePending = false;
          await slowPatchGate;
          return {
            data: { userId: "user-local", name: "Alice", joinedAt: "2026-12-07T00:00:00.000Z", handRaised: false, muted: true, cameraOff: true },
          };
        }
      }
      return baseImpl(path, tokenArg, init);
    });

    // Rapid mute followed immediately by unmute before mute PATCH settles
    findButtonByText(tree, "Mute microphone")!.props.onClick();
    tree = env.render();
    expect(findButtonByText(tree, "Turn microphone on")).toBeDefined();

    findButtonByText(tree, "Turn microphone on")!.props.onClick();
    tree = await env.flushMicrotasksAndRender(15);
    expect(findButtonByText(tree, "Mute microphone")).toBeDefined();
    expect(initialTrack.enabled).toBe(true);

    // Resolve the stale slow mute PATCH after unmute already won
    resolveSlowMutePatch(undefined);
    tree = await env.flushMicrotasksAndRender(15);

    expect(patchIndex).toBeGreaterThanOrEqual(1);
    expect(findButtonByText(tree, "Mute microphone")).toBeDefined();
    expect(findGridProps(tree)!.participants.find((p) => p.isLocal)!.isMuted).toBe(false);
    expect(findParticipantRowText(tree, "Alice")).toContain("Microphone: On");
    expect(peerFactory.createdPeers[0]._senders.filter((s, idx) => peerFactory.createdPeers[0]._transceivers[idx]?.receiver?.track?.kind === "audio")).toHaveLength(1);
  });

  it("12. keeps recovery pending across failed/background attempts until restored, then updates UI and delivers new track to remote peer", async () => {
    const initialTrack = createMockTrack({ id: "mic-before-bg", deviceId: "mic-1" });
    const recoveredTrack = createMockTrack({ id: "mic-after-bg", deviceId: "mic-1" });
    const getUserMedia = vi.fn()
      .mockResolvedValueOnce(new MockMediaStream([initialTrack]))
      // First recovery attempt fails for both selected device and default fallback
      .mockRejectedValueOnce(Object.assign(new Error("Device busy"), { name: "NotReadableError" }))
      .mockRejectedValueOnce(Object.assign(new Error("Device busy"), { name: "NotReadableError" }))
      // Second recovery attempt succeeds
      .mockResolvedValueOnce(new MockMediaStream([recoveredTrack]));

    const peerFactory = createMockPeerFactory([{ replaceError: new Error("Sender stalled") }]);
    const env = setupEnvironment({
      getUserMedia,
      peerFactory,
      onOfferSent: (_toUserId, payload) => {
        const peer = peerFactory.createdPeers[0];
        if (peer && payload && typeof payload === "object" && "sdp" in payload) {
          // Simulate remote peer receiving the renegotiated offer and delivering the active sender track
          const activeSender = peer.getSenders().find((s, idx) => peer.getTransceivers()[idx]?.direction !== "stopped" && s.track?.kind === "audio");
          if (activeSender?.track) {
            peer._remoteReceivedTracks.push(activeSender.track);
          }
        }
      },
    });

    let tree = await env.joinP2PCall({ cameraEnabled: false, microphoneEnabled: true });
    const peer = peerFactory.createdPeers[0];
    expect(peer._senders[0].track).toBe(initialTrack);

    // Track ends and first recovery attempt fails -> UI stays muted, recovery remains pending
    initialTrack._triggerEnded();
    tree = await env.flushMicrotasksAndRender(20);
    expect(findButtonByText(tree, "Turn microphone on")).toBeDefined();
    expect(findGridProps(tree)!.participants.find((p) => p.isLocal)!.isMuted).toBe(true);
    expect(findAlerts(tree).join(" ")).toContain("busy");

    // Foreground visibility recovery retries automatically because pending state was NOT cleared
    env.triggerVisibility("visible");
    tree = await env.flushMicrotasksAndRender();

    expect(findButtonByText(tree, "Mute microphone")).toBeDefined();
    expect(findGridProps(tree)!.participants.find((p) => p.isLocal)!.isMuted).toBe(false);
    expect(findParticipantRowText(tree, "Alice")).toContain("Microphone: On");
    expect(peer._remoteReceivedTracks).toContain(recoveredTrack);
    expect(peer.getSenders().filter((s, idx) => peer.getTransceivers()[idx]?.direction !== "stopped" && s.track?.kind === "audio")).toHaveLength(1);
    expect(env.statePatchCalls.at(-1)).toEqual({ muted: false });
  });

  it("13. cleans up a still-live old mic track after devicechange replacement succeeds and preserves it on failure", async () => {
    const initialTrack = createMockTrack({ id: "usb-mic-live", deviceId: "usb-mic" });
    const candidateFailTrack = createMockTrack({ id: "builtin-candidate-fail", deviceId: "builtin-mic" });
    const recoveredTrack = createMockTrack({ id: "builtin-recovered", deviceId: "builtin-mic" });
    const getUserMedia = vi.fn()
      .mockResolvedValueOnce(new MockMediaStream([initialTrack]))
      .mockResolvedValueOnce(new MockMediaStream([candidateFailTrack]))
      .mockResolvedValueOnce(new MockMediaStream([recoveredTrack]));
    const enumerateDevices = vi.fn()
      .mockResolvedValueOnce([
        { kind: "audioinput", deviceId: "usb-mic", label: "USB Mic", groupId: "g1" },
      ])
      .mockResolvedValue([
        { kind: "audioinput", deviceId: "builtin-mic", label: "Built-in Mic", groupId: "g2" },
      ]);

    const behavior: MockPeerBehavior = {};
    const peerFactory = createMockPeerFactory([behavior]);
    const env = setupEnvironment({ getUserMedia, enumerateDevices, peerFactory });

    let tree = await env.joinP2PCall({
      cameraEnabled: false,
      microphoneEnabled: true,
      audioDeviceId: "usb-mic",
    });
    const peer = peerFactory.createdPeers[0];
    expect(peer._senders[0].track).toBe(initialTrack);

    // Make sender replacement and fallback removal fail during devicechange
    behavior.replaceError = new Error("Transient sender failure");
    const origRemoveTrack = peer.removeTrack;
    const origStop = peer._transceivers[0].stop;
    peer._transceivers[0].stop = undefined as unknown as ReturnType<typeof vi.fn>;
    peer.removeTrack = vi.fn(() => {
      throw new Error("removeTrack temporarily blocked");
    });

    env.triggerDeviceChange();
    tree = await env.flushMicrotasksAndRender(25);

    // Newly acquired failed track is cleaned up, old track is explicitly disabled on recovery failure, and UI stays muted
    expect(candidateFailTrack.stop).toHaveBeenCalledTimes(1);
    expect(initialTrack.stop).not.toHaveBeenCalled();
    expect(initialTrack.enabled).toBe(false);
    expect(findButtonByText(tree, "Turn microphone on")).toBeDefined();
    expect(findGridProps(tree)!.participants.find((p) => p.isLocal)!.isMuted).toBe(true);
    expect(env.statePatchCalls.at(-1)).toEqual({ muted: true });

    // Restore working sender and trigger visibility recovery retry
    behavior.replaceError = undefined;
    peer._transceivers[0].stop = origStop;
    peer.removeTrack = origRemoveTrack;

    env.triggerVisibility("visible");
    tree = await env.flushMicrotasksAndRender(25);

    expect(peer._senders[0].track).toBe(recoveredTrack);
    expect(initialTrack.stop).toHaveBeenCalledTimes(1);
    expect(findButtonByText(tree, "Mute microphone")).toBeDefined();
    expect(env.statePatchCalls.at(-1)).toEqual({ muted: false });
  });

  it("14. keeps an existing live muted track disabled and UI muted if manual unmute sender publish fails", async () => {
    const initialTrack = createMockTrack({ id: "mic-existing-live", deviceId: "mic-1" });
    const getUserMedia = vi.fn().mockResolvedValue(new MockMediaStream([initialTrack]));
    const behavior: MockPeerBehavior = {};
    const peerFactory = createMockPeerFactory([behavior]);
    const env = setupEnvironment({ getUserMedia, peerFactory });

    let tree = await env.joinP2PCall({ cameraEnabled: false, microphoneEnabled: true });
    const peer = peerFactory.createdPeers[0];

    // Mute microphone (keeps live track with enabled=false)
    findButtonByText(tree, "Mute microphone")!.props.onClick();
    tree = await env.flushMicrotasksAndRender(15);
    expect(initialTrack.enabled).toBe(false);
    expect(findButtonByText(tree, "Turn microphone on")).toBeDefined();
    const patchCountAfterMute = env.statePatchCalls.length;

    // Now detach sender track and break sender replacement + fallback removal on manual unmute
    peer._senders[0].track = null;
    behavior.replaceError = new Error("Sender disconnected");
    peer._transceivers[0].stop = undefined as unknown as ReturnType<typeof vi.fn>;
    peer.removeTrack = vi.fn(() => {
      throw new Error("Fallback removal failed");
    });

    findButtonByText(tree, "Turn microphone on")!.props.onClick();
    tree = await env.flushMicrotasksAndRender(20);

    expect(initialTrack.enabled).toBe(false);
    expect(findButtonByText(tree, "Turn microphone on")).toBeDefined();
    expect(findGridProps(tree)!.participants.find((p) => p.isLocal)!.isMuted).toBe(true);
    expect(env.statePatchCalls.slice(patchCountAfterMute)).toEqual([]);
    expect(findAlerts(tree).join(" ")).toContain("Sender disconnected");
  });

  it("15. host MUTE_REQUEST cancels in-flight async recovery and cleans up late-acquired audio tracks", async () => {
    const initialTrack = createMockTrack({ id: "mic-before-host-mute", deviceId: "mic-1" });
    const lateRecoveredTrack = createMockTrack({ id: "mic-late-after-mute", deviceId: "mic-1" });
    let resolveLateRecovery!: (stream: MediaStream) => void;
    const getUserMedia = vi.fn()
      .mockResolvedValueOnce(new MockMediaStream([initialTrack]))
      .mockImplementationOnce(() => new Promise<MediaStream>((resolve) => { resolveLateRecovery = resolve; }));

    let emitMuteRequest = false;
    const peerFactory = createMockPeerFactory([{}]);
    const env = setupEnvironment({
      getUserMedia,
      peerFactory,
      onPollSignals: () => {
        if (!emitMuteRequest) return [];
        emitMuteRequest = false;
        return [{ id: "sig-mute-1", fromUserId: "user-remote", toUserId: "user-local", kind: "MUTE_REQUEST", payload: { forced: true } }];
      },
    });

    let tree = await env.joinP2PCall({ cameraEnabled: false, microphoneEnabled: true });
    const peer = peerFactory.createdPeers[0];
    expect(peer._senders[0].track).toBe(initialTrack);

    // Trigger track-ended recovery, pausing in getUserMedia
    initialTrack._triggerEnded();
    tree = await env.flushMicrotasksAndRender(10);
    expect(getUserMedia).toHaveBeenCalledTimes(2);

    // Host sends MUTE_REQUEST before recovery completes
    emitMuteRequest = true;
    env.runIntervals();
    tree = await env.flushMicrotasksAndRender(20);
    expect(findButtonByText(tree, "Turn microphone on")).toBeDefined();

    // Late getUserMedia resolves after MUTE_REQUEST cancelled the operation
    resolveLateRecovery(new MockMediaStream([lateRecoveredTrack]));
    tree = await env.flushMicrotasksAndRender(25);

    expect(lateRecoveredTrack.stop).toHaveBeenCalledTimes(1);
    expect(peer._senders[0].track).toBe(initialTrack);
    expect(findButtonByText(tree, "Turn microphone on")).toBeDefined();
    expect(findGridProps(tree)!.participants.find((p) => p.isLocal)!.isMuted).toBe(true);
    expect(env.statePatchCalls.some((patch, idx) => idx > 0 && patch.muted === false)).toBe(false);
  });

  it("16. preserves LiveKit microphone handling and credentials flow without triggering P2P fallback logic", async () => {
    const getUserMedia = vi.fn();
    const peerFactory = createMockPeerFactory([]);
    const env = setupEnvironment({
      getUserMedia,
      peerFactory,
      tokenResponse: {
        token: "lk-jwt-token",
        provider: "livekit",
        fallbackReason: null,
        serverUrl: "wss://livekit.vidora.test",
        roomCode: "ROOM-MIC-1",
        role: "host",
      },
    });

    let tree = await env.joinP2PCall({ cameraEnabled: false, microphoneEnabled: true });

    expect(livekitMock.instances).toHaveLength(1);
    const session = livekitMock.instances[0];
    expect(session.connect).toHaveBeenCalledWith(
      "wss://livekit.vidora.test",
      "lk-jwt-token",
      expect.objectContaining({ cameraEnabled: false, microphoneEnabled: true }),
    );
    expect(peerFactory.createdPeers).toHaveLength(0);
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(findButtonByText(tree, "Mute microphone")).toBeDefined();

    findButtonByText(tree, "Mute microphone")!.props.onClick();
    tree = await env.flushMicrotasksAndRender(15);
    expect(session.setMicrophoneEnabled).toHaveBeenCalledWith(false);
    expect(findButtonByText(tree, "Turn microphone on")).toBeDefined();

    findButtonByText(tree, "Turn microphone on")!.props.onClick();
    tree = await env.flushMicrotasksAndRender(15);
    expect(session.setMicrophoneEnabled).toHaveBeenCalledWith(true);
    expect(peerFactory.createdPeers).toHaveLength(0);
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(findButtonByText(tree, "Mute microphone")).toBeDefined();
  });

  it("17. serializes mic publish/rollback so an aborted publish cannot clobber a newer unmute track", async () => {
    const initialEndedTrack = createMockTrack({ id: "mic-ended-start", deviceId: "mic-1" });
    const abortedTrack = createMockTrack({ id: "mic-op1-aborted", deviceId: "mic-1" });
    const newerTrack = createMockTrack({ id: "mic-op2-newer", deviceId: "mic-1" });
    const getUserMedia = vi.fn()
      .mockResolvedValueOnce(new MockMediaStream([initialEndedTrack]))
      .mockResolvedValueOnce(new MockMediaStream([abortedTrack]))
      .mockResolvedValueOnce(new MockMediaStream([newerTrack]));

    let releaseOp1Replace!: () => void;
    const op1Gate = new Promise<void>((resolve) => { releaseOp1Replace = resolve; });
    let holdFirstReplace = true;
    const peerFactory = createMockPeerFactory([{
      onReplaceTrack: async (nextTrack, defaultImpl) => {
        if (nextTrack === abortedTrack && holdFirstReplace) {
          holdFirstReplace = false;
          await defaultImpl();
          await op1Gate;
          return;
        }
        return defaultImpl();
      },
    }]);
    const env = setupEnvironment({ getUserMedia, peerFactory });

    let tree = await env.joinP2PCall({ cameraEnabled: false, microphoneEnabled: true });
    const peer = peerFactory.createdPeers[0];

    // Op 1 (auto-recovery) captures abortedTrack and pauses inside replaceTrack
    initialEndedTrack._triggerEnded();
    tree = await env.flushMicrotasksAndRender(15);
    expect(peer._senders[0].track).toBe(abortedTrack);

    // User immediately triggers Op 2 (manual unmute) while Op 1 is in flight -> Op 1 is aborted, Op 2 waits on serial queue
    findButtonByText(tree, "Turn microphone on")!.props.onClick();
    tree = await env.flushMicrotasksAndRender(15);

    // Release Op 1 so its aborted rollback runs before Op 2 attaches newerTrack
    releaseOp1Replace();
    tree = await env.flushMicrotasksAndRender(35);

    expect(abortedTrack.stop).toHaveBeenCalledTimes(1);
    expect(peer._senders[0].track).toBe(newerTrack);
    expect(findButtonByText(tree, "Mute microphone")).toBeDefined();
    expect(findGridProps(tree)!.participants.find((p) => p.isLocal)!.isMuted).toBe(false);
    expect(env.statePatchCalls.at(-1)).toEqual({ muted: false });
  });

  it("18. preserves previous working track, UI, and server mute state when switching microphones fails", async () => {
    const initialTrack = createMockTrack({ id: "mic-working-1", deviceId: "mic-1" });
    const candidateSwitchTrack = createMockTrack({ id: "mic-switch-fail-2", deviceId: "mic-2" });
    const getUserMedia = vi.fn()
      .mockResolvedValueOnce(new MockMediaStream([initialTrack]))
      .mockResolvedValueOnce(new MockMediaStream([candidateSwitchTrack]));
    const enumerateDevices = vi.fn().mockResolvedValue([
      { kind: "audioinput", deviceId: "mic-1", label: "Working Mic", groupId: "g1" },
      { kind: "audioinput", deviceId: "mic-2", label: "Broken USB Mic", groupId: "g2" },
    ]);

    // Peer 1 accepts new track, Peer 2 fails permanently so rollback must restore initialTrack on Peer 1
    const peerFactory = createMockPeerFactory([
      {},
      { replaceError: new Error("Peer 2 switch failed"), disallowStopAndRemove: true },
    ]);
    const env = setupEnvironment({
      getUserMedia,
      enumerateDevices,
      peerFactory,
      initialParticipants: [
        { userId: "user-local", name: "Alice", muted: false, cameraOff: true },
        { userId: "user-remote-1", name: "Bob", muted: false, cameraOff: true },
        { userId: "user-remote-2", name: "Carol", muted: true, cameraOff: true },
      ],
    });

    let tree = await env.joinP2PCall({ cameraEnabled: false, microphoneEnabled: true, audioDeviceId: "mic-1" });
    const [peer1, peer2] = peerFactory.createdPeers;
    const patchesBeforeSwitch = env.statePatchCalls.length;

    findButtonByText(tree, "⚙️ Select devices")!.props.onClick();
    tree = env.render();
    const micSelect = findSelectById(tree, "incall-mic-select");
    expect(micSelect).toBeDefined();

    micSelect!.props.onChange({ target: { value: "mic-2" } });
    tree = await env.flushMicrotasksAndRender(30);

    expect(candidateSwitchTrack.stop).toHaveBeenCalledTimes(1);
    expect(initialTrack.stop).not.toHaveBeenCalled();
    expect(initialTrack.enabled).toBe(true);
    expect(peer1._senders[0].track).toBe(initialTrack);
    expect(peer2._senders[0].track).toBe(initialTrack);
    expect(findButtonByText(tree, "Mute microphone")).toBeDefined();
    expect(findSelectById(tree, "incall-mic-select")!.props.value).toBe("mic-1");
    expect(env.statePatchCalls.slice(patchesBeforeSwitch)).toEqual([]);
    expect(findAlerts(tree).join(" ")).toContain("Peer 2 switch failed");
  });

  it("19. restores previous live track across replaced, recovered, and added peers during failed multi-peer publish", async () => {
    const initialTrack = createMockTrack({ id: "mic-multi-prev", deviceId: "mic-1" });
    const switchTrack = createMockTrack({ id: "mic-multi-new", deviceId: "mic-2" });
    const getUserMedia = vi.fn()
      .mockResolvedValueOnce(new MockMediaStream([initialTrack]))
      .mockResolvedValueOnce(new MockMediaStream([switchTrack]));

    // Peer 1: replaced; Peer 2: recovered; Peer 3: added; Peer 4: fails unrecoverably
    const peerFactory = createMockPeerFactory([
      {},
      { replaceError: new Error("Peer 2 sender broken") },
      { noAudioSender: true },
      { replaceError: new Error("Peer 4 hard failure"), disallowStopAndRemove: true },
    ]);
    const env = setupEnvironment({
      getUserMedia,
      peerFactory,
      enumerateDevices: vi.fn().mockResolvedValue([
        { kind: "audioinput", deviceId: "mic-1", label: "Mic 1", groupId: "g1" },
        { kind: "audioinput", deviceId: "mic-2", label: "Mic 2", groupId: "g2" },
      ]),
      initialParticipants: [
        { userId: "user-local", name: "Alice", muted: false, cameraOff: true },
        { userId: "remote-1", name: "P1", muted: false, cameraOff: true },
        { userId: "remote-2", name: "P2", muted: false, cameraOff: true },
        { userId: "remote-3", name: "P3", muted: false, cameraOff: true },
        { userId: "remote-4", name: "P4", muted: false, cameraOff: true },
      ],
    });

    let tree = await env.joinP2PCall({ cameraEnabled: false, microphoneEnabled: true, audioDeviceId: "mic-1" });
    const [peer1, peer2, peer3, peer4] = peerFactory.createdPeers;
    expect(peer3._senders.filter((s) => s.track?.kind === "audio")).toHaveLength(0);

    findButtonByText(tree, "⚙️ Select devices")!.props.onClick();
    tree = env.render();
    findSelectById(tree, "incall-mic-select")!.props.onChange({ target: { value: "mic-2" } });
    tree = await env.flushMicrotasksAndRender();

    expect(switchTrack.stop).toHaveBeenCalledTimes(1);
    expect(peer1._senders[0].track).toBe(initialTrack);
    expect(peer2._senders[0].track).toBe(initialTrack);
    expect(peer3._senders.find((s) => s.track === initialTrack)).toBeDefined();
    expect(peer4._senders[0].track).toBe(initialTrack);
    expect(initialTrack.enabled).toBe(true);
    expect(findButtonByText(tree, "Mute microphone")).toBeDefined();
  });

  it("20. reconciles a participant joining mid-publish before stopping previous audio tracks", async () => {
    const initialTrack = createMockTrack({ id: "mic-old-before-join", deviceId: "mic-1" });
    const switchedTrack = createMockTrack({ id: "mic-new-after-join", deviceId: "mic-2" });
    const getUserMedia = vi.fn()
      .mockResolvedValueOnce(new MockMediaStream([initialTrack]))
      .mockResolvedValueOnce(new MockMediaStream([switchedTrack]));

    let releaseSwitchReplace!: () => void;
    const replaceGate = new Promise<void>((resolve) => { releaseSwitchReplace = resolve; });
    let joinedMidFlight = false;
    let envRef!: ReturnType<typeof setupEnvironment>;

    const peerFactory = createMockPeerFactory([
      {
        onReplaceTrack: async (track, defaultImpl) => {
          if (track === switchedTrack && !joinedMidFlight) {
            joinedMidFlight = true;
            // Peer 2 joins while Peer 1's mic-switch replaceTrack is still in flight; initialTrack is still live
            envRef.pushServerState([
              { userId: "user-local", name: "Alice", muted: false, cameraOff: true },
              { userId: "user-remote", name: "Bob", muted: false, cameraOff: true },
              { userId: "user-late", name: "Dave", muted: false, cameraOff: true },
            ]);
            await replaceGate;
          }
          return defaultImpl();
        },
      },
      {},
    ]);
    const env = setupEnvironment({
      getUserMedia,
      peerFactory,
      enumerateDevices: vi.fn().mockResolvedValue([
        { kind: "audioinput", deviceId: "mic-1", label: "Mic 1", groupId: "g1" },
        { kind: "audioinput", deviceId: "mic-2", label: "Mic 2", groupId: "g2" },
      ]),
    });
    envRef = env;

    let tree = await env.joinP2PCall({ cameraEnabled: false, microphoneEnabled: true, audioDeviceId: "mic-1" });
    expect(peerFactory.createdPeers).toHaveLength(1);

    findButtonByText(tree, "⚙️ Select devices")!.props.onClick();
    tree = env.render();
    findSelectById(tree, "incall-mic-select")!.props.onChange({ target: { value: "mic-2" } });
    tree = await env.flushMicrotasksAndRender(20);

    // Late peer joined while old track was still alive; old track must not be stopped yet
    expect(peerFactory.createdPeers).toHaveLength(2);
    const latePeer = peerFactory.createdPeers[1];
    expect(latePeer._senders[0].track).toBe(initialTrack);
    expect(initialTrack.stop).not.toHaveBeenCalled();

    releaseSwitchReplace();
    tree = await env.flushMicrotasksAndRender();

    expect(peerFactory.createdPeers[0]._senders[0].track).toBe(switchedTrack);
    expect(latePeer._senders[0].track).toBe(switchedTrack);
    expect(initialTrack.stop).toHaveBeenCalledTimes(1);
    expect(switchedTrack.readyState).toBe("live");
  });

  it("21. queued renegotiation does not complete early and handles subsequent answer success and offer failure", async () => {
    const blockedErr = Object.assign(new Error("Initially blocked"), { name: "NotAllowedError" });
    const micTrack = createMockTrack({ id: "mic-queued-1", deviceId: "mic-1" });
    const getUserMedia = vi.fn()
      .mockRejectedValueOnce(blockedErr)
      .mockResolvedValueOnce(new MockMediaStream([micTrack]));

    const peerFactory = createMockPeerFactory([
      { recvOnlyAudioTransceiver: true },
      { noAudioSender: true },
    ]);
    const env = setupEnvironment({ getUserMedia, peerFactory, deferAnswer: true });

    let tree = await env.joinP2PCall({ cameraEnabled: false, microphoneEnabled: false });
    const peer = peerFactory.createdPeers[0];

    // Put recreated peer (noAudioSender) into have-local-offer via an initial OFFER
    env.pushSignal({ fromUserId: "user-remote", kind: "PARTICIPANT_JOINED", payload: {} });
    tree = await env.flushMicrotasksAndRender(20);
    // PARTICIPANT_JOINED created a new peer with signalingState have-local-offer waiting for ANSWER
    const activePeer = peerFactory.createdPeers.at(-1)!;
    expect(activePeer.signalingState).toBe("have-local-offer");
    expect(activePeer._senders.filter((s) => s.track?.kind === "audio")).toHaveLength(0);
    const offersBeforeUnmute = env.sentSignals.filter((s) => s.kind === "OFFER").length;

    // 1. Failing queued renegotiation: queue unmute behind in-flight offer, then reject flushed OFFER POST
    findButtonByText(tree, "Turn microphone on")!.props.onClick();
    tree = await env.flushMicrotasksAndRender(20);
    // Must STILL be muted while queued offer has not been sent!
    expect(findButtonByText(tree, "Turn microphone on")).toBeDefined();
    expect(env.sentSignals.filter((s) => s.kind === "OFFER")).toHaveLength(offersBeforeUnmute);

    const baseImpl = apiMock.handler.getMockImplementation()!;
    let failNextOffer = true;
    apiMock.handler.mockImplementation(async (path: string, tokenArg: string, init?: RequestInit) => {
      if (path === "/calls/ROOM-MIC-1/signals" && init?.method === "POST" && failNextOffer) {
        const body = JSON.parse(String(init.body ?? "{}")) as { kind?: string };
        if (body.kind === "OFFER") {
          failNextOffer = false;
          throw new Error("Queued offer HTTP failure");
        }
      }
      return baseImpl(path, tokenArg, init);
    });

    // Deliver ANSWER via WS first, then force next OFFER onto HTTP fallback so mockImplementation rejects it
    const deliverInitialPromise = Promise.resolve().then(() => {
      env.deliverAnswer("user-remote");
      env.closeWsForHttpFallback();
    });
    await deliverInitialPromise;
    tree = await env.flushMicrotasksAndRender();

    expect(micTrack.stop).toHaveBeenCalledTimes(1);
    expect(findButtonByText(tree, "Turn microphone on")).toBeDefined();
    expect(findAlerts(tree).join(" ")).toContain("renegotiate");

    // 2. Succeeding queued renegotiation: queue another unmute while peer is back in have-local-offer with recvonly audio
    const retryTrack = createMockTrack({ id: "mic-queued-ok", deviceId: "mic-1" });
    getUserMedia.mockResolvedValueOnce(new MockMediaStream([retryTrack]));
    const audioTransceiver = activePeer._transceivers.find((t) => t.receiver.track.kind === "audio")!;
    audioTransceiver.direction = "recvonly";
    audioTransceiver.currentDirection = "recvonly";
    await activePeer.setLocalDescription({ type: "offer", sdp: "v=0\r\nm=audio 9\r\n" } as RTCSessionDescriptionInit);
    expect(activePeer.signalingState).toBe("have-local-offer");

    findButtonByText(tree, "Turn microphone on")!.props.onClick();
    tree = await env.flushMicrotasksAndRender(15);
    expect(findButtonByText(tree, "Turn microphone on")).toBeDefined();

    // Return signalingState to stable via ANSWER -> flushes queued OFFER cleanly and enables UI + state sync
    env.setDeferAnswer(false);
    await activePeer.setRemoteDescription({ type: "answer", sdp: "v=0\r\n" });
    tree = await env.flushMicrotasksAndRender(20);
    env.runIntervals();
    tree = await env.flushMicrotasksAndRender(25);

    expect(activePeer.signalingState).toBe("stable");
    expect(activePeer._senders.find((s) => s.track === retryTrack)).toBeDefined();
    expect(findButtonByText(tree, "Mute microphone")).toBeDefined();
    expect(env.statePatchCalls.at(-1)).toEqual({ muted: false });
    void peer;
  });

  it("22. verifies and repairs missing/unnegotiated audio even when outbound video traffic is active", async () => {
    vi.useFakeTimers();
    try {
      const micTrack = createMockTrack({ id: "mic-with-video", deviceId: "mic-1" });
      const camTrack = createMockTrack({ id: "cam-with-audio", kind: "video", deviceId: "cam-1" });
      const getUserMedia = vi.fn().mockResolvedValue(new MockMediaStream([micTrack, camTrack]));
      const peerFactory = createMockPeerFactory([{}]);
      const env = setupEnvironment({ getUserMedia, peerFactory });

      await env.joinP2PCall({ cameraEnabled: true, microphoneEnabled: true });
      const peer = peerFactory.createdPeers[0];
      expect(peer._transceivers[0].receiver.track.kind).toBe("audio");

      // Simulate audio transceiver still stuck at recvonly while video is already sending 24KB
      peer._transceivers[0].direction = "recvonly";
      peer._transceivers[0].currentDirection = "recvonly";
      peer._setStats([
        { type: "outbound-rtp", kind: "video", bytesSent: 24_000, packetsSent: 120 },
        { type: "outbound-rtp", kind: "audio", bytesSent: 0, packetsSent: 0 },
      ]);
      const offersBeforeVerify = env.sentSignals.filter((s) => s.kind === "OFFER").length;

      // Trigger peer connected event -> schedules schedulePeerMediaVerification(remoteUserId, peer, 1_500)
      peer._setStates({ connectionState: "connected", iceConnectionState: "connected", signalingState: "stable" });
      await vi.advanceTimersByTimeAsync(1_600);
      await env.flushMicrotasksAndRender(20);

      expect(env.sentSignals.filter((s) => s.kind === "OFFER").length).toBeGreaterThan(offersBeforeVerify);
    } finally {
      vi.useRealTimers();
    }
  });

  it("23. triggers pending microphone recovery on devicechange when activeMicId is empty", async () => {
    const initialTrack = createMockTrack({ id: "mic-default-empty-id" }); // no deviceId -> activeMicId stays ""
    const restoredTrack = createMockTrack({ id: "mic-newly-plugged", deviceId: "usb-mic-new" });
    const getUserMedia = vi.fn()
      .mockResolvedValueOnce(new MockMediaStream([initialTrack]))
      .mockRejectedValueOnce(Object.assign(new Error("No mic plugged yet"), { name: "NotFoundError" }))
      .mockResolvedValueOnce(new MockMediaStream([restoredTrack]));
    const enumerateDevices = vi.fn()
      .mockResolvedValueOnce([])
      .mockResolvedValue([{ kind: "audioinput", deviceId: "usb-mic-new", label: "New USB Mic", groupId: "g1" }]);

    const peerFactory = createMockPeerFactory([{}]);
    const env = setupEnvironment({ getUserMedia, enumerateDevices, peerFactory });

    let tree = await env.joinP2PCall({ cameraEnabled: false, microphoneEnabled: true });
    const peer = peerFactory.createdPeers[0];

    // Mic dies while no device is available -> activeMicId is "", recovery remains pending
    initialTrack._triggerEnded();
    tree = await env.flushMicrotasksAndRender(20);
    expect(findButtonByText(tree, "Turn microphone on")).toBeDefined();

    // User plugs in a USB mic -> devicechange fires with activeMicId === "" and restores mic
    env.triggerDeviceChange();
    tree = await env.flushMicrotasksAndRender(25);

    expect(peer._senders[0].track).toBe(restoredTrack);
    expect(findButtonByText(tree, "Mute microphone")).toBeDefined();
    expect(findParticipantRowText(tree, "Alice")).toContain("Microphone: On");
  });

  it("24. reconciles forced MUTE_REQUEST when an unmute PATCH was still in flight on the wire", async () => {
    const blockedErr = Object.assign(new Error("Initially blocked"), { name: "NotAllowedError" });
    const micTrack = createMockTrack({ id: "mic-forced-race", deviceId: "mic-1" });
    const getUserMedia = vi.fn()
      .mockRejectedValueOnce(blockedErr)
      .mockResolvedValueOnce(new MockMediaStream([micTrack]));
    const peerFactory = createMockPeerFactory([{}]);
    const env = setupEnvironment({ getUserMedia, peerFactory });

    let tree = await env.joinP2PCall({ cameraEnabled: false, microphoneEnabled: false });

    // Intercept the unmute PATCH so it stays in flight while host sends forced MUTE_REQUEST
    let resolveLateUnmutePatch!: () => void;
    const lateUnmuteGate = new Promise<void>((resolve) => { resolveLateUnmutePatch = resolve; });
    const baseImpl = apiMock.handler.getMockImplementation()!;
    let holdFirstUnmutePatch = true;
    apiMock.handler.mockImplementation(async (path: string, tokenArg: string, init?: RequestInit) => {
      if (path === "/calls/ROOM-MIC-1/state" && init?.method === "PATCH") {
        const body = JSON.parse(String(init.body ?? "{}")) as { muted?: boolean };
        if (body.muted === false && holdFirstUnmutePatch) {
          holdFirstUnmutePatch = false;
          await lateUnmuteGate;
          return baseImpl(path, tokenArg, init);
        }
      }
      return baseImpl(path, tokenArg, init);
    });

    // User unmutes -> unmute PATCH is now in flight
    findButtonByText(tree, "Turn microphone on")!.props.onClick();
    tree = await env.flushMicrotasksAndRender(15);
    expect(findButtonByText(tree, "Mute microphone")).toBeDefined();

    // Host sends forced mute before the unmute PATCH resolves
    env.pushSignal({
      fromUserId: "user-remote",
      kind: "MUTE_REQUEST",
      payload: { forced: true },
    });
    tree = await env.flushMicrotasksAndRender(20);
    expect(micTrack.enabled).toBe(false);
    expect(findButtonByText(tree, "Turn microphone on")).toBeDefined();

    // Late unmute PATCH reaches server and returns { muted: false }, then polling/WS pushes muted: false
    resolveLateUnmutePatch();
    tree = await env.flushMicrotasksAndRender(25);

    expect(micTrack.enabled).toBe(false);
    expect(findButtonByText(tree, "Turn microphone on")).toBeDefined();
    expect(findGridProps(tree)!.participants.find((p) => p.isLocal)!.isMuted).toBe(true);
    expect(findParticipantRowText(tree, "Alice")).toContain("Microphone: Muted");
    expect(env.statePatchCalls.at(-1)).toEqual({ muted: true });
  });

  it("25. prevents WebSocket/HTTP state polling from overwriting authoritative local mute state after failed PATCH and bounds reconciliation", async () => {
    const micTrack = createMockTrack({ id: "mic-patch-fail", deviceId: "mic-1" });
    const getUserMedia = vi.fn().mockResolvedValue(new MockMediaStream([micTrack]));
    const peerFactory = createMockPeerFactory([{}]);
    const env = setupEnvironment({ getUserMedia, peerFactory });

    let tree = await env.joinP2PCall({ cameraEnabled: false, microphoneEnabled: false });
    expect(micTrack.enabled).toBe(false);

    // Fail the unmute state PATCH and subsequent reconciliation retries initially
    const baseImpl = apiMock.handler.getMockImplementation()!;
    let failUnmutePatches = true;
    apiMock.handler.mockImplementation(async (path: string, tokenArg: string, init?: RequestInit) => {
      if (path === "/calls/ROOM-MIC-1/state" && init?.method === "PATCH") {
        const body = JSON.parse(String(init.body ?? "{}")) as { muted?: boolean };
        if (body.muted === false && failUnmutePatches) {
          env.statePatchCalls.push(body);
          throw new Error("Transient 503 during state sync");
        }
      }
      return baseImpl(path, tokenArg, init);
    });

    findButtonByText(tree, "Turn microphone on")!.props.onClick();
    tree = await env.flushMicrotasksAndRender(20);
    expect(findButtonByText(tree, "Mute microphone")).toBeDefined();
    expect(findAlerts(tree).join(" ")).toContain("changed locally");

    // Stale WS STATE updates carrying server's old muted: true must NOT overwrite UI back to Muted
    env.pushServerState([
      { userId: "user-local", name: "Alice", muted: true, cameraOff: true },
      { userId: "user-remote", name: "Bob", muted: false, cameraOff: true },
    ]);
    tree = await env.flushMicrotasksAndRender(20);
    expect(findButtonByText(tree, "Mute microphone")).toBeDefined();
    expect(findGridProps(tree)!.participants.find((p) => p.isLocal)!.isMuted).toBe(false);
    expect(findParticipantRowText(tree, "Alice")).toContain("Microphone: On");

    // Repeated server polls with stale muted: true are bounded (no infinite PATCH loop!)
    const patchesAfterFirstReconcile = env.statePatchCalls.filter((p) => p.muted === false).length;
    for (let i = 0; i < 5; i += 1) {
      env.pushServerState([
        { userId: "user-local", name: "Alice", muted: true, cameraOff: true },
        { userId: "user-remote", name: "Bob", muted: false, cameraOff: true },
      ]);
      tree = await env.flushMicrotasksAndRender(15);
    }
    const patchesAfterRepeatedPolls = env.statePatchCalls.filter((p) => p.muted === false).length;
    expect(patchesAfterRepeatedPolls - patchesAfterFirstReconcile).toBeLessThanOrEqual(2);
    expect(findParticipantRowText(tree, "Alice")).toContain("Microphone: On");
    expect(findButtonByText(tree, "Mute microphone")).toBeDefined();
  });

  it("26 (reg 1). coalesces forced mute strictly after an older in-flight unmute PATCH settles", async () => {
    const blockedErr = Object.assign(new Error("Initially blocked"), { name: "NotAllowedError" });
    const micTrack = createMockTrack({ id: "mic-order-race", deviceId: "mic-1" });
    const getUserMedia = vi.fn()
      .mockRejectedValueOnce(blockedErr)
      .mockResolvedValueOnce(new MockMediaStream([micTrack]));
    const peerFactory = createMockPeerFactory([{}]);
    const env = setupEnvironment({ getUserMedia, peerFactory });

    let tree = await env.joinP2PCall({ cameraEnabled: false, microphoneEnabled: false });

    const baseImpl = apiMock.handler.getMockImplementation()!;
    let resolveDelayedUnmutePatch!: () => void;
    const unmutePatchGate = new Promise<void>((resolve) => { resolveDelayedUnmutePatch = resolve; });
    let holdFirstUnmutePatch = true;
    let inFlightPatchCount = 0;
    let maxConcurrentPatchCount = 0;
    const patchWireSequence: Array<{ muted?: boolean }> = [];

    apiMock.handler.mockImplementation(async (path: string, tokenArg: string, init?: RequestInit) => {
      if (path === "/calls/ROOM-MIC-1/state" && init?.method === "PATCH") {
        inFlightPatchCount += 1;
        maxConcurrentPatchCount = Math.max(maxConcurrentPatchCount, inFlightPatchCount);
        const body = JSON.parse(String(init.body ?? "{}")) as { muted?: boolean };
        try {
          if (body.muted === false && holdFirstUnmutePatch) {
            holdFirstUnmutePatch = false;
            await unmutePatchGate;
          }
          patchWireSequence.push(body);
          return await baseImpl(path, tokenArg, init);
        } finally {
          inFlightPatchCount -= 1;
        }
      }
      return baseImpl(path, tokenArg, init);
    });

    // 1. User unmutes -> unmute PATCH is in flight on the wire
    findButtonByText(tree, "Turn microphone on")!.props.onClick();
    tree = await env.flushMicrotasksAndRender(20);
    expect(findButtonByText(tree, "Mute microphone")).toBeDefined();
    expect(inFlightPatchCount).toBe(1);

    // 2. Host sends forced MUTE_REQUEST while { muted: false } is still in flight
    env.pushSignal({
      fromUserId: "user-remote",
      kind: "MUTE_REQUEST",
      payload: { forced: true },
    });
    tree = await env.flushMicrotasksAndRender(20);
    expect(micTrack.enabled).toBe(false);
    expect(findButtonByText(tree, "Turn microphone on")).toBeDefined();
    // Single-flight queue must NOT dispatch { muted: true } concurrently before { muted: false } settles
    expect(inFlightPatchCount).toBe(1);
    expect(patchWireSequence).toEqual([]);

    // 3. Release older { muted: false } PATCH -> response returns, then coalesced { muted: true } executes
    resolveDelayedUnmutePatch();
    tree = await env.flushMicrotasksAndRender(30);

    expect(maxConcurrentPatchCount).toBe(1);
    expect(patchWireSequence.at(-2)).toEqual({ muted: false });
    expect(patchWireSequence.at(-1)).toEqual({ muted: true });
    expect(env.participants.find((p) => p.userId === "user-local")!.muted).toBe(true);
    expect(findButtonByText(tree, "Turn microphone on")).toBeDefined();
    expect(findGridProps(tree)!.participants.find((p) => p.isLocal)!.isMuted).toBe(true);
    expect(findParticipantRowText(tree, "Alice")).toContain("Microphone: Muted");
    expect(peerFactory.createdPeers[0].signalingState).toBe("stable");
  });

  it("27 (reg 2). audio ending during an in-flight unmute PATCH invalidates opGen and prevents stale response overwrite", async () => {
    const blockedErr = Object.assign(new Error("Initially blocked"), { name: "NotAllowedError" });
    const firstTrack = createMockTrack({ id: "mic-end-in-flight", deviceId: "mic-1" });
    const recoveredTrack = createMockTrack({ id: "mic-recovered-later", deviceId: "mic-1" });
    const getUserMedia = vi.fn()
      .mockRejectedValueOnce(blockedErr)
      .mockResolvedValueOnce(new MockMediaStream([firstTrack]))
      .mockResolvedValueOnce(new MockMediaStream([recoveredTrack]));
    const peerFactory = createMockPeerFactory([{}]);
    const env = setupEnvironment({ getUserMedia, peerFactory });

    let tree = await env.joinP2PCall({ cameraEnabled: false, microphoneEnabled: false });

    const baseImpl = apiMock.handler.getMockImplementation()!;
    let releaseUnmutePatch!: () => void;
    const unmutePatchGate = new Promise<void>((resolve) => { releaseUnmutePatch = resolve; });
    let holdUnmutePatch = true;
    const completedPatches: Array<{ muted?: boolean }> = [];

    apiMock.handler.mockImplementation(async (path: string, tokenArg: string, init?: RequestInit) => {
      if (path === "/calls/ROOM-MIC-1/state" && init?.method === "PATCH") {
        const body = JSON.parse(String(init.body ?? "{}")) as { muted?: boolean };
        if (body.muted === false && holdUnmutePatch) {
          holdUnmutePatch = false;
          await unmutePatchGate;
        }
        completedPatches.push(body);
      }
      return baseImpl(path, tokenArg, init);
    });

    findButtonByText(tree, "Turn microphone on")!.props.onClick();
    tree = await env.flushMicrotasksAndRender(20);
    expect(findButtonByText(tree, "Mute microphone")).toBeDefined();

    // Audio track dies while manual unmute's { muted: false } PATCH is still in flight
    firstTrack._triggerEnded();
    tree = await env.flushMicrotasksAndRender(20);
    expect(findButtonByText(tree, "Turn microphone on")).toBeDefined();
    expect(findParticipantRowText(tree, "Alice")).toContain("Microphone: Muted");

    // Stale { muted: false } PATCH settles -> must NOT restore muted:false UI or leave server unmuted
    releaseUnmutePatch();
    tree = await env.flushMicrotasksAndRender(30);

    expect(completedPatches.at(-2)).toEqual({ muted: false });
    expect(completedPatches.at(-1)).toEqual({ muted: true });
    expect(env.participants.find((p) => p.userId === "user-local")!.muted).toBe(true);
    expect(findButtonByText(tree, "Turn microphone on")).toBeDefined();
    expect(findGridProps(tree)!.participants.find((p) => p.isLocal)!.isMuted).toBe(true);

    // Pending recovery retries and succeeds on visibility return
    env.triggerVisibility("visible");
    tree = await env.flushMicrotasksAndRender(30);
    expect(peerFactory.createdPeers[0]._senders[0].track).toBe(recoveredTrack);
    expect(peerFactory.createdPeers[0].signalingState).toBe("stable");
    expect(findButtonByText(tree, "Mute microphone")).toBeDefined();
  });

  it("28 (reg 3). preserves authoritative microphone state across PARTICIPANT_STATE, video PATCH, and rejoin", async () => {
    const micTrack = createMockTrack({ id: "mic-auth-preserve", deviceId: "mic-1" });
    const camTrack = createMockTrack({ id: "cam-auth-preserve", kind: "video", deviceId: "cam-1" });
    const getUserMedia = vi.fn().mockResolvedValue(new MockMediaStream([micTrack, camTrack]));
    const peerFactory = createMockPeerFactory([{}]);
    const env = setupEnvironment({ getUserMedia, peerFactory });

    let tree = await env.joinP2PCall({ cameraEnabled: true, microphoneEnabled: false });

    const baseImpl = apiMock.handler.getMockImplementation()!;
    apiMock.handler.mockImplementation(async (path: string, tokenArg: string, init?: RequestInit) => {
      if (path === "/calls/ROOM-MIC-1/state" && init?.method === "PATCH") {
        const body = JSON.parse(String(init.body ?? "{}")) as { muted?: boolean; cameraOff?: boolean };
        if (body.muted === false) {
          throw new Error("Transient 503 on mic sync");
        }
        // Video PATCH response returns stale server muted:true
        if (body.cameraOff !== undefined) {
          return {
            data: {
              userId: "user-local",
              name: "Alice",
              joinedAt: "2026-12-07T00:00:00.000Z",
              handRaised: false,
              muted: true,
              cameraOff: body.cameraOff,
            },
          };
        }
      }
      if (path === "/calls/ROOM-MIC-1/join" && init?.method === "POST") {
        return {
          data: {
            id: "ROOM-MIC-1",
            title: "Vidora meeting",
            hostId: "user-local",
            host: true,
            startedAt: Date.now(),
            signalCursor: 0,
            chat: [],
            participants: [
              { userId: "user-local", name: "Alice", joinedAt: "2026-12-07T00:00:00.000Z", handRaised: false, muted: true, cameraOff: true },
              { userId: "user-remote", name: "Bob", joinedAt: "2026-12-07T00:00:00.000Z", handRaised: false, muted: false, cameraOff: true },
            ],
          },
        };
      }
      return baseImpl(path, tokenArg, init);
    });

    // Unmute locally (PATCH fails -> authoritative muted = false)
    findButtonByText(tree, "Turn microphone on")!.props.onClick();
    tree = await env.flushMicrotasksAndRender(20);
    expect(findButtonByText(tree, "Mute microphone")).toBeDefined();
    expect(findParticipantRowText(tree, "Alice")).toContain("Microphone: On");

    // 1. Stale PARTICIPANT_STATE carrying muted: true
    env.pushSignal({
      fromUserId: "user-local",
      kind: "PARTICIPANT_STATE",
      payload: {
        userId: "user-local",
        name: "Alice",
        joinedAt: "2026-12-07T00:00:00.000Z",
        handRaised: false,
        muted: true,
        cameraOff: false,
      },
    });
    tree = await env.flushMicrotasksAndRender(20);
    expect(findButtonByText(tree, "Mute microphone")).toBeDefined();
    expect(findParticipantRowText(tree, "Alice")).toContain("Microphone: On");

    // 2. P2P video PATCH returning stale muted: true
    findButtonByText(tree, "Turn camera off")!.props.onClick();
    tree = await env.flushMicrotasksAndRender(20);
    expect(findButtonByText(tree, "Mute microphone")).toBeDefined();
    expect(findGridProps(tree)!.participants.find((p) => p.isLocal)!.isMuted).toBe(false);
    expect(findParticipantRowText(tree, "Alice")).toContain("Microphone: On");

    // 3. Rejoin fallback returning stale muted: true
    const preRejoinPollHandler = apiMock.handler.getMockImplementation()!;
    let triggerRejoinOnce = true;
    apiMock.handler.mockImplementation(async (path: string, tokenArg: string, init?: RequestInit) => {
      if (path === "/calls/ROOM-MIC-1/state" && (!init?.method || init.method === "GET") && triggerRejoinOnce) {
        triggerRejoinOnce = false;
        throw new Error("Join this meeting first.");
      }
      return preRejoinPollHandler(path, tokenArg, init);
    });
    env.runIntervals();
    tree = await env.flushMicrotasksAndRender(30);
    expect(findButtonByText(tree, "Mute microphone")).toBeDefined();
    expect(findGridProps(tree)!.participants.find((p) => p.isLocal)!.isMuted).toBe(false);
    expect(findParticipantRowText(tree, "Alice")).toContain("Microphone: On");
  });

  it("29 (reg 4). updates authoritative muted state when audio ends while page is hidden and recovers when visible", async () => {
    const initialTrack = createMockTrack({ id: "mic-before-hidden", deviceId: "mic-1" });
    const recoveredTrack = createMockTrack({ id: "mic-after-hidden", deviceId: "mic-1" });
    const getUserMedia = vi.fn()
      .mockResolvedValueOnce(new MockMediaStream([initialTrack]))
      .mockResolvedValueOnce(new MockMediaStream([recoveredTrack]));
    const peerFactory = createMockPeerFactory([{}]);
    const env = setupEnvironment({ getUserMedia, peerFactory });

    let tree = await env.joinP2PCall({ cameraEnabled: false, microphoneEnabled: true });
    expect(findButtonByText(tree, "Mute microphone")).toBeDefined();
    getUserMedia.mockClear();

    // Tab becomes hidden and audio track dies
    env.triggerVisibility("hidden");
    initialTrack._triggerEnded();
    tree = await env.flushMicrotasksAndRender(20);

    // Does not capture in hidden tab; authoritative UI/server state updated to muted:true
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(findButtonByText(tree, "Turn microphone on")).toBeDefined();
    expect(env.statePatchCalls.at(-1)).toEqual({ muted: true });

    // Stale WS STATE carrying muted:false while still hidden must not overwrite muted UI
    env.pushServerState([
      { userId: "user-local", name: "Alice", muted: false, cameraOff: true },
      { userId: "user-remote", name: "Bob", muted: false, cameraOff: true },
    ]);
    tree = await env.flushMicrotasksAndRender(20);
    expect(findButtonByText(tree, "Turn microphone on")).toBeDefined();
    expect(findGridProps(tree)!.participants.find((p) => p.isLocal)!.isMuted).toBe(true);
    expect(findParticipantRowText(tree, "Alice")).toContain("Microphone: Muted");

    // Returning to visible recovers mic and restores unmuted state
    env.triggerVisibility("visible");
    tree = await env.flushMicrotasksAndRender(30);
    expect(peerFactory.createdPeers[0]._senders[0].track).toBe(recoveredTrack);
    expect(peerFactory.createdPeers[0].signalingState).toBe("stable");
    expect(findButtonByText(tree, "Mute microphone")).toBeDefined();
    expect(env.statePatchCalls.at(-1)).toEqual({ muted: false });
  });

  it("30 (reg 5). restores the prior negotiated transceiver when removeTrack works and stop is unavailable", async () => {
    const workingTrack = createMockTrack({ id: "mic-working-remove", deviceId: "mic-1" });
    const failingSwitchTrack = createMockTrack({ id: "mic-switch-no-stop", deviceId: "mic-2" });
    const getUserMedia = vi.fn()
      .mockResolvedValueOnce(new MockMediaStream([workingTrack]))
      .mockResolvedValueOnce(new MockMediaStream([failingSwitchTrack]));
    const enumerateDevices = vi.fn().mockResolvedValue([
      { kind: "audioinput", deviceId: "mic-1", label: "Mic 1", groupId: "g1" },
      { kind: "audioinput", deviceId: "mic-2", label: "Mic 2", groupId: "g2" },
    ]);

    const behavior: MockPeerBehavior = {};
    const peerFactory = createMockPeerFactory([behavior]);
    const env = setupEnvironment({ getUserMedia, enumerateDevices, peerFactory });

    let tree = await env.joinP2PCall({ cameraEnabled: false, microphoneEnabled: true, audioDeviceId: "mic-1" });
    const peer = peerFactory.createdPeers[0];
    expect(peer._senders[0].track).toBe(workingTrack);
    const negotiatedAudioTransceiver = peer.getTransceivers().find((transceiver) => transceiver.sender === peer._senders[0])!;
    negotiatedAudioTransceiver.mid = "0";
    negotiatedAudioTransceiver.currentDirection = "sendrecv";
    negotiatedAudioTransceiver.direction = "sendrecv";

    // Enable removeTrack fallback while disabling transceiver.stop and failing renegotiation OFFER
    behavior.replaceError = new Error("replaceTrack unsupported on sender");
    peer._transceivers[0].stop = undefined as unknown as ReturnType<typeof vi.fn>;
    env.closeWsForHttpFallback();
    const baseImpl = apiMock.handler.getMockImplementation()!;
    apiMock.handler.mockImplementation(async (path: string, tokenArg: string, init?: RequestInit) => {
      if (path === "/calls/ROOM-MIC-1/signals" && init?.method === "POST") {
        const body = JSON.parse(String(init.body ?? "{}")) as { kind?: string };
        if (body.kind === "OFFER") {
          throw new Error("Renegotiation failed during switch");
        }
      }
      return baseImpl(path, tokenArg, init);
    });

    findButtonByText(tree, "⚙️ Select devices")!.props.onClick();
    tree = env.render();
    findSelectById(tree, "incall-mic-select")!.props.onChange({ target: { value: "mic-2" } });
    tree = await env.flushMicrotasksAndRender();

    expect(peer.removeTrack).toHaveBeenCalledTimes(1);
    expect(peer.addTrack).toHaveBeenCalled();
    expect(failingSwitchTrack.stop).toHaveBeenCalledTimes(1);
    expect(workingTrack.stop).not.toHaveBeenCalled();
    expect(workingTrack.enabled).toBe(true);
    expect(peer._senders[0].track).toBe(workingTrack);
    expect(peer.signalingState).toBe("stable");
    expect(findButtonByText(tree, "Mute microphone")).toBeDefined();
    expect(env.participants.find((participant) => participant.userId === "user-local")!.muted).toBe(false);
  });

  it("30a. stops the old transceiver, attempts rollback renegotiation, and keeps UI muted when recovery fails", async () => {
    const workingTrack = createMockTrack({ id: "mic-stop-rollback-old", deviceId: "mic-1" });
    const replacementTrack = createMockTrack({ id: "mic-stop-rollback-new", deviceId: "mic-2" });
    const getUserMedia = vi.fn()
      .mockResolvedValueOnce(new MockMediaStream([workingTrack]))
      .mockResolvedValueOnce(new MockMediaStream([replacementTrack]));
    const enumerateDevices = vi.fn().mockResolvedValue([
      { kind: "audioinput", deviceId: "mic-1", label: "Mic 1", groupId: "g1" },
      { kind: "audioinput", deviceId: "mic-2", label: "Mic 2", groupId: "g2" },
    ]);
    const behavior: MockPeerBehavior = { noReuseRemovedSender: true };
    const peerFactory = createMockPeerFactory([behavior]);
    const env = setupEnvironment({ getUserMedia, enumerateDevices, peerFactory });

    let tree = await env.joinP2PCall({ cameraEnabled: false, microphoneEnabled: true, audioDeviceId: "mic-1" });
    const peer = peerFactory.createdPeers[0];
    const oldTransceiver = peer._transceivers[0];
    behavior.replaceError = new Error("replaceTrack unsupported on sender");
    env.closeWsForHttpFallback();
    const baseImpl = apiMock.handler.getMockImplementation()!;
    let offerAttempts = 0;
    apiMock.handler.mockImplementation(async (path: string, tokenArg: string, init?: RequestInit) => {
      if (path === "/calls/ROOM-MIC-1/signals" && init?.method === "POST") {
        const body = JSON.parse(String(init.body ?? "{}")) as { kind?: string };
        if (body.kind === "OFFER") {
          offerAttempts += 1;
          throw new Error("Renegotiation unavailable during replacement and rollback");
        }
      }
      return baseImpl(path, tokenArg, init);
    });

    findButtonContainingText(tree, "Select devices")!.props.onClick();
    tree = env.render();
    findSelectById(tree, "incall-mic-select")!.props.onChange({ target: { value: "mic-2" } });
    tree = await env.flushMicrotasksAndRender(35);

    expect(peer.removeTrack).toHaveBeenCalled();
    expect(oldTransceiver.stop).toHaveBeenCalledOnce();
    expect(offerAttempts).toBeGreaterThanOrEqual(3);
    expect(replacementTrack.stop).toHaveBeenCalledOnce();
    expect(workingTrack.stop).not.toHaveBeenCalled();
    expect(workingTrack.enabled).toBe(false);
    expect(findButtonByText(tree, "Turn microphone on")).toBeDefined();
    expect(findButtonByText(tree, "Mute microphone")).toBeUndefined();
    expect(env.statePatchCalls.at(-1)).toEqual({ muted: true });
    const liveAudioSenders = peer.getSenders().filter((sender, index) =>
      peer.getTransceivers()[index]?.direction !== "stopped" &&
      peer.getTransceivers()[index]?.currentDirection !== "stopped" &&
      sender.track?.kind === "audio",
    );
    expect(liveAudioSenders).toHaveLength(1);
    expect(liveAudioSenders[0].track).toBe(workingTrack);
  });

  it("31 (reg 6). never restores an enabled old track when MUTE_REQUEST cancels during lagging-peer reconciliation", async () => {
    const workingTrack = createMockTrack({ id: "mic-prev-live", deviceId: "mic-1" });
    const switchedTrack = createMockTrack({ id: "mic-switch-lagging", deviceId: "mic-2" });
    const getUserMedia = vi.fn()
      .mockResolvedValueOnce(new MockMediaStream([workingTrack]))
      .mockResolvedValueOnce(new MockMediaStream([switchedTrack]));
    const enumerateDevices = vi.fn().mockResolvedValue([
      { kind: "audioinput", deviceId: "mic-1", label: "Mic 1", groupId: "g1" },
      { kind: "audioinput", deviceId: "mic-2", label: "Mic 2", groupId: "g2" },
    ]);

    let releasePeer2Offer!: () => void;
    const peer2OfferGate = new Promise<void>((resolve) => { releasePeer2Offer = resolve; });
    let holdPeer2LaggingOffer = false;
    let peer2Joined = false;
    let envRef!: ReturnType<typeof setupEnvironment>;

    const peerFactory = createMockPeerFactory([
      {
        onReplaceTrack: async (track, defaultImpl) => {
          await defaultImpl();
          if (track === switchedTrack && !peer2Joined) {
            peer2Joined = true;
            // Peer 2 joins while Peer 1 is finishing initialPublish -> forces laggingPublish on Peer 2
            envRef.pushServerState([
              { userId: "user-local", name: "Alice", muted: false, cameraOff: true },
              { userId: "user-remote", name: "Bob", muted: false, cameraOff: true },
              { userId: "user-remote-2", name: "Carol", muted: false, cameraOff: true },
            ]);
          }
        },
      },
      {
        onReplaceTrack: async (track, defaultImpl) => {
          await defaultImpl();
          if (track === switchedTrack) {
            const targetPeer = peerFactory.createdPeers[1];
            const audioTransceiver = targetPeer._transceivers.find((t) => t.receiver.track.kind === "audio");
            if (audioTransceiver) {
              // Ensure laggingPublish requires renegotiation so OFFER runs and pauses on peer2OfferGate
              audioTransceiver.direction = "recvonly";
              audioTransceiver.currentDirection = "recvonly";
            }
            holdPeer2LaggingOffer = true;
          }
        },
      },
    ]);

    const env = setupEnvironment({
      getUserMedia,
      enumerateDevices,
      peerFactory,
      onOfferSent: async (toUserId) => {
        if (toUserId === "user-remote-2" && holdPeer2LaggingOffer) {
          holdPeer2LaggingOffer = false;
          await peer2OfferGate;
        }
      },
    });
    envRef = env;

    let tree = await env.joinP2PCall({ cameraEnabled: false, microphoneEnabled: true, audioDeviceId: "mic-1" });
    expect(peerFactory.createdPeers).toHaveLength(1);

    findButtonByText(tree, "⚙️ Select devices")!.props.onClick();
    tree = env.render();
    findSelectById(tree, "incall-mic-select")!.props.onChange({ target: { value: "mic-2" } });
    tree = await env.flushMicrotasksAndRender(25);
    expect(peerFactory.createdPeers).toHaveLength(2);

    // Host forces mute WHILE laggingPublish for Peer 2 is awaiting renegotiation
    env.pushSignal({
      fromUserId: "user-remote",
      kind: "MUTE_REQUEST",
      payload: { forced: true },
    });
    tree = await env.flushMicrotasksAndRender(20);

    // Release Peer 2 lagging renegotiation -> laggingPublish aborts and rolls back
    releasePeer2Offer();
    tree = await env.flushMicrotasksAndRender(35);

    expect(switchedTrack.stop).toHaveBeenCalledTimes(1);
    expect(workingTrack.enabled).toBe(false);
    expect(peerFactory.createdPeers[0]._senders[0].track).toBe(workingTrack);
    expect(peerFactory.createdPeers[0].signalingState).toBe("stable");
    expect(peerFactory.createdPeers[1].signalingState).toBe("stable");
    expect(findButtonByText(tree, "Turn microphone on")).toBeDefined();
    expect(findGridProps(tree)!.participants.find((p) => p.isLocal)!.isMuted).toBe(true);
    expect(env.participants.find((p) => p.userId === "user-local")!.muted).toBe(true);
  });

  it("32 (reg 7). rolls back a late peer created during failing laggingPublish before stopping captured track", async () => {
    const workingTrack = createMockTrack({ id: "mic-base-live", deviceId: "mic-1" });
    const failingSwitchTrack = createMockTrack({ id: "mic-switch-abort", deviceId: "mic-2" });
    const getUserMedia = vi.fn()
      .mockResolvedValueOnce(new MockMediaStream([workingTrack]))
      .mockResolvedValueOnce(new MockMediaStream([failingSwitchTrack]));
    const enumerateDevices = vi.fn().mockResolvedValue([
      { kind: "audioinput", deviceId: "mic-1", label: "Mic 1", groupId: "g1" },
      { kind: "audioinput", deviceId: "mic-2", label: "Mic 2", groupId: "g2" },
    ]);

    let releasePeer2Lagging!: () => void;
    const peer2LaggingGate = new Promise<void>((resolve) => { releasePeer2Lagging = resolve; });
    let triggeredPeer2 = false;
    let triggeredPeer3DuringLagging = false;
    let envRef!: ReturnType<typeof setupEnvironment>;

    const peerFactory = createMockPeerFactory([
      {
        onReplaceTrack: async (track, defaultImpl) => {
          await defaultImpl();
          if (track === failingSwitchTrack && !triggeredPeer2) {
            triggeredPeer2 = true;
            envRef.pushServerState([
              { userId: "user-local", name: "Alice", muted: false, cameraOff: true },
              { userId: "user-remote", name: "Bob", muted: false, cameraOff: true },
              { userId: "user-remote-2", name: "P2", muted: false, cameraOff: true },
            ]);
          }
        },
      },
      {
        disallowStopAndRemove: true,
        onReplaceTrack: async (track, defaultImpl) => {
          if (track === failingSwitchTrack && !triggeredPeer3DuringLagging) {
            triggeredPeer3DuringLagging = true;
            // While P2 laggingPublish is in flight (localStreamRef holds failingSwitchTrack), P3 joins!
            envRef.pushServerState([
              { userId: "user-local", name: "Alice", muted: false, cameraOff: true },
              { userId: "user-remote", name: "Bob", muted: false, cameraOff: true },
              { userId: "user-remote-2", name: "P2", muted: false, cameraOff: true },
              { userId: "user-remote-3", name: "P3", muted: false, cameraOff: true },
            ]);
            await peer2LaggingGate;
            throw new Error("Peer 2 lagging publish failed");
          }
          return defaultImpl();
        },
      },
      {},
    ]);

    const env = setupEnvironment({ getUserMedia, enumerateDevices, peerFactory });
    envRef = env;

    let tree = await env.joinP2PCall({ cameraEnabled: false, microphoneEnabled: true, audioDeviceId: "mic-1" });
    findButtonByText(tree, "⚙️ Select devices")!.props.onClick();
    tree = env.render();
    findSelectById(tree, "incall-mic-select")!.props.onChange({ target: { value: "mic-2" } });
    tree = await env.flushMicrotasksAndRender(25);

    expect(peerFactory.createdPeers).toHaveLength(3);
    const latePeer3 = peerFactory.createdPeers[2];
    // Late peer initially inherited failingSwitchTrack while laggingPublish was in progress
    expect(latePeer3._senders[0].track).toBe(failingSwitchTrack);
    expect(failingSwitchTrack.stop).not.toHaveBeenCalled();

    // Fail P2 laggingPublish -> P1 and late P3 must BOTH be rolled back to workingTrack BEFORE stopping failingSwitchTrack
    releasePeer2Lagging();
    tree = await env.flushMicrotasksAndRender(35);

    expect(failingSwitchTrack.stop).toHaveBeenCalledTimes(1);
    expect(workingTrack.stop).not.toHaveBeenCalled();
    expect(peerFactory.createdPeers[0]._senders[0].track).toBe(workingTrack);
    expect(latePeer3._senders[0].track).toBe(workingTrack);
    expect(latePeer3._senders[0].track!.readyState).toBe("live");
    expect(findButtonByText(tree, "Mute microphone")).toBeDefined();
  });

  it("33 (reg 8). does not stop a newly committed track if cancelled immediately after successful commit", async () => {
    const initialTrack = createMockTrack({ id: "mic-commit-old", deviceId: "mic-1" });
    const committedTrack = createMockTrack({ id: "mic-commit-new", deviceId: "mic-2" });
    let envRef!: ReturnType<typeof setupEnvironment>;

    const origStop = initialTrack.stop;
    initialTrack.stop = vi.fn(() => {
      origStop();
      // Immediately simulate MUTE_REQUEST on the microtask right as queue task commits initialTrack.stop()
      queueMicrotask(() => {
        envRef.pushSignal({
          fromUserId: "user-remote",
          kind: "MUTE_REQUEST",
          payload: { forced: true },
        });
      });
    });

    const getUserMedia = vi.fn()
      .mockResolvedValueOnce(new MockMediaStream([initialTrack]))
      .mockResolvedValueOnce(new MockMediaStream([committedTrack]));
    const enumerateDevices = vi.fn().mockResolvedValue([
      { kind: "audioinput", deviceId: "mic-1", label: "Mic 1", groupId: "g1" },
      { kind: "audioinput", deviceId: "mic-2", label: "Mic 2", groupId: "g2" },
    ]);
    const peerFactory = createMockPeerFactory([{}]);
    const env = setupEnvironment({ getUserMedia, enumerateDevices, peerFactory });
    envRef = env;

    let tree = await env.joinP2PCall({ cameraEnabled: false, microphoneEnabled: true, audioDeviceId: "mic-1" });

    findButtonByText(tree, "⚙️ Select devices")!.props.onClick();
    tree = env.render();
    findSelectById(tree, "incall-mic-select")!.props.onChange({ target: { value: "mic-2" } });
    tree = await env.flushMicrotasksAndRender(30);

    // Newly committed track stayed live (never stopped!) and disabled because of forced MUTE_REQUEST
    expect(initialTrack.stop).toHaveBeenCalledTimes(1);
    expect(committedTrack.stop).not.toHaveBeenCalled();
    expect(committedTrack.readyState).toBe("live");
    expect(committedTrack.enabled).toBe(false);
    expect(peerFactory.createdPeers[0]._senders[0].track).toBe(committedTrack);
    expect(findButtonByText(tree, "Turn microphone on")).toBeDefined();

    // User can immediately unmute reusing the live committed track without recapture
    findButtonByText(tree, "Turn microphone on")!.props.onClick();
    tree = await env.flushMicrotasksAndRender(20);
    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(committedTrack.enabled).toBe(true);
    expect(findButtonByText(tree, "Mute microphone")).toBeDefined();
    expect(peerFactory.createdPeers[0].signalingState).toBe("stable");
  });

  it("34 (reg 9). prioritizes an active unnegotiated audio sender over an empty retired transceiver without creating duplicates", async () => {
    const initialTrack = createMockTrack({ id: "mic-active-unneg", deviceId: "mic-1" });
    const switchedTrack = createMockTrack({ id: "mic-active-switch", deviceId: "mic-2" });
    const getUserMedia = vi.fn()
      .mockResolvedValueOnce(new MockMediaStream([initialTrack]))
      .mockResolvedValueOnce(new MockMediaStream([switchedTrack]));
    const enumerateDevices = vi.fn().mockResolvedValue([
      { kind: "audioinput", deviceId: "mic-1", label: "Mic 1", groupId: "g1" },
      { kind: "audioinput", deviceId: "mic-2", label: "Mic 2", groupId: "g2" },
    ]);

    const peerFactory = createMockPeerFactory([{}]);
    const env = setupEnvironment({ getUserMedia, enumerateDevices, peerFactory });

    let tree = await env.joinP2PCall({ cameraEnabled: false, microphoneEnabled: true, audioDeviceId: "mic-1" });
    const peer = peerFactory.createdPeers[0];

    // Prepend an empty retired recvonly negotiated transceiver ahead of the active unnegotiated sender
    const emptyRetiredSender = {
      track: null,
      replaceTrack: vi.fn(async (t: MediaStreamTrack | null) => { (emptyRetiredSender as { track: MediaStreamTrack | null }).track = t; }),
    } as unknown as MockSender;
    peer._senders.unshift(emptyRetiredSender);
    peer._transceivers.unshift({
      mid: "0",
      stopped: false,
      direction: "recvonly",
      currentDirection: "recvonly",
      sender: emptyRetiredSender,
      receiver: { track: { kind: "audio" } },
      stop: vi.fn(),
    } as unknown as MockTransceiver);
    // Mark active sender transceiver as unnegotiated (mid: null)
    peer._transceivers[1].mid = null;

    findButtonByText(tree, "⚙️ Select devices")!.props.onClick();
    tree = env.render();
    findSelectById(tree, "incall-mic-select")!.props.onChange({ target: { value: "mic-2" } });
    tree = await env.flushMicrotasksAndRender(30);

    const activeAudioSenders = peer.getSenders().filter((s, idx) => peer.getTransceivers()[idx]?.direction !== "stopped" && s.track?.kind === "audio");
    expect(activeAudioSenders).toHaveLength(1);
    expect(activeAudioSenders[0]).not.toBe(emptyRetiredSender);
    expect(activeAudioSenders[0].track).toBe(switchedTrack);
    expect(emptyRetiredSender.track).toBeNull();
    expect(peer.signalingState).toBe("stable");
    expect(findButtonByText(tree, "Mute microphone")).toBeDefined();
  });

  it("35 (reg 10). recovers when the same microphone deviceId reconnects while recovery is pending", async () => {
    const initialTrack = createMockTrack({ id: "mic-same-id-1", deviceId: "usb-mic-1" });
    const reconnectedTrack = createMockTrack({ id: "mic-same-id-2", deviceId: "usb-mic-1" });
    const getUserMedia = vi.fn()
      .mockResolvedValueOnce(new MockMediaStream([initialTrack]))
      .mockRejectedValueOnce(Object.assign(new Error("USB mic missing"), { name: "NotFoundError" }))
      .mockRejectedValueOnce(Object.assign(new Error("No default mic yet"), { name: "NotFoundError" }))
      .mockResolvedValueOnce(new MockMediaStream([reconnectedTrack]));
    const enumerateDevices = vi.fn()
      .mockResolvedValueOnce([{ kind: "audioinput", deviceId: "usb-mic-1", label: "USB Mic", groupId: "g1" }])
      .mockResolvedValue([{ kind: "audioinput", deviceId: "usb-mic-1", label: "USB Mic", groupId: "g1" }]);
    const peerFactory = createMockPeerFactory([{}]);
    const env = setupEnvironment({ getUserMedia, enumerateDevices, peerFactory });

    let tree = await env.joinP2PCall({ cameraEnabled: false, microphoneEnabled: true, audioDeviceId: "usb-mic-1" });
    expect(findSelectById(tree, "incall-mic-select")?.props.value ?? "usb-mic-1").toBe("usb-mic-1");

    // Track ends before devicechange -> activeMicId stays "usb-mic-1", recovery remains pending
    initialTrack._triggerEnded();
    tree = await env.flushMicrotasksAndRender(20);
    expect(findButtonByText(tree, "Turn microphone on")).toBeDefined();

    // Same device ID "usb-mic-1" reconnects via devicechange
    env.triggerDeviceChange();
    tree = await env.flushMicrotasksAndRender(30);

    expect(peerFactory.createdPeers[0]._senders[0].track).toBe(reconnectedTrack);
    expect(peerFactory.createdPeers[0].signalingState).toBe("stable");
    expect(findButtonByText(tree, "Mute microphone")).toBeDefined();
    expect(findParticipantRowText(tree, "Alice")).toContain("Microphone: On");
    expect(env.statePatchCalls.at(-1)).toEqual({ muted: false });
  });

  it("36 (reg 11). coalesces repeated devicechange events without launching overlapping recovery operations", async () => {
    const initialTrack = createMockTrack({ id: "mic-devchange-1", deviceId: "mic-1" });
    const recoveredTrack = createMockTrack({ id: "mic-devchange-2", deviceId: "mic-2" });

    let activeEnumerateCalls = 0;
    let releaseFirstEnumerate!: () => void;
    const enumerateGate = new Promise<void>((resolve) => { releaseFirstEnumerate = resolve; });
    let holdFirstEnumerate = false;

    const enumerateDevices = vi.fn(async () => {
      activeEnumerateCalls += 1;
      try {
        if (holdFirstEnumerate) {
          holdFirstEnumerate = false;
          await enumerateGate;
        }
        return [{ kind: "audioinput", deviceId: "mic-2", label: "New Mic", groupId: "g2" }];
      } finally {
        activeEnumerateCalls -= 1;
      }
    });

    let activeRecoveryCaptures = 0;
    let maxConcurrentRecoveryCaptures = 0;
    let releaseFirstRecoveryCapture!: () => void;
    const recoveryCaptureGate = new Promise<void>((resolve) => { releaseFirstRecoveryCapture = resolve; });
    let holdFirstRecoveryCapture = false;
    const getUserMedia = vi.fn(async () => {
      if (getUserMedia.mock.calls.length === 1) {
        return new MockMediaStream([initialTrack]);
      }
      activeRecoveryCaptures += 1;
      maxConcurrentRecoveryCaptures = Math.max(maxConcurrentRecoveryCaptures, activeRecoveryCaptures);
      try {
        if (holdFirstRecoveryCapture) {
          holdFirstRecoveryCapture = false;
          await recoveryCaptureGate;
        }
        await Promise.resolve();
        return new MockMediaStream([recoveredTrack]);
      } finally {
        activeRecoveryCaptures -= 1;
      }
    });

    const peerFactory = createMockPeerFactory([{}]);
    const env = setupEnvironment({ getUserMedia, enumerateDevices, peerFactory });

    let tree = await env.joinP2PCall({ cameraEnabled: false, microphoneEnabled: true, audioDeviceId: "mic-1" });
    holdFirstEnumerate = true;
    holdFirstRecoveryCapture = true;
    const joinGumCalls = getUserMedia.mock.calls.length;

    // Trigger 3 rapid devicechange events back-to-back while enumerateDevices is still in flight
    env.triggerDeviceChange();
    env.triggerDeviceChange();
    env.triggerDeviceChange();
    await Promise.resolve();
    expect(activeEnumerateCalls).toBe(1);

    releaseFirstEnumerate();
    await env.flushMicrotasksAndRender(10);
    // Fire another devicechange while getUserMedia recovery is still in flight
    env.triggerDeviceChange();
    await env.flushMicrotasksAndRender(10);
    expect(activeRecoveryCaptures).toBe(1);

    releaseFirstRecoveryCapture();
    tree = await env.flushMicrotasksAndRender(35);

    expect(maxConcurrentRecoveryCaptures).toBeLessThanOrEqual(1);
    expect(getUserMedia.mock.calls.length - joinGumCalls).toBe(1);
    expect(peerFactory.createdPeers[0]._senders[0].track).toBe(recoveredTrack);
    expect(peerFactory.createdPeers[0].signalingState).toBe("stable");
    expect(findButtonByText(tree, "Mute microphone")).toBeDefined();
  });

  it("37 (reg 12). bounds failed mute PATCH retries and recovers cleanly once connectivity is restored", async () => {
    const micTrack = createMockTrack({ id: "mic-patch-heal", deviceId: "mic-1" });
    const getUserMedia = vi.fn().mockResolvedValue(new MockMediaStream([micTrack]));
    const peerFactory = createMockPeerFactory([{}]);
    const env = setupEnvironment({ getUserMedia, peerFactory });

    let tree = await env.joinP2PCall({ cameraEnabled: false, microphoneEnabled: false });

    const baseImpl = apiMock.handler.getMockImplementation()!;
    let failAllPatches = true;
    let failedPatchCount = 0;
    apiMock.handler.mockImplementation(async (path: string, tokenArg: string, init?: RequestInit) => {
      if (path === "/calls/ROOM-MIC-1/state" && init?.method === "PATCH" && failAllPatches) {
        failedPatchCount += 1;
        env.statePatchCalls.push(JSON.parse(String(init.body ?? "{}")) as { muted?: boolean });
        throw new Error("Transient 503 outage");
      }
      return baseImpl(path, tokenArg, init);
    });

    // Initial unmute PATCH fails
    findButtonByText(tree, "Turn microphone on")!.props.onClick();
    tree = await env.flushMicrotasksAndRender(20);
    expect(findButtonByText(tree, "Mute microphone")).toBeDefined();

    // Multiple server polls with stale muted:true trigger at most 2 bounded retries (3 total failed attempts)
    for (let i = 0; i < 6; i += 1) {
      env.pushServerState([
        { userId: "user-local", name: "Alice", muted: true, cameraOff: true },
        { userId: "user-remote", name: "Bob", muted: false, cameraOff: true },
      ]);
      tree = await env.flushMicrotasksAndRender(15);
    }
    expect(failedPatchCount).toBe(3);
    expect(findButtonByText(tree, "Mute microphone")).toBeDefined();

    // Service recovers -> subsequent manual mute/unmute resets attempts and synchronizes cleanly
    failAllPatches = false;
    findButtonByText(tree, "Mute microphone")!.props.onClick();
    tree = await env.flushMicrotasksAndRender(20);
    expect(env.participants.find((p) => p.userId === "user-local")!.muted).toBe(true);
    expect(findButtonByText(tree, "Turn microphone on")).toBeDefined();

    findButtonByText(tree, "Turn microphone on")!.props.onClick();
    tree = await env.flushMicrotasksAndRender(20);
    expect(env.participants.find((p) => p.userId === "user-local")!.muted).toBe(false);
    expect(findButtonByText(tree, "Mute microphone")).toBeDefined();
    expect(findParticipantRowText(tree, "Alice")).toContain("Microphone: On");
    expect(peerFactory.createdPeers[0].signalingState).toBe("stable");
  });

  it("38. refresh recovery keeps a muted P2P participant muted without capturing audio, then explicit unmute publishes", async () => {
    const micTrack = createMockTrack({ id: "refresh-muted-mic", deviceId: "mic-1" });
    const getUserMedia = vi.fn().mockResolvedValue(new MockMediaStream([micTrack]));
    const peerFactory = createMockPeerFactory([{}]);
    const env = setupEnvironment({
      getUserMedia,
      peerFactory,
      resumeSavedMeeting: true,
      initialParticipants: [
        { userId: "user-local", name: "Alice", muted: true, cameraOff: true },
        { userId: "user-remote", name: "Bob", muted: false, cameraOff: true },
      ],
    });

    env.render();
    let tree = await env.flushMicrotasksAndRender(35);
    env.runIntervals();
    tree = await env.flushMicrotasksAndRender(20);

    expect(getUserMedia).not.toHaveBeenCalled();
    expect(findButtonByText(tree, "Turn microphone on")).toBeDefined();
    expect(env.statePatchCalls.at(-1)).toEqual({ muted: true, cameraOff: true });
    expect(peerFactory.createdPeers[0].getSenders().filter((sender) => sender.track?.kind === "audio")).toHaveLength(0);

    findButtonByText(tree, "Turn microphone on")!.props.onClick();
    tree = await env.flushMicrotasksAndRender(30);

    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(peerFactory.createdPeers[0].getSenders().some((sender) => sender.track === micTrack)).toBe(true);
    expect(micTrack.enabled).toBe(true);
    expect(env.statePatchCalls.at(-1)).toEqual({ muted: false });
    expect(findButtonByText(tree, "Mute microphone")).toBeDefined();
  });

  it("39. refresh recovery preserves an explicitly unmuted participant", async () => {
    const micTrack = createMockTrack({ id: "refresh-unmuted-mic", deviceId: "mic-1" });
    const getUserMedia = vi.fn().mockResolvedValue(new MockMediaStream([micTrack]));
    const peerFactory = createMockPeerFactory([{}]);
    const env = setupEnvironment({
      getUserMedia,
      peerFactory,
      resumeSavedMeeting: true,
      initialParticipants: [
        { userId: "user-local", name: "Alice", muted: false, cameraOff: true },
        { userId: "user-remote", name: "Bob", muted: false, cameraOff: true },
      ],
    });

    env.render();
    let tree = await env.flushMicrotasksAndRender(35);
    env.runIntervals();
    tree = await env.flushMicrotasksAndRender(20);

    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(micTrack.enabled).toBe(true);
    expect(peerFactory.createdPeers[0].getSenders().some((sender) => sender.track === micTrack)).toBe(true);
    expect(env.statePatchCalls.at(-1)).toEqual({ muted: false, cameraOff: true });
    expect(findButtonByText(tree, "Mute microphone")).toBeDefined();
  });

  it("40. refresh recovery passes server mute state through the LiveKit connection path", async () => {
    const getUserMedia = vi.fn();
    const peerFactory = createMockPeerFactory([{}]);
    const env = setupEnvironment({
      getUserMedia,
      peerFactory,
      resumeSavedMeeting: true,
      initialParticipants: [
        { userId: "user-local", name: "Alice", muted: true, cameraOff: true },
        { userId: "user-remote", name: "Bob", muted: false, cameraOff: true },
      ],
      tokenResponse: {
        token: "livekit-test-token",
        provider: "livekit",
        serverUrl: "wss://livekit.vidora.test",
        roomCode: "ROOM-MIC-1",
        role: "participant",
      },
    });

    env.render();
    const tree = await env.flushMicrotasksAndRender(30);

    expect(livekitMock.instances[0].connect).toHaveBeenCalledWith(
      "wss://livekit.vidora.test",
      "livekit-test-token",
      expect.objectContaining({ microphoneEnabled: false, cameraEnabled: false }),
    );
    expect(livekitMock.micEnabled).toBe(false);
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(env.statePatchCalls.at(-1)).toEqual({ muted: true, cameraOff: true });
    expect(findButtonByText(tree, "Turn microphone on")).toBeDefined();
  });

  it("41. failed explicit unmute after muted refresh stays muted and a later retry succeeds", async () => {
    const micTrack = createMockTrack({ id: "refresh-retry-mic", deviceId: "mic-1" });
    const getUserMedia = vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error("Microphone permission denied"), { name: "NotAllowedError" }))
      .mockResolvedValueOnce(new MockMediaStream([micTrack]));
    const peerFactory = createMockPeerFactory([{}]);
    const env = setupEnvironment({
      getUserMedia,
      peerFactory,
      resumeSavedMeeting: true,
      initialParticipants: [
        { userId: "user-local", name: "Alice", muted: true, cameraOff: true },
        { userId: "user-remote", name: "Bob", muted: false, cameraOff: true },
      ],
    });

    env.render();
    let tree = await env.flushMicrotasksAndRender(30);
    env.runIntervals();
    tree = await env.flushMicrotasksAndRender(20);
    findButtonByText(tree, "Turn microphone on")!.props.onClick();
    tree = await env.flushMicrotasksAndRender(20);

    expect(findButtonByText(tree, "Turn microphone on")).toBeDefined();
    expect(env.participants.find((participant) => participant.userId === "user-local")!.muted).toBe(true);
    expect(env.statePatchCalls.at(-1)).toEqual({ muted: true, cameraOff: true });

    findButtonByText(tree, "Turn microphone on")!.props.onClick();
    tree = await env.flushMicrotasksAndRender(30);

    expect(micTrack.enabled).toBe(true);
    expect(peerFactory.createdPeers[0].getSenders().some((sender) => sender.track === micTrack)).toBe(true);
    expect(env.participants.find((participant) => participant.userId === "user-local")!.muted).toBe(false);
    expect(findButtonByText(tree, "Mute microphone")).toBeDefined();
  });

  it("42. a delayed stale hand-raise response cannot restore muted:true after unmute", async () => {
    const micTrack = createMockTrack({ id: "handraise-unmute-mic", deviceId: "mic-1" });
    const getUserMedia = vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error("Initially blocked"), { name: "NotAllowedError" }))
      .mockResolvedValueOnce(new MockMediaStream([micTrack]));
    const peerFactory = createMockPeerFactory([{}]);
    const env = setupEnvironment({ getUserMedia, peerFactory });
    let tree = await env.joinP2PCall({ cameraEnabled: false, microphoneEnabled: false });

    const baseImpl = apiMock.handler.getMockImplementation()!;
    let releaseHandRaise!: () => void;
    let signalHandRaiseEntered!: () => void;
    const handRaiseGate = new Promise<void>((resolve) => { releaseHandRaise = resolve; });
    const handRaiseEntered = new Promise<void>((resolve) => { signalHandRaiseEntered = resolve; });
    apiMock.handler.mockImplementation(async (path: string, tokenArg: string, init?: RequestInit) => {
      if (path === "/calls/ROOM-MIC-1/state" && init?.method === "PATCH") {
        const patch = JSON.parse(String(init.body ?? "{}")) as { handRaised?: boolean };
        if (patch.handRaised === true) {
          const local = env.participants.find((participant) => participant.userId === "user-local")!;
          const staleResponse = { userId: local.userId, name: local.name, joinedAt: local.joinedAt, muted: local.muted, handRaised: true };
          local.handRaised = true;
          signalHandRaiseEntered();
          await handRaiseGate;
          return { data: staleResponse };
        }
      }
      return baseImpl(path, tokenArg, init);
    });

    findButtonByText(tree, "Raise hand")!.props.onClick();
    await handRaiseEntered;
    findButtonByText(tree, "Turn microphone on")!.props.onClick();
    tree = await env.flushMicrotasksAndRender(25);
    releaseHandRaise();
    tree = await env.flushMicrotasksAndRender(20);

    expect(findButtonByText(tree, "Mute microphone")).toBeDefined();
    expect(findButtonByText(tree, "Lower hand")).toBeDefined();
    expect(findGridProps(tree)!.participants.find((participant) => participant.isLocal)!.isMuted).toBe(false);
    expect(findGridProps(tree)!.participants.find((participant) => participant.isLocal)!.isHandRaised).toBe(true);
    expect(env.participants.find((participant) => participant.userId === "user-local")!.muted).toBe(false);
    expect(findParticipantRowText(tree, "Alice")).toContain("Camera: Off");
  });

  it("43. a delayed stale hand-raise response cannot restore muted:false after mute", async () => {
    const micTrack = createMockTrack({ id: "handraise-mute-mic", deviceId: "mic-1" });
    const getUserMedia = vi.fn().mockResolvedValue(new MockMediaStream([micTrack]));
    const peerFactory = createMockPeerFactory([{}]);
    const env = setupEnvironment({ getUserMedia, peerFactory });
    let tree = await env.joinP2PCall({ cameraEnabled: false, microphoneEnabled: true });

    const baseImpl = apiMock.handler.getMockImplementation()!;
    let releaseHandRaise!: () => void;
    let signalHandRaiseEntered!: () => void;
    const handRaiseGate = new Promise<void>((resolve) => { releaseHandRaise = resolve; });
    const handRaiseEntered = new Promise<void>((resolve) => { signalHandRaiseEntered = resolve; });
    apiMock.handler.mockImplementation(async (path: string, tokenArg: string, init?: RequestInit) => {
      if (path === "/calls/ROOM-MIC-1/state" && init?.method === "PATCH") {
        const patch = JSON.parse(String(init.body ?? "{}")) as { handRaised?: boolean };
        if (patch.handRaised === true) {
          const local = env.participants.find((participant) => participant.userId === "user-local")!;
          const staleResponse = { userId: local.userId, name: local.name, joinedAt: local.joinedAt, muted: local.muted, handRaised: true };
          local.handRaised = true;
          signalHandRaiseEntered();
          await handRaiseGate;
          return { data: staleResponse };
        }
      }
      return baseImpl(path, tokenArg, init);
    });

    findButtonByText(tree, "Raise hand")!.props.onClick();
    await handRaiseEntered;
    findButtonByText(tree, "Mute microphone")!.props.onClick();
    tree = await env.flushMicrotasksAndRender(25);
    releaseHandRaise();
    tree = await env.flushMicrotasksAndRender(20);

    expect(micTrack.enabled).toBe(false);
    expect(findButtonByText(tree, "Turn microphone on")).toBeDefined();
    expect(findButtonByText(tree, "Lower hand")).toBeDefined();
    expect(findGridProps(tree)!.participants.find((participant) => participant.isLocal)!.isMuted).toBe(true);
    expect(findGridProps(tree)!.participants.find((participant) => participant.isLocal)!.isHandRaised).toBe(true);
    expect(env.participants.find((participant) => participant.userId === "user-local")!.muted).toBe(true);
    expect(findParticipantRowText(tree, "Alice")).toContain("Camera: Off");
  });
});
