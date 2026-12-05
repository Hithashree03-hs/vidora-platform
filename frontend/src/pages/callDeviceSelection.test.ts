import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  acquireCameraTrackWithLockRecovery,
  acquireUserMediaWithTimeout,
  buildCameraSwitchConstraints,
  CAMERA_GET_USER_MEDIA_TIMEOUT_MS,
  CAMERA_HARDWARE_RELEASE_RETRY_DELAYS_MS,
  buildMediaConstraints,
  calculateGridColumns,
  CameraSwitchError,
  CameraOperationRegistry,
  canSwitchCameraFacing,
  clearCameraSwitchDiagnostics,
  collectPeerSenderDiagnostics,
  collectVideoOutboundStats,
  classifyCandidatePairPath,
  classifyP2PConnectionQuality,
  describeVideoTrackDiagnostics,
  enumerateCallDevices,
  findVideoRtpSender,
  getCameraSwitchDiagnostics,
  getCameraTrackVerification,
  getParticipantInitials,
  inferCameraFacingMode,
  inspectPeerTransportStats,
  inspectPeerVideoTransceiver,
  isCameraHardwareBusyError,
  isCameraTrackHealthy,
  recordCameraSwitchDiagnostic,
  replaceOutgoingVideoTrackAcrossPeers,
  requestPreviewStream,
  sanitizeCameraDiagnosticError,
  selectCameraCandidatesForFacing,
  selectNextCameraForFacing,
  stopUnusedStreamTracks,
  isUsableCameraTrack,
  waitForCameraTrackReady,
  VideoTrackReplacementError,
} from "./callDeviceSelection";

const callsPageSource = readFileSync(new URL("./CallsPage.tsx", import.meta.url), "utf8");

describe("callDeviceSelection", () => {
  afterEach(() => vi.unstubAllGlobals());

  beforeEach(() => {
    vi.restoreAllMocks();
    if (typeof MediaStream === "undefined") {
      class MockMediaStream {
        getTracks() { return []; }
      }
      vi.stubGlobal("MediaStream", MockMediaStream);
    }
  });

  describe("selected ICE candidate path", () => {
    it("reports TURN when either side of the selected pair uses a relay candidate", () => {
      expect(classifyCandidatePairPath("host", "relay")).toBe("relay");
      expect(classifyCandidatePairPath("relay", "srflx")).toBe("relay");
    });

    it("reports STUN when either side uses a server-reflexive or peer-reflexive candidate", () => {
      expect(classifyCandidatePairPath("host", "srflx")).toBe("server-reflexive");
      expect(classifyCandidatePairPath("host", "prflx")).toBe("peer-reflexive");
    });

    it("reports a direct host pair and leaves missing candidate data unknown", () => {
      expect(classifyCandidatePairPath("host", "host")).toBe("host");
      expect(classifyCandidatePairPath(null, null)).toBe("unknown");
    });
  });

  describe("camera readiness and operation lifecycle", () => {
    it("accepts valid tracks when settings are absent and marks selector evidence separately", () => {
      const track = {
        kind: "video",
        readyState: "live",
        enabled: true,
        muted: false,
        getSettings: () => ({}),
      } as unknown as MediaStreamTrack;
      const request = { facingMode: { exact: "environment" } } as MediaTrackConstraints;

      expect(isUsableCameraTrack(track, request)).toBe(true);
      expect(getCameraTrackVerification(track, request)).toBe("unverified");
      expect(getCameraTrackVerification(track, request, true)).toBe("constraint");
    });

    it("does not treat ended, muted, disabled, or stale camera tracks as healthy output", () => {
      const healthy = { kind: "video", readyState: "live", enabled: true, muted: false } as unknown as MediaStreamTrack;
      const muted = { kind: "video", readyState: "live", enabled: true, muted: true } as unknown as MediaStreamTrack;
      const ended = { kind: "video", readyState: "ended", enabled: true, muted: false } as unknown as MediaStreamTrack;
      const disabled = { kind: "video", readyState: "live", enabled: false, muted: false } as unknown as MediaStreamTrack;

      expect(isCameraTrackHealthy(healthy)).toBe(true);
      expect(isCameraTrackHealthy(muted)).toBe(false);
      expect(isCameraTrackHealthy(ended)).toBe(false);
      expect(isCameraTrackHealthy(disabled)).toBe(false);
      expect(isCameraTrackHealthy(null)).toBe(false);
    });

    it("waits for a muted live camera track to unmute before reporting readiness", async () => {
      let muted = true;
      const listeners = new Map<string, EventListener>();
      const track = {
        kind: "video",
        readyState: "live",
        enabled: true,
        get muted() { return muted; },
        addEventListener: vi.fn((name: string, listener: EventListener) => listeners.set(name, listener)),
        removeEventListener: vi.fn((name: string) => listeners.delete(name)),
      } as unknown as MediaStreamTrack;

      const ready = waitForCameraTrackReady(track, 100);
      muted = false;
      listeners.get("unmute")?.(new Event("unmute"));
      await expect(ready).resolves.toBe(true);
      expect(track.removeEventListener).toHaveBeenCalledWith("unmute", expect.any(Function));
    });

    it("does not return a P2P camera candidate when playback produces no decoded frame", async () => {
      class TestMediaStream {
        constructor(private readonly tracks: MediaStreamTrack[] = []) {}
        getVideoTracks() { return this.tracks; }
        getTracks() { return this.tracks; }
      }
      const candidateTrack = {
        id: "candidate-camera",
        kind: "video",
        readyState: "live",
        enabled: true,
        muted: false,
        getSettings: () => ({ deviceId: "rear-camera", facingMode: "environment" }),
        stop: vi.fn(),
      } as unknown as MediaStreamTrack;
      const stream = new TestMediaStream([candidateTrack]);
      const video = {
        srcObject: null,
        style: {} as CSSStyleDeclaration,
        play: vi.fn().mockResolvedValue(undefined),
        pause: vi.fn(),
        remove: vi.fn(),
        requestVideoFrameCallback: vi.fn(() => 1),
        cancelVideoFrameCallback: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      } as unknown as HTMLVideoElement;
      vi.stubGlobal("MediaStream", TestMediaStream);
      vi.stubGlobal("document", { createElement: vi.fn(() => video), body: { appendChild: vi.fn() }, documentElement: { appendChild: vi.fn() } });
      vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: vi.fn().mockResolvedValue(stream) } });

      await expect(acquireCameraTrackWithLockRecovery({
        constraintsList: [{ facingMode: { exact: "environment" } }],
        currentTrack: null,
        frameTimeoutMs: 0,
      })).rejects.toThrow("did not render a video frame");
      expect(candidateTrack.stop).toHaveBeenCalledOnce();
    });

    it("fails a muted camera readiness wait after its bounded timeout and removes listeners", async () => {
      vi.useFakeTimers();
      try {
        const track = {
          kind: "video",
          readyState: "live",
          enabled: true,
          muted: true,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        } as unknown as MediaStreamTrack;
        const ready = waitForCameraTrackReady(track, 25);
        await vi.advanceTimersByTimeAsync(25);
        await expect(ready).resolves.toBe(false);
        expect(track.removeEventListener).toHaveBeenCalledWith("ended", expect.any(Function));
      } finally {
        vi.useRealTimers();
      }
    });

    it("stops a late camera acquired after leaving", async () => {
      let resolveAcquisition!: (stream: MediaStream) => void;
      const track = {
        kind: "video",
        readyState: "live",
        enabled: true,
        muted: false,
        stop: vi.fn(),
        getSettings: () => ({ facingMode: "environment" }),
      } as unknown as MediaStreamTrack;
      const stream = { getVideoTracks: () => [track], getTracks: () => [track] } as unknown as MediaStream;
      vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: vi.fn(() => new Promise<MediaStream>((resolve) => { resolveAcquisition = resolve; })) } });
      const controller = new AbortController();
      const acquisition = acquireCameraTrackWithLockRecovery({
        constraintsList: [{ facingMode: { exact: "environment" } }],
        currentTrack: null,
        signal: controller.signal,
      });

      controller.abort();
      resolveAcquisition(stream);
      await expect(acquisition).rejects.toMatchObject({ name: "AbortError" });
      expect(track.stop).toHaveBeenCalledOnce();
    });

    it("does not let an old call operation update a new call with the same room ID", () => {
      const registry = new CameraOperationRegistry();
      registry.activateSession("same-room");
      const oldOperation = registry.begin("same-room")!;
      registry.invalidate();
      registry.activateSession("same-room");
      const newOperation = registry.begin("same-room")!;

      expect(oldOperation.signal.aborted).toBe(true);
      expect(registry.isCurrent(oldOperation)).toBe(false);
      expect(registry.finish(oldOperation)).toBe(false);
      expect(registry.isCurrent(newOperation)).toBe(true);
    });

    it("replaces only video senders and leaves microphone sender tracks untouched", async () => {
      const audioTrack = { kind: "audio", readyState: "live" } as unknown as MediaStreamTrack;
      const oldVideoTrack = { kind: "video", readyState: "live" } as unknown as MediaStreamTrack;
      const nextVideoTrack = { kind: "video", readyState: "live" } as unknown as MediaStreamTrack;
      const audioSender = { track: audioTrack, replaceTrack: vi.fn() } as unknown as RTCRtpSender;
      const videoSender = { track: oldVideoTrack, replaceTrack: vi.fn(async (track: MediaStreamTrack | null) => { (videoSender as { track: MediaStreamTrack | null }).track = track; }) } as unknown as RTCRtpSender;
      const peer = { signalingState: "stable", connectionState: "connected", getSenders: () => [audioSender, videoSender] } as unknown as RTCPeerConnection;

      await replaceOutgoingVideoTrackAcrossPeers([peer], nextVideoTrack, oldVideoTrack);
      expect(videoSender.track).toBe(nextVideoTrack);
      expect(audioSender.track).toBe(audioTrack);
      expect(audioSender.replaceTrack).not.toHaveBeenCalled();
    });
  });

  describe("enumerateCallDevices", () => {
    it("groups devices by kind and provides fallback labels when empty", async () => {
      const mockDevices: MediaDeviceInfo[] = [
        { deviceId: "mic-1", kind: "audioinput", label: "", groupId: "g1", toJSON: () => ({}) },
        { deviceId: "mic-2", kind: "audioinput", label: "Studio Mic", groupId: "g2", toJSON: () => ({}) },
        { deviceId: "cam-1", kind: "videoinput", label: "", groupId: "g3", toJSON: () => ({}) },
        { deviceId: "cam-2", kind: "videoinput", label: "HD Webcam", groupId: "g4", toJSON: () => ({}) },
        { deviceId: "spk-1", kind: "audiooutput", label: "Headphones", groupId: "g5", toJSON: () => ({}) },
      ];

      vi.stubGlobal("navigator", {
        mediaDevices: {
          enumerateDevices: vi.fn().mockResolvedValue(mockDevices),
        },
      });

      const result = await enumerateCallDevices();
      expect(result.audioInputs).toHaveLength(2);
      expect(result.audioInputs[0].label).toBe("Microphone 1");
      expect(result.audioInputs[1].label).toBe("Studio Mic");

      expect(result.videoInputs).toHaveLength(2);
      expect(result.videoInputs[0].label).toBe("Camera 1");
      expect(result.videoInputs[1].label).toBe("HD Webcam");

      expect(result.audioOutputs).toHaveLength(1);
      expect(result.audioOutputs[0].label).toBe("Headphones");
    });

    it("handles missing mediaDevices gracefully", async () => {
      vi.stubGlobal("navigator", {});
      const result = await enumerateCallDevices();
      expect(result).toEqual({ audioInputs: [], videoInputs: [], audioOutputs: [] });
    });
  });

  describe("buildMediaConstraints", () => {
    it("builds exact deviceId constraints when deviceId is provided", () => {
      const constraints = buildMediaConstraints({
        videoDeviceId: "camera-123",
        audioDeviceId: "mic-456",
        videoEnabled: true,
        audioEnabled: true,
      });

      expect(constraints.video).toEqual({ deviceId: { exact: "camera-123" } });
      expect(constraints.audio).toEqual({ deviceId: { exact: "mic-456" } });
    });

    it("disables video or audio when enabled flag is false", () => {
      const constraints = buildMediaConstraints({
        videoEnabled: false,
        audioEnabled: true,
      });

      expect(constraints.video).toBe(false);
      expect(constraints.audio).toBe(true);
    });

    it("applies ideal facingMode when specified and no deviceId", () => {
      const constraints = buildMediaConstraints({
        facingMode: "environment",
        videoEnabled: true,
      });

      expect(constraints.video).toEqual({ facingMode: { ideal: "environment" } });
    });
  });

  describe("requestPreviewStream", () => {
    it("returns empty stream when both video and audio are disabled", async () => {
      vi.stubGlobal("navigator", {
        mediaDevices: {
          getUserMedia: vi.fn(),
        },
      });

      const stream = await requestPreviewStream({ videoEnabled: false, audioEnabled: false });
      expect(stream).toBeInstanceOf(MediaStream);
      expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
    });

    it("requests getUserMedia with selected device constraints", async () => {
      const mockStream = new MediaStream();
      const getUserMediaMock = vi.fn().mockResolvedValue(mockStream);

      vi.stubGlobal("navigator", {
        mediaDevices: {
          getUserMedia: getUserMediaMock,
        },
      });

      const stream = await requestPreviewStream({
        videoDeviceId: "cam-dev-1",
        audioDeviceId: "mic-dev-1",
        videoEnabled: true,
        audioEnabled: true,
      });

      expect(stream).toBe(mockStream);
      expect(getUserMediaMock).toHaveBeenCalledWith({
        video: { deviceId: { exact: "cam-dev-1" } },
        audio: { deviceId: { exact: "mic-dev-1" } },
      });
    });
  });

  describe("calculateGridColumns", () => {
    it("calculates 1 column for 1 participant", () => {
      expect(calculateGridColumns(1)).toBe(1);
    });

    it("calculates 2 columns for 2-4 participants", () => {
      expect(calculateGridColumns(2)).toBe(2);
      expect(calculateGridColumns(3)).toBe(2);
      expect(calculateGridColumns(4)).toBe(2);
    });

    it("calculates 3 columns for 5-9 participants", () => {
      expect(calculateGridColumns(5)).toBe(3);
      expect(calculateGridColumns(9)).toBe(3);
    });

    it("calculates 4 columns for 10+ participants", () => {
      expect(calculateGridColumns(10)).toBe(4);
    });
  });

  describe("getParticipantInitials", () => {
    it("extracts 2 characters for single-word names", () => {
      expect(getParticipantInitials("Alice")).toBe("AL");
    });

    it("extracts first and last initials for multi-word names", () => {
      expect(getParticipantInitials("John Doe")).toBe("JD");
      expect(getParticipantInitials("Robert Downey Jr")).toBe("RJ");
    });

    it("defaults to P for empty names", () => {
      expect(getParticipantInitials("")).toBe("P");
      expect(getParticipantInitials("   ")).toBe("P");
    });
  });

  describe("front/rear camera detection and selection", () => {
    it("infers facing mode from camera labels and selects opposing cameras", () => {
      const mobileCameras = [
        { deviceId: "cam-front", label: "camera2 1, facing front" },
        { deviceId: "cam-rear", label: "camera2 0, facing back" },
      ];
      expect(inferCameraFacingMode(mobileCameras[0].label)).toBe("user");
      expect(inferCameraFacingMode(mobileCameras[1].label)).toBe("environment");
      expect(inferCameraFacingMode("Logitech BRIO")).toBeNull();

      expect(canSwitchCameraFacing(mobileCameras)).toBe(true);
      expect(canSwitchCameraFacing([mobileCameras[0]])).toBe(false);
      expect(canSwitchCameraFacing([])).toBe(false);
      expect(
        canSwitchCameraFacing([], {
          getCapabilities: () => ({ facingMode: ["user", "environment"] }),
        } as unknown as MediaStreamTrack),
      ).toBe(true);

      expect(selectNextCameraForFacing(mobileCameras, "cam-front", "environment")?.deviceId).toBe("cam-rear");
      expect(selectNextCameraForFacing(mobileCameras, "cam-rear", "user")?.deviceId).toBe("cam-front");

      const desktopCams = [
        { deviceId: "usb-1", label: "USB Webcam 1" },
        { deviceId: "usb-2", label: "USB Webcam 2" },
      ];
      expect(selectNextCameraForFacing(desktopCams, "usb-1", "environment")?.deviceId).toBe("usb-2");
    });

    it("uses opposing facing labels when the active device ID is stale and avoids guessing from generic labels", () => {
      const mobileCameras = [
        { deviceId: "cam-front", label: "camera2 1, facing front" },
        { deviceId: "cam-rear", label: "camera2 0, facing back" },
      ];
      expect(selectNextCameraForFacing(mobileCameras, "expired-front-id", "environment", "camera2 1, facing front")?.deviceId)
        .toBe("cam-rear");
      expect(selectNextCameraForFacing([
        { deviceId: "camera-1", label: "Camera 1" },
        { deviceId: "camera-2", label: "Camera 2" },
      ], undefined, "environment", "Camera 1")).toBeNull();
      expect(selectNextCameraForFacing([
        { deviceId: "same-camera", label: "Camera 1" },
        { deviceId: "same-camera", label: "Camera 2" },
      ], "same-camera", "environment")).toBeNull();
    });

    it("allows a single listed logical camera only when its track reports both facing modes", () => {
      const track = {
        getCapabilities: () => ({ facingMode: ["user", "environment"] }),
      } as unknown as MediaStreamTrack;
      expect(canSwitchCameraFacing([{ deviceId: "logical-camera", label: "Camera" }], track)).toBe(true);
    });
  });

  describe("group call WebRTC sender track replacement and hardware lock recovery", () => {
    it("allows a single logical camera to switch facing when the returned track confirms the target mode", async () => {
      const sameIdTrack = {
        kind: "video",
        id: "environment-track",
        readyState: "live",
        enabled: true,
        muted: false,
        getSettings: () => ({ deviceId: "logical-camera", facingMode: "environment" }),
        stop: vi.fn(),
      } as unknown as MediaStreamTrack;
      const stream = { getVideoTracks: () => [sameIdTrack], getTracks: () => [sameIdTrack] } as unknown as MediaStream;
      const getUserMediaMock = vi.fn().mockResolvedValue(stream);
      vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: getUserMediaMock } });

      const result = await acquireCameraTrackWithLockRecovery({
        constraintsList: [{ facingMode: { exact: "environment" } }],
        currentTrack: { kind: "video", readyState: "live" } as unknown as MediaStreamTrack,
        disallowSameDeviceId: "logical-camera",
        allowSameDeviceIdIfFacingModeMatches: "environment",
      });

      expect(result.nextTrack).toBe(sameIdTrack);
      expect(sameIdTrack.stop).not.toHaveBeenCalled();
    });

    it("still rejects the same logical camera when its facing mode did not change", async () => {
      const sameIdTrack = {
        kind: "video",
        id: "user-track",
        readyState: "live",
        enabled: true,
        muted: false,
        getSettings: () => ({ deviceId: "logical-camera", facingMode: "user" }),
        stop: vi.fn(),
      } as unknown as MediaStreamTrack;
      const stream = { getVideoTracks: () => [sameIdTrack], getTracks: () => [sameIdTrack] } as unknown as MediaStream;
      vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: vi.fn().mockResolvedValue(stream) } });

      await expect(acquireCameraTrackWithLockRecovery({
        constraintsList: [{ facingMode: { exact: "environment" } }],
        currentTrack: { kind: "video", readyState: "live" } as unknown as MediaStreamTrack,
        disallowSameDeviceId: "logical-camera",
        allowSameDeviceIdIfFacingModeMatches: "environment",
      })).rejects.toThrow("No alternate camera was available to switch to.");
      expect(sameIdTrack.stop).toHaveBeenCalledOnce();
    });

    it("rejects and stops a live track that contradicts the requested facing mode without stopping the active camera", async () => {
      const activeTrack = { kind: "video", readyState: "live", stop: vi.fn() } as unknown as MediaStreamTrack;
      const wrongTrack = {
        kind: "video",
        readyState: "live",
        enabled: true,
        muted: false,
        getSettings: () => ({ deviceId: "cam-front", facingMode: "user" }),
        stop: vi.fn(),
      } as unknown as MediaStreamTrack;
      const stream = { getVideoTracks: () => [wrongTrack], getTracks: () => [wrongTrack] } as unknown as MediaStream;
      vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: vi.fn().mockResolvedValue(stream) } });

      await expect(acquireCameraTrackWithLockRecovery({
        constraintsList: [{ facingMode: { exact: "environment" } }],
        currentTrack: activeTrack,
      })).rejects.toThrow("match the requested device or facing direction");
      expect(wrongTrack.stop).toHaveBeenCalledOnce();
      expect(activeTrack.stop).not.toHaveBeenCalled();
    });

    it("rejects ended or wrong-device results and continues to a valid fallback candidate", async () => {
      const endedTrack = {
        kind: "video",
        readyState: "ended",
        stop: vi.fn(),
      } as unknown as MediaStreamTrack;
      const wrongDeviceTrack = {
        kind: "video",
        readyState: "live",
        enabled: true,
        muted: false,
        getSettings: () => ({ deviceId: "cam-front", facingMode: "environment" }),
        stop: vi.fn(),
      } as unknown as MediaStreamTrack;
      const validTrack = {
        kind: "video",
        readyState: "live",
        enabled: true,
        muted: false,
        getSettings: () => ({ deviceId: "cam-rear", facingMode: "environment" }),
        stop: vi.fn(),
      } as unknown as MediaStreamTrack;
      const endedStream = { getVideoTracks: () => [endedTrack], getTracks: () => [endedTrack] } as unknown as MediaStream;
      const wrongStream = { getVideoTracks: () => [wrongDeviceTrack], getTracks: () => [wrongDeviceTrack] } as unknown as MediaStream;
      const validStream = { getVideoTracks: () => [validTrack], getTracks: () => [validTrack] } as unknown as MediaStream;
      const getUserMedia = vi.fn()
        .mockResolvedValueOnce(endedStream)
        .mockResolvedValueOnce(wrongStream)
        .mockResolvedValueOnce(validStream);
      vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });

      const result = await acquireCameraTrackWithLockRecovery({
        constraintsList: [
          { deviceId: { exact: "cam-rear" } },
          { deviceId: { exact: "cam-rear" }, facingMode: { exact: "environment" } },
          { facingMode: { exact: "environment" } },
        ],
        currentTrack: null,
      });

      expect(result.nextTrack).toBe(validTrack);
      expect(endedTrack.stop).not.toHaveBeenCalled();
      expect(wrongDeviceTrack.stop).toHaveBeenCalledOnce();
      expect(getUserMedia).toHaveBeenCalledTimes(3);
    });

    it("falls back from a stale P2P device ID to an exact facing constraint", async () => {
      const rearTrack = {
        kind: "video",
        readyState: "live",
        enabled: true,
        muted: false,
        getSettings: () => ({ facingMode: "environment" }),
        stop: vi.fn(),
      } as unknown as MediaStreamTrack;
      const stream = { getVideoTracks: () => [rearTrack], getTracks: () => [rearTrack] } as unknown as MediaStream;
      const staleIdError = new Error("Device ID no longer exists");
      staleIdError.name = "OverconstrainedError";
      const getUserMedia = vi.fn().mockRejectedValueOnce(staleIdError).mockResolvedValueOnce(stream);
      vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });

      const result = await acquireCameraTrackWithLockRecovery({
        constraintsList: [
          { deviceId: { exact: "stale-rear-id" }, facingMode: { ideal: "environment" } },
          { facingMode: { exact: "environment" } },
        ],
        currentTrack: null,
      });

      expect(result.nextTrack).toBe(rearTrack);
      expect(result.verification).toBe("settings");
      expect(getUserMedia).toHaveBeenNthCalledWith(1, {
        video: { deviceId: { exact: "stale-rear-id" }, facingMode: { ideal: "environment" } },
        audio: false,
      });
      expect(getUserMedia).toHaveBeenNthCalledWith(2, { video: { facingMode: { exact: "environment" } }, audio: false });
    });

    it("preserves a working camera after permission denial or an unrelated AbortError", async () => {
      for (const [name, message] of [
        ["NotAllowedError", "Permission denied"],
        ["AbortError", "The operation was aborted"],
      ]) {
        const currentTrack = {
          kind: "video",
          readyState: "live",
          stop: vi.fn(),
        } as unknown as MediaStreamTrack;
        const error = new Error(message);
        error.name = name;
        vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: vi.fn().mockRejectedValue(error) } });

        await expect(acquireCameraTrackWithLockRecovery({
          constraintsList: [{ facingMode: { exact: "environment" } }],
          currentTrack,
        })).rejects.toMatchObject({ cause: { name } });
        expect(currentTrack.stop).not.toHaveBeenCalled();
      }
    });

    it("retries a transient generic Android AbortError once without stopping the active camera", async () => {
      const currentTrack = {
        kind: "video",
        readyState: "live",
        enabled: true,
        muted: false,
        stop: vi.fn(),
      } as unknown as MediaStreamTrack;
      const rearTrack = {
        kind: "video",
        readyState: "live",
        enabled: true,
        muted: false,
        getSettings: () => ({ deviceId: "cam-rear", facingMode: "environment" }),
        stop: vi.fn(),
      } as unknown as MediaStreamTrack;
      const abort = new Error("The operation was aborted");
      abort.name = "AbortError";
      const getUserMedia = vi.fn()
        .mockRejectedValueOnce(abort)
        .mockResolvedValueOnce({ getVideoTracks: () => [rearTrack], getTracks: () => [rearTrack] });
      vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });

      const result = await acquireCameraTrackWithLockRecovery({
        constraintsList: [{ deviceId: { exact: "cam-rear" } }],
        currentTrack,
      });

      expect(result.nextTrack).toBe(rearTrack);
      expect(result.previousTrackStopped).toBe(false);
      expect(getUserMedia).toHaveBeenCalledTimes(2);
      expect(currentTrack.stop).not.toHaveBeenCalled();
    });

    it("retries a transient busy camera request when the prior Android track has already ended", async () => {
      const currentTrack = {
        kind: "video",
        get readyState() { return "ended"; },
        enabled: true,
        muted: false,
        stop: vi.fn(),
      } as unknown as MediaStreamTrack;
      const rearTrack = {
        kind: "video",
        readyState: "live",
        enabled: true,
        muted: false,
        getSettings: () => ({ deviceId: "cam-rear", facingMode: "environment" }),
        stop: vi.fn(),
      } as unknown as MediaStreamTrack;
      const busy = new Error("Could not start video source");
      busy.name = "NotReadableError";
      const getUserMedia = vi.fn()
        .mockRejectedValueOnce(busy)
        .mockResolvedValueOnce({ getVideoTracks: () => [rearTrack], getTracks: () => [rearTrack] });
      vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });

      const result = await acquireCameraTrackWithLockRecovery({
        constraintsList: [{ deviceId: { exact: "cam-rear" } }],
        currentTrack,
      });

      expect(result.nextTrack).toBe(rearTrack);
      expect(result.previousTrackStopped).toBe(false);
      expect(getUserMedia).toHaveBeenCalledTimes(2);
      expect(currentTrack.stop).not.toHaveBeenCalled();
    });

    it("replaces outgoing video tracks across multiple group peers without closing connections", async () => {
      const prevTrack = { kind: "video", id: "front-track", readyState: "live" } as unknown as MediaStreamTrack;
      const nextTrack = { kind: "video", id: "rear-track", readyState: "live" } as unknown as MediaStreamTrack;

      const sender1 = { track: prevTrack, replaceTrack: vi.fn().mockResolvedValue(undefined) };
      const sender2 = { track: null, replaceTrack: vi.fn().mockResolvedValue(undefined) };
      const senderClosed = { track: prevTrack, replaceTrack: vi.fn() };
      const audioSender = { track: { kind: "audio" }, replaceTrack: vi.fn() };

      const peer1 = {
        signalingState: "stable",
        connectionState: "connected",
        getSenders: () => [audioSender, sender1],
        getTransceivers: () => [],
      } as unknown as RTCPeerConnection;

      const peer2 = {
        signalingState: "stable",
        connectionState: "connected",
        getSenders: () => [audioSender, sender2],
        getTransceivers: () => [{ sender: sender2, receiver: { track: { kind: "video" } } }],
      } as unknown as RTCPeerConnection;

      const closedPeer = {
        signalingState: "closed",
        connectionState: "closed",
        getSenders: () => [senderClosed],
      } as unknown as RTCPeerConnection;

      expect(findVideoRtpSender(peer2)).toBe(sender2 as unknown as RTCRtpSender);
      const res = await replaceOutgoingVideoTrackAcrossPeers([peer1, peer2, closedPeer], nextTrack, prevTrack);
      expect(res.totalActivePeers).toBe(2);
      expect(sender1.replaceTrack).toHaveBeenCalledWith(nextTrack);
      expect(sender2.replaceTrack).toHaveBeenCalledWith(nextTrack);
      expect(senderClosed.replaceTrack).not.toHaveBeenCalled();
      expect(audioSender.replaceTrack).not.toHaveBeenCalled();
    });

    it("switches every P2P peer front -> rear -> front without replacing audio or reusing stopped tracks", async () => {
      const createVideoTrack = (id: string) => {
        let readyState: MediaStreamTrackState = "live";
        return {
          kind: "video",
          id,
          get readyState() { return readyState; },
          enabled: true,
          muted: false,
          stop: vi.fn(() => { readyState = "ended"; }),
        } as unknown as MediaStreamTrack;
      };
      const frontTrack = createVideoTrack("front-1");
      const rearTrack = createVideoTrack("rear-1");
      const returnedFrontTrack = createVideoTrack("front-2");
      const micTrack = { kind: "audio", readyState: "live", enabled: true, stop: vi.fn() } as unknown as MediaStreamTrack;
      const sender1 = { track: frontTrack, replaceTrack: vi.fn().mockImplementation(async function (this: { track: MediaStreamTrack | null }, track: MediaStreamTrack | null) { this.track = track; }) };
      const sender2 = { track: frontTrack, replaceTrack: vi.fn().mockImplementation(async function (this: { track: MediaStreamTrack | null }, track: MediaStreamTrack | null) { this.track = track; }) };
      const audioSender = { track: micTrack, replaceTrack: vi.fn() };
      const makePeer = (videoSender: typeof sender1) => ({
        signalingState: "stable",
        connectionState: "connected",
        getSenders: () => [audioSender, videoSender],
      } as unknown as RTCPeerConnection);
      const peers = [makePeer(sender1), makePeer(sender2)];

      await replaceOutgoingVideoTrackAcrossPeers(peers, rearTrack, frontTrack);
      frontTrack.stop();
      await replaceOutgoingVideoTrackAcrossPeers(peers, returnedFrontTrack, rearTrack);
      rearTrack.stop();

      expect(sender1.track).toBe(returnedFrontTrack);
      expect(sender2.track).toBe(returnedFrontTrack);
      expect(sender1.replaceTrack.mock.calls.map(([track]) => track)).toEqual([rearTrack, returnedFrontTrack]);
      expect(sender2.replaceTrack.mock.calls.map(([track]) => track)).toEqual([rearTrack, returnedFrontTrack]);
      expect(returnedFrontTrack.readyState).toBe("live");
      expect(frontTrack.readyState).toBe("ended");
      expect(rearTrack.readyState).toBe("ended");
      expect(micTrack.readyState).toBe("live");
      expect(micTrack.stop).not.toHaveBeenCalled();
      expect(audioSender.replaceTrack).not.toHaveBeenCalled();
    });

    it("rolls back previously replaced group senders when another peer fails replaceTrack", async () => {
      const prevTrack = { kind: "video", id: "front-track", readyState: "live" } as unknown as MediaStreamTrack;
      const nextTrack = { kind: "video", id: "rear-track", readyState: "live" } as unknown as MediaStreamTrack;

      const sender1 = { track: prevTrack, replaceTrack: vi.fn().mockResolvedValue(undefined) };
      const sender2 = { track: prevTrack, replaceTrack: vi.fn().mockRejectedValueOnce(new Error("sender failed")) };

      const peer1 = { signalingState: "stable", connectionState: "connected", getSenders: () => [sender1] } as unknown as RTCPeerConnection;
      const peer2 = { signalingState: "stable", connectionState: "connected", getSenders: () => [sender2] } as unknown as RTCPeerConnection;

      await expect(replaceOutgoingVideoTrackAcrossPeers([peer1, peer2], nextTrack, prevTrack)).rejects.toMatchObject({
        name: "VideoTrackReplacementError",
        recoveryRequired: false,
        senderOutcomes: [
          { replacement: "succeeded", rollback: "succeeded" },
          { replacement: "failed", rollback: "succeeded" },
        ],
      });
      expect(sender1.replaceTrack).toHaveBeenNthCalledWith(1, nextTrack);
      expect(sender1.replaceTrack).toHaveBeenNthCalledWith(2, prevTrack);
    });

    it("detaches every attempted video sender if rollback itself fails", async () => {
      const prevTrack = { kind: "video", id: "front-track", readyState: "live" } as unknown as MediaStreamTrack;
      const nextTrack = { kind: "video", id: "rear-track", readyState: "live" } as unknown as MediaStreamTrack;

      const sender1: { track: MediaStreamTrack | null; replaceTrack: ReturnType<typeof vi.fn> } = {
        track: prevTrack,
        replaceTrack: vi.fn(async (track: MediaStreamTrack | null) => {
          if (track === prevTrack) throw new Error("rollback failed");
          sender1.track = track;
        }),
      };
      let sender2RejectNextTrack = true;
      const sender2: { track: MediaStreamTrack | null; replaceTrack: ReturnType<typeof vi.fn> } = {
        track: prevTrack,
        replaceTrack: vi.fn(async (track: MediaStreamTrack | null) => {
          if (track === nextTrack && sender2RejectNextTrack) {
            sender2RejectNextTrack = false;
            throw new Error("replacement failed");
          }
          sender2.track = track;
        }),
      };
      const peer1 = { signalingState: "stable", connectionState: "connected", getSenders: () => [sender1] } as unknown as RTCPeerConnection;
      const peer2 = { signalingState: "stable", connectionState: "connected", getSenders: () => [sender2] } as unknown as RTCPeerConnection;

      const result = replaceOutgoingVideoTrackAcrossPeers([peer1, peer2], nextTrack, prevTrack);
      await expect(result).rejects.toMatchObject({
        name: "VideoTrackReplacementError",
        allSendersDetached: true,
      });
      await result.catch((error) => expect(error).toBeInstanceOf(VideoTrackReplacementError));
      expect(sender1.track).toBeNull();
      expect(sender2.track).toBeNull();
      expect(sender1.replaceTrack).toHaveBeenCalledWith(null);
      expect(sender2.replaceTrack).toHaveBeenCalledWith(null);
    });

    it("requires explicit recovery when rollback and sender detachment both fail", async () => {
      const prevTrack = { kind: "video", id: "front-track", readyState: "live" } as unknown as MediaStreamTrack;
      const nextTrack = { kind: "video", id: "rear-track", readyState: "live" } as unknown as MediaStreamTrack;

      const sender1: { track: MediaStreamTrack | null; replaceTrack: ReturnType<typeof vi.fn> } = {
        track: prevTrack,
        replaceTrack: vi.fn(async (track: MediaStreamTrack | null) => {
          if (track === prevTrack) throw new Error("rollback failed");
          if (track === null) throw new Error("detach failed");
          sender1.track = track;
        }),
      };
      let sender2RejectNextTrack = true;
      const sender2: { track: MediaStreamTrack | null; replaceTrack: ReturnType<typeof vi.fn> } = {
        track: prevTrack,
        replaceTrack: vi.fn(async (track: MediaStreamTrack | null) => {
          if (track === nextTrack && sender2RejectNextTrack) {
            sender2RejectNextTrack = false;
            throw new Error("replacement failed");
          }
          sender2.track = track;
        }),
      };
      const peer1 = { signalingState: "stable", connectionState: "connected", getSenders: () => [sender1] } as unknown as RTCPeerConnection;
      const peer2 = { signalingState: "stable", connectionState: "connected", getSenders: () => [sender2] } as unknown as RTCPeerConnection;

      await expect(replaceOutgoingVideoTrackAcrossPeers([peer1, peer2], nextTrack, prevTrack)).rejects.toMatchObject({
        name: "VideoTrackReplacementError",
        allSendersDetached: false,
        recoveryRequired: true,
        senderOutcomes: [
          { replacement: "succeeded", rollback: "failed", detachment: "failed" },
          { replacement: "failed", rollback: "succeeded", detachment: "succeeded" },
        ],
      });
      expect(sender1.track).toBe(nextTrack);
      expect(sender2.track).toBeNull();
    });

    it("releases exclusive mobile camera lock on NotReadableError and restores prior camera if retry fails", async () => {
      const currentStop = vi.fn(() => { (currentTrack as { readyState: string }).readyState = "ended"; });
      const currentTrack = { kind: "video", id: "cam-front", readyState: "live", stop: currentStop, getSettings: () => ({ deviceId: "cam-front" }) } as unknown as MediaStreamTrack;
      const rearTrack = { kind: "video", id: "cam-rear", readyState: "live", enabled: true, muted: false, stop: vi.fn(), getSettings: () => ({ deviceId: "cam-rear", facingMode: "environment" }) } as unknown as MediaStreamTrack;
      const extraUnusedTrack = { kind: "audio", id: "unused", readyState: "live", stop: vi.fn() } as unknown as MediaStreamTrack;
      const rearStream = { getVideoTracks: () => [rearTrack], getTracks: () => [rearTrack, extraUnusedTrack] } as unknown as MediaStream;

      const busyErr = new Error("Could not start video source");
      busyErr.name = "NotReadableError";

      const getUserMediaMock = vi.fn()
        .mockRejectedValueOnce(busyErr)
        .mockResolvedValueOnce(rearStream);

      vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: getUserMediaMock } });

      const result = await acquireCameraTrackWithLockRecovery({
        constraintsList: [{ deviceId: { exact: "cam-rear" } }],
        currentTrack,
      });

      expect(currentStop).toHaveBeenCalledOnce();
      expect(result).toEqual({ nextTrack: rearTrack, previousTrackStopped: true, verification: "settings" });
      expect(extraUnusedTrack.stop).toHaveBeenCalledOnce();

      // Failure after hardware release attempts to restore previous camera
      const liveFront = { kind: "video", id: "cam-front-2", readyState: "live", stop: vi.fn(), getSettings: () => ({ deviceId: "cam-front" }) } as unknown as MediaStreamTrack;
      const restoredFront = { kind: "video", id: "cam-front-restored", readyState: "live", enabled: true, muted: false, stop: vi.fn(), getSettings: () => ({ deviceId: "cam-front" }) } as unknown as MediaStreamTrack;
      const deniedErr = new Error("Busy");
      deniedErr.name = "NotReadableError";
      const gummFail = vi.fn()
        .mockRejectedValueOnce(deniedErr)
        .mockRejectedValueOnce(new Error("Rear camera failed"))
        .mockResolvedValueOnce({ getVideoTracks: () => [restoredFront], getTracks: () => [restoredFront] });

      vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: gummFail } });
      try {
        await acquireCameraTrackWithLockRecovery({
          constraintsList: [{ facingMode: { exact: "environment" } }],
          currentTrack: liveFront,
          restoreConstraints: { deviceId: { exact: "cam-front" } },
        });
        expect.unreachable("Should throw CameraSwitchError");
      } catch (err) {
        expect(err).toBeInstanceOf(CameraSwitchError);
        expect((err as CameraSwitchError).previousTrackStopped).toBe(true);
        expect((err as CameraSwitchError).restoredTrack).toBe(restoredFront);
      }

      stopUnusedStreamTracks({ getTracks: () => [rearTrack] } as unknown as MediaStream, null);
      expect(rearTrack.stop).toHaveBeenCalledOnce();
    });

    it("retries after bounded Android sensor-release backoff before accepting the replacement camera", async () => {
      let currentState: "live" | "ended" = "live";
      let stoppedAt = 0;
      const currentTrack = {
        kind: "video",
        get readyState() { return currentState; },
        stop: vi.fn(() => { currentState = "ended"; stoppedAt = Date.now(); }),
        getSettings: () => ({ deviceId: "cam-front", facingMode: "user" }),
      } as unknown as MediaStreamTrack;
      const rearTrack = {
        kind: "video",
        id: "cam-rear-released",
        readyState: "live",
        enabled: true,
        muted: false,
        getSettings: () => ({ deviceId: "cam-rear", facingMode: "environment" }),
        stop: vi.fn(),
      } as unknown as MediaStreamTrack;
      const busy = new Error("Camera hardware is busy");
      busy.name = "NotReadableError";
      let acquisitionCount = 0;
      const stream = { getVideoTracks: () => [rearTrack], getTracks: () => [rearTrack] } as unknown as MediaStream;
      const getUserMedia = vi.fn(async () => {
        acquisitionCount += 1;
        if (acquisitionCount === 1 || Date.now() - stoppedAt < 500) throw busy;
        return stream;
      });
      vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });

      const result = await acquireCameraTrackWithLockRecovery({
        constraintsList: [{ facingMode: { exact: "environment" } }],
        currentTrack,
        restoreConstraints: { deviceId: { exact: "cam-front" } },
      });

      expect(currentTrack.stop).toHaveBeenCalledOnce();
      expect(getUserMedia).toHaveBeenCalledTimes(3);
      expect(Date.now() - stoppedAt).toBeGreaterThanOrEqual(CAMERA_HARDWARE_RELEASE_RETRY_DELAYS_MS[0] + CAMERA_HARDWARE_RELEASE_RETRY_DELAYS_MS[1]);
      expect(result).toMatchObject({ nextTrack: rearTrack, previousTrackStopped: true });
    });

    it("rejects and stops a restored track that does not match the saved camera constraints", async () => {
      const currentTrack = {
        kind: "video",
        readyState: "live",
        getSettings: () => ({ deviceId: "cam-front", facingMode: "user" }),
        stop: vi.fn(),
      } as unknown as MediaStreamTrack;
      const wrongRestoredTrack = {
        kind: "video",
        readyState: "live",
        enabled: true,
        muted: false,
        getSettings: () => ({ deviceId: "cam-back", facingMode: "environment" }),
        stop: vi.fn(),
      } as unknown as MediaStreamTrack;
      const wrongRestoredStream = {
        getVideoTracks: () => [wrongRestoredTrack],
        getTracks: () => [wrongRestoredTrack],
      } as unknown as MediaStream;
      const busyError = new Error("camera busy");
      busyError.name = "NotReadableError";
      const getUserMedia = vi.fn()
        .mockRejectedValueOnce(busyError)
        .mockRejectedValueOnce(new Error("rear camera unavailable"))
        .mockResolvedValueOnce(wrongRestoredStream);
      vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });

      await expect(acquireCameraTrackWithLockRecovery({
        constraintsList: [{ facingMode: { exact: "environment" } }],
        currentTrack,
        restoreConstraints: { deviceId: { exact: "cam-front" }, facingMode: { exact: "user" } },
      })).rejects.toMatchObject({ previousTrackStopped: true, restoredTrack: null });
      expect(wrongRestoredTrack.stop).toHaveBeenCalledOnce();
      expect(currentTrack.stop).toHaveBeenCalledOnce();
    });

    it("preserves an earlier exclusive lock error across multiple constraints so recovery still runs", async () => {
      const currentStop = vi.fn(() => { (currentTrack as { readyState: string }).readyState = "ended"; });
      const currentTrack = { kind: "video", id: "cam-front", readyState: "live", stop: currentStop, getSettings: () => ({ deviceId: "cam-front" }) } as unknown as MediaStreamTrack;
      const rearTrack = { kind: "video", id: "cam-rear", readyState: "live", enabled: true, muted: false, stop: vi.fn(), getSettings: () => ({ deviceId: "cam-rear", facingMode: "environment" }) } as unknown as MediaStreamTrack;

      const lockErr = new Error("Hardware lock");
      lockErr.name = "NotReadableError";
      const constraintErr = new Error("Exact constraint unsupported");
      constraintErr.name = "OverconstrainedError";

      const getUserMediaMock = vi.fn()
        .mockRejectedValueOnce(lockErr)
        .mockRejectedValueOnce(constraintErr)
        .mockResolvedValueOnce({ getVideoTracks: () => [rearTrack], getTracks: () => [rearTrack] });

      vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: getUserMediaMock } });

      const result = await acquireCameraTrackWithLockRecovery({
        constraintsList: [{ deviceId: { exact: "cam-rear" } }, { facingMode: { exact: "environment" } }],
        currentTrack,
      });

      expect(currentStop).toHaveBeenCalledOnce();
      expect(result).toEqual({ nextTrack: rearTrack, previousTrackStopped: true, verification: "settings" });
    });

    it("guards screen sharing, clears stale cameraId on camera-off switch, and syncs audio-only fallback in CallsPage", () => {
      expect(callsPageSource).toContain("if (!localCameraEnabled)");
      expect(callsPageSource).toContain("Stop screen sharing before switching cameras.");
      expect(callsPageSource).toContain("disabled={p2pCameraRecoveryRequired || sharing || !canSwitchCamera}");
      expect(callsPageSource).toContain("pendingP2pCameraSwitchRef.current = true;");
      expect(callsPageSource).toContain("pendingP2pDisallowDeviceIdRef.current");
      expect(callsPageSource).toContain("const previousTrackUnavailable = options.enabled && !isCameraTrackHealthy(currentTrack);");
      expect(callsPageSource).toContain("const restoredStream = new MediaStream([...(localStreamRef.current?.getAudioTracks() ?? []), restoredTrack]);");
      expect(callsPageSource).toContain("restoredTrack,");
      expect(callsPageSource).toMatch(/replaceOutgoingVideoTrackAcrossPeers\(\s*peerConnections\.current\.values\(\),\s*null,\s*currentTrack,/);
      expect(callsPageSource).toContain("setLocalCameraEnabled(false);");
      expect(callsPageSource).toContain("setP2PCameraRecoveryRequired(true);");
      expect(callsPageSource).toContain("Leave and rejoin call");
      expect(callsPageSource).toContain("replaceError.recoveryRequired");
      expect(callsPageSource).not.toContain("nextTrackStillPublished");
      expect(callsPageSource).toContain("cameraOperationsRef.current.invalidate();");
      expect(callsPageSource).toContain("if (!isCameraOperationCurrent(options.operation))");
      expect(callsPageSource).toContain("finishCameraOperation(operation)");
      expect(callsPageSource).toContain("selectCameraCandidatesForFacing");
      expect(callsPageSource).toContain("restoreConstraintsList");
      expect(callsPageSource).toContain("if (cameraSwitchBusyRef.current || !meeting || sharing) return;");
    });

    it("prioritizes primary rear sensor over auxiliary Android lenses and falls back across candidates", () => {
      const multiLensAndroid = [
        { deviceId: "cam-macro", label: "camera2 2, facing back macro" },
        { deviceId: "cam-front", label: "camera2 1, facing front" },
        { deviceId: "cam-main-back", label: "camera2 0, facing back" },
      ];
      const candidates = selectCameraCandidatesForFacing(
        multiLensAndroid,
        "cam-front",
        "environment",
        "camera2 1, facing front",
      );
      expect(candidates.map((c) => c.deviceId)).toEqual(["cam-main-back", "cam-macro"]);
      expect(selectNextCameraForFacing(multiLensAndroid, "cam-front", "environment")?.deviceId).toBe("cam-main-back");
    });

    it("recognizes Android Chrome videoinput startup AbortError as hardware busy while keeping generic AbortError distinct", () => {
      const videoinputAbort = new Error("Starting videoinput failed");
      videoinputAbort.name = "AbortError";
      const genericAbort = new Error("The operation was aborted");
      genericAbort.name = "AbortError";

      expect(isCameraHardwareBusyError(videoinputAbort)).toBe(true);
      expect(isCameraHardwareBusyError(genericAbort)).toBe(false);
    });

    it("rejects rapid concurrent P2P operations and aborts in-flight peer replacement when leaving a call", async () => {
      const registry = new CameraOperationRegistry();
      registry.activateSession("room-p2p");
      const activeOp = registry.begin("room-p2p")!;
      expect(activeOp).not.toBeNull();
      // Rapid second click while switch is active is rejected cleanly
      expect(registry.begin("room-p2p")).toBeNull();

      const oldTrack = { kind: "video", id: "front", readyState: "live" } as unknown as MediaStreamTrack;
      const newTrack = { kind: "video", id: "rear", readyState: "live" } as unknown as MediaStreamTrack;
      let resolveFirstReplace!: () => void;
      const sender1 = {
        track: oldTrack,
        replaceTrack: vi.fn(() => new Promise<void>((resolve) => { resolveFirstReplace = resolve; })),
      };
      const sender2 = {
        track: oldTrack,
        replaceTrack: vi.fn().mockResolvedValue(undefined),
      };
      const peer1 = { signalingState: "stable", connectionState: "connected", getSenders: () => [sender1] } as unknown as RTCPeerConnection;
      const peer2 = { signalingState: "stable", connectionState: "connected", getSenders: () => [sender2] } as unknown as RTCPeerConnection;

      const replacement = replaceOutgoingVideoTrackAcrossPeers([peer1, peer2], newTrack, oldTrack, activeOp.signal);
      await vi.waitFor(() => expect(sender1.replaceTrack).toHaveBeenCalledOnce());

      // User leaves call while sender1.replaceTrack is still pending
      registry.invalidate();
      resolveFirstReplace();

      await expect(replacement).rejects.toMatchObject({ name: "AbortError" });
      expect(sender2.replaceTrack).not.toHaveBeenCalled();
    });

    it("ignores unnegotiated mid:null transceivers, upgrades recvonly peers for renegotiation, and surfaces peers lacking a sender", async () => {
      const nextTrack = { kind: "video", id: "rear-live", readyState: "live", enabled: true } as unknown as MediaStreamTrack;
      const prevTrack = { kind: "video", id: "front-old", readyState: "ended", enabled: true } as unknown as MediaStreamTrack;

      const orphanSender = { track: null, replaceTrack: vi.fn() };
      const negotiatedRecvSender = { track: null, replaceTrack: vi.fn().mockResolvedValue(undefined) };
      const negotiatedRecvTransceiver = {
        mid: "0",
        stopped: false,
        direction: "recvonly",
        currentDirection: "recvonly",
        sender: negotiatedRecvSender,
        receiver: { track: { kind: "video" } },
      };
      const orphanTransceiver = {
        mid: null,
        stopped: false,
        direction: "sendrecv",
        currentDirection: null,
        sender: orphanSender,
        receiver: { track: { kind: "video" } },
      };
      const peerWithOrphanAndRecvOnly = {
        signalingState: "stable",
        connectionState: "connected",
        getSenders: () => [orphanSender, negotiatedRecvSender],
        getTransceivers: () => [orphanTransceiver, negotiatedRecvTransceiver],
      } as unknown as RTCPeerConnection;

      const activeSenderPeer2 = { track: prevTrack, replaceTrack: vi.fn().mockResolvedValue(undefined) };
      const activeTransceiverPeer2 = {
        mid: "1",
        stopped: false,
        direction: "sendrecv",
        currentDirection: "sendrecv",
        sender: activeSenderPeer2,
        receiver: { track: { kind: "video" } },
      };
      const activePeer2 = {
        signalingState: "stable",
        connectionState: "connected",
        getSenders: () => [activeSenderPeer2],
        getTransceivers: () => [activeTransceiverPeer2],
      } as unknown as RTCPeerConnection;

      const audioOnlyPeer3 = {
        signalingState: "stable",
        connectionState: "connected",
        getSenders: () => [{ track: { kind: "audio" }, replaceTrack: vi.fn() }],
        getTransceivers: () => [{ mid: "0", stopped: false, direction: "sendrecv", sender: { track: { kind: "audio" } }, receiver: { track: { kind: "audio" } } }],
      } as unknown as RTCPeerConnection;

      expect(findVideoRtpSender(peerWithOrphanAndRecvOnly)).toBe(negotiatedRecvSender as unknown as RTCRtpSender);
      const inspection = inspectPeerVideoTransceiver(peerWithOrphanAndRecvOnly);
      expect(inspection.needsDirectionUpgrade).toBe(true);

      const res = await replaceOutgoingVideoTrackAcrossPeers(
        [peerWithOrphanAndRecvOnly, activePeer2, audioOnlyPeer3],
        nextTrack,
        prevTrack,
      );

      expect(orphanSender.replaceTrack).not.toHaveBeenCalled();
      expect(negotiatedRecvSender.replaceTrack).toHaveBeenCalledWith(nextTrack);
      expect(negotiatedRecvTransceiver.direction).toBe("sendrecv");
      expect(activeSenderPeer2.replaceTrack).toHaveBeenCalledWith(nextTrack);
      expect(res.peersNeedingRenegotiation).toEqual([peerWithOrphanAndRecvOnly]);
      expect(res.peersWithoutVideoSender).toEqual([audioOnlyPeer3]);
      expect(res.totalActivePeers).toBe(3);

      const endedTrack = { kind: "video", id: "dead", readyState: "ended" } as unknown as MediaStreamTrack;
      await expect(
        replaceOutgoingVideoTrackAcrossPeers([activePeer2], endedTrack, prevTrack),
      ).rejects.toThrow(/not live/i);
    });

    it("collects sender/outbound-RTP diagnostics while redacting tokens, keys, and emails", async () => {
      clearCameraSwitchDiagnostics();
      const sanitized = sanitizeCameraDiagnosticError(
        new Error("Failed Bearer eyJhbGciOi.secret.token #e2ee=ABC123SECRETKEY?token=xyz user@example.com"),
      );
      expect(sanitized.message).not.toContain("eyJhbGciOi");
      expect(sanitized.message).not.toContain("ABC123SECRETKEY");
      expect(sanitized.message).not.toContain("xyz");
      expect(sanitized.message).not.toContain("user@example.com");

      const liveTrack = {
        kind: "video",
        readyState: "live",
        enabled: true,
        muted: false,
        getSettings: () => ({ width: 1280, height: 720, frameRate: 30, facingMode: "environment" }),
      } as unknown as MediaStreamTrack;
      expect(describeVideoTrackDiagnostics(liveTrack)).toEqual({
        kind: "video",
        readyState: "live",
        enabled: true,
        muted: false,
        width: 1280,
        height: 720,
        frameRate: 30,
        facingMode: "environment",
      });

      const senderWithStats = {
        track: liveTrack,
        getStats: vi.fn().mockResolvedValue(
          new Map([
            ["out-v", { type: "outbound-rtp", kind: "video", framesSent: 45, framesEncoded: 44, packetsSent: 120, bytesSent: 54000, frameWidth: 1280, frameHeight: 720, active: true }],
          ]),
        ),
      } as unknown as RTCRtpSender;
      const stats = await collectVideoOutboundStats(senderWithStats);
      expect(stats).toMatchObject({ framesSent: 45, framesEncoded: 44, bytesSent: 54000, frameWidth: 1280, frameHeight: 720 });

      const peerDiag = collectPeerSenderDiagnostics([
        {
          connectionState: "connected",
          iceConnectionState: "connected",
          signalingState: "stable",
          getSenders: () => [senderWithStats],
          getTransceivers: () => [{ mid: "1", stopped: false, direction: "sendrecv", currentDirection: "sendrecv", sender: senderWithStats, receiver: { track: { kind: "video" } } }],
        } as unknown as RTCPeerConnection,
      ]);
      expect(peerDiag[0]).toMatchObject({ hasVideoSender: true, senderTrackState: "live", transceiverMid: "1", transceiverDirection: "sendrecv" });

      recordCameraSwitchDiagnostic({ mode: "p2p", stage: "test", outcome: "info", details: { ok: true } });
      expect(getCameraSwitchDiagnostics().length).toBeGreaterThan(0);

      const constraints = buildCameraSwitchConstraints({ deviceIds: ["cam-rear"], facingMode: "environment" });
      expect(constraints[0]).toEqual({ deviceId: { exact: "cam-rear" }, width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: { ideal: "environment" } });
    });

    it("inspects selected ICE candidate pair and bidirectional audio/video RTP media flow without leaking IPs", async () => {
      const peer = {
        connectionState: "connected",
        iceConnectionState: "connected",
        iceGatheringState: "complete",
        signalingState: "stable",
        getStats: vi.fn().mockResolvedValue(
          new Map([
            ["pair-1", {
              type: "candidate-pair",
              nominated: true,
              state: "succeeded",
              localCandidateId: "loc-1",
              remoteCandidateId: "rem-1",
              bytesSent: 9000,
              bytesReceived: 12000,
              currentRoundTripTime: 0.042,
            }],
            ["loc-1", { type: "local-candidate", candidateType: "relay", protocol: "udp", ip: "198.51.100.2", port: 50123 }],
            ["rem-1", { type: "remote-candidate", candidateType: "srflx", protocol: "udp", ip: "203.0.113.9", port: 61001 }],
            ["out-a", { type: "outbound-rtp", kind: "audio", packetsSent: 20, bytesSent: 1800 }],
            ["out-v", { type: "outbound-rtp", kind: "video", packetsSent: 50, bytesSent: 42000, framesSent: 25, framesEncoded: 25 }],
            ["in-a", { type: "inbound-rtp", kind: "audio", packetsReceived: 19, bytesReceived: 1700 }],
            ["in-v", { type: "inbound-rtp", kind: "video", packetsReceived: 48, bytesReceived: 41000, framesReceived: 24, framesDecoded: 24 }],
            ["remote-in-v", { type: "remote-inbound-rtp", kind: "video", fractionLost: 0.015 }],
          ]),
        ),
      } as unknown as RTCPeerConnection;

      const report = await inspectPeerTransportStats(peer);
      expect(report).toMatchObject({
        connectionState: "connected",
        iceConnectionState: "connected",
        iceGatheringState: "complete",
        selectedCandidatePair: {
          state: "succeeded",
          localCandidateType: "relay",
          remoteCandidateType: "srflx",
          protocol: "udp",
          bytesSent: 9000,
          bytesReceived: 12000,
        },
        outboundAudio: { packets: 20, bytes: 1800 },
        outboundVideo: { packets: 50, bytes: 42000, framesSent: 25, framesEncoded: 25 },
        inboundAudio: { packets: 19, bytes: 1700 },
        inboundVideo: { packets: 48, bytes: 41000, framesReceived: 24, framesDecoded: 24 },
        remoteReportedPacketLossRate: 0.015,
      });
      expect(report && classifyP2PConnectionQuality(report)).toBe("excellent");
      expect(report && classifyP2PConnectionQuality({
        ...report,
        selectedCandidatePair: report.selectedCandidatePair
          ? { ...report.selectedCandidatePair, roundTripTimeSeconds: 0.5 }
          : null,
      })).toBe("good");
      expect(report && classifyP2PConnectionQuality({
        ...report,
        selectedCandidatePair: report.selectedCandidatePair
          ? { ...report.selectedCandidatePair, roundTripTimeSeconds: 0.9 }
          : null,
      })).toBe("poor");
      expect(report && classifyP2PConnectionQuality({
        ...report,
        selectedCandidatePair: report.selectedCandidatePair
          ? { ...report.selectedCandidatePair, roundTripTimeSeconds: 0.1 }
          : null,
        inboundAudio: { ...report.inboundAudio, packetsLost: 12 },
      })).toBe("poor");
      expect(report && classifyP2PConnectionQuality({ ...report, remoteReportedPacketLossRate: 0.15 })).toBe("poor");
      expect(report && classifyP2PConnectionQuality({ ...report, iceConnectionState: "failed" })).toBe("lost");
      expect(report && classifyP2PConnectionQuality(report, {
        ...report,
        inboundAudio: { ...report.inboundAudio, packets: 18, packetsLost: 10 },
        inboundVideo: { ...report.inboundVideo, packets: 45, packetsLost: 10 },
      })).toBe("excellent");
      expect(JSON.stringify(report)).not.toContain("198.51.100.2");
      expect(JSON.stringify(report)).not.toContain("203.0.113.9");
    });

    it("times out hung getUserMedia calls so Android camera switching never stays permanently busy and skips closed-transport senders", async () => {
      vi.useFakeTimers();
      vi.stubGlobal("navigator", {
        mediaDevices: {
          getUserMedia: vi.fn(() => new Promise<MediaStream>(() => undefined)),
        },
      });
      const pending = acquireUserMediaWithTimeout({ video: { facingMode: "environment" }, audio: false }, undefined, 100);
      const rejection = expect(pending).rejects.toMatchObject({ name: "AbortError" });
      await vi.advanceTimersByTimeAsync(110);
      await rejection;
      expect(CAMERA_GET_USER_MEDIA_TIMEOUT_MS).toBeGreaterThanOrEqual(3000);

      const videoAbort = new Error("Starting video failed");
      videoAbort.name = "AbortError";
      expect(isCameraHardwareBusyError(videoAbort)).toBe(true);

      const nextTrack = { kind: "video", id: "live-cam", readyState: "live", enabled: true } as unknown as MediaStreamTrack;
      const prevTrack = { kind: "video", id: "old-cam", readyState: "live", enabled: true } as unknown as MediaStreamTrack;
      const closedSender = { track: prevTrack, transport: { state: "closed" }, replaceTrack: vi.fn().mockRejectedValue(new Error("transport closed")) };
      const closedPeer = {
        signalingState: "stable",
        connectionState: "failed",
        getSenders: () => [closedSender],
        getTransceivers: () => [{ mid: "0", stopped: false, direction: "sendrecv", currentDirection: "sendrecv", sender: closedSender, receiver: { track: { kind: "video" } } }],
      } as unknown as RTCPeerConnection;
      const healthySender = { track: prevTrack, transport: { state: "connected" }, replaceTrack: vi.fn().mockResolvedValue(undefined) };
      const healthyPeer = {
        signalingState: "stable",
        connectionState: "connected",
        getSenders: () => [healthySender],
        getTransceivers: () => [{ mid: "0", stopped: false, direction: "sendrecv", currentDirection: "sendrecv", sender: healthySender, receiver: { track: { kind: "video" } } }],
      } as unknown as RTCPeerConnection;

      const result = await replaceOutgoingVideoTrackAcrossPeers([closedPeer, healthyPeer], nextTrack, prevTrack);
      expect(closedSender.replaceTrack).not.toHaveBeenCalled();
      expect(healthySender.replaceTrack).toHaveBeenCalledWith(nextTrack);
      expect(result.peersNeedingRenegotiation).toEqual([closedPeer]);
    });

    it("includes resolution-free fallback constraints in buildCameraSwitchConstraints for sensors that reject 1280x720", () => {
      const constraints = buildCameraSwitchConstraints({ deviceIds: ["cam-rear"], facingMode: "environment" });
      expect(constraints).toEqual([
        { deviceId: { exact: "cam-rear" }, width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: { ideal: "environment" } },
        { facingMode: { exact: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
        { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
        { deviceId: { exact: "cam-rear" }, facingMode: { ideal: "environment" } },
        { facingMode: { exact: "environment" } },
        { facingMode: { ideal: "environment" } },
      ]);
    });
  });
});
