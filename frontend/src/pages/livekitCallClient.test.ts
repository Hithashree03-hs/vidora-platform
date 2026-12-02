import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConnectionState, RoomEvent, Track } from "livekit-client";
import { CAMERA_HARDWARE_RELEASE_RETRY_DELAYS_MS } from "./callDeviceSelection";
import { LiveKitCallSession } from "./livekitCallClient";

// Create hoisted mock definitions for Room
const { mockRoomInstance } = vi.hoisted(() => {
  const listeners: Record<string, Function[]> = {};
  let cameraEnabled = false;
  let microphoneEnabled = false;
  let e2eeEnabled = false;
  let publications: Array<{ source: string; track?: unknown }> = [];

  const mockLocalParticipant = {
    get isCameraEnabled() { return cameraEnabled; },
    get isMicrophoneEnabled() { return microphoneEnabled; },
    setCameraEnabled: vi.fn().mockImplementation(async (enabled: boolean) => { cameraEnabled = enabled; }),
    setMicrophoneEnabled: vi.fn().mockImplementation(async (enabled: boolean) => { microphoneEnabled = enabled; }),
    setScreenShareEnabled: vi.fn().mockResolvedValue(undefined),
    getTrackPublications: vi.fn(() => publications),
  };

  const mockRoom = {
    state: "disconnected",
    localParticipant: mockLocalParticipant,
    setE2EEEnabled: vi.fn().mockImplementation(async (enabled: boolean) => { e2eeEnabled = enabled; }),
    connect: vi.fn().mockImplementation(async () => {
      mockRoom.state = "connected";
      listeners["connected"]?.forEach((fn) => fn());
    }),
    disconnect: vi.fn().mockImplementation(async () => {
      mockRoom.state = "disconnected";
      listeners["disconnected"]?.forEach((fn) => fn());
    }),
    switchActiveDevice: vi.fn().mockResolvedValue(undefined),
    on: vi.fn().mockImplementation((event: string, fn: Function) => {
      if (!listeners[event]) listeners[event] = [];
      listeners[event].push(fn);
    }),
    emit: (event: string, ...args: unknown[]) => {
      listeners[event]?.forEach((fn) => fn(...args));
    },
    reset: () => {
      mockRoom.state = "disconnected";
      cameraEnabled = false;
      microphoneEnabled = false;
      e2eeEnabled = false;
      publications = [];
      for (const k of Object.keys(listeners)) delete listeners[k];
      mockLocalParticipant.setCameraEnabled.mockClear();
      mockLocalParticipant.setMicrophoneEnabled.mockClear();
      mockLocalParticipant.setScreenShareEnabled.mockClear();
      mockRoom.connect.mockClear();
      mockRoom.disconnect.mockClear();
      mockRoom.setE2EEEnabled.mockClear();
      mockRoom.switchActiveDevice.mockReset();
      mockRoom.switchActiveDevice.mockResolvedValue(undefined);
      mockRoom.on.mockClear();
      mockLocalParticipant.getTrackPublications.mockClear();
    },
  };

  return { mockRoomInstance: mockRoom };
});

vi.mock("livekit-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("livekit-client")>();
  return {
    ...actual,
    isE2EESupported: vi.fn().mockReturnValue(true),
    Room: vi.fn().mockImplementation(function () {
      return mockRoomInstance;
    }),
  };
});

describe("LiveKitCallSession", () => {
  beforeEach(() => {
    mockRoomInstance.reset();
    if (typeof MediaStream === "undefined") {
      class MockMediaStream {
        private tracks: MediaStreamTrack[];
        constructor(tracks: MediaStreamTrack[] = []) { this.tracks = [...tracks]; }
        addTrack(t: MediaStreamTrack) { this.tracks.push(t); }
        removeTrack(t: MediaStreamTrack) { this.tracks = this.tracks.filter((track) => track !== t); }
        getVideoTracks() { return this.tracks.filter((t) => t.kind === "video"); }
        getAudioTracks() { return this.tracks.filter((t) => t.kind === "audio"); }
        getTracks() { return this.tracks; }
      }
      vi.stubGlobal("MediaStream", MockMediaStream);
    }
  });

  it("initializes in disconnected state", () => {
    const session = new LiveKitCallSession();
    expect(session.getConnectionState()).toBe(ConnectionState.Disconnected);
  });

  it("connects to the LiveKit server and publishes enabled tracks", async () => {
    const onConnectionStateChanged = vi.fn();
    const session = new LiveKitCallSession({ onConnectionStateChanged });

    await session.connect("wss://livekit.example.com", "mock-token", {
      cameraEnabled: true,
      microphoneEnabled: true,
      videoDeviceId: "cam-1",
      audioDeviceId: "mic-1",
    });

    expect(mockRoomInstance.connect).toHaveBeenCalledWith("wss://livekit.example.com", "mock-token");
    expect(mockRoomInstance.localParticipant.setCameraEnabled).toHaveBeenCalledWith(true, { deviceId: "cam-1" });
    expect(mockRoomInstance.localParticipant.setMicrophoneEnabled).toHaveBeenCalledWith(true, { deviceId: "mic-1" });
    expect(onConnectionStateChanged).toHaveBeenCalledWith(ConnectionState.Connected);
  });

  it("respects muted/camera-off initial settings", async () => {
    const session = new LiveKitCallSession();
    await session.connect("wss://livekit.example.com", "mock-token", {
      cameraEnabled: false,
      microphoneEnabled: false,
    });

    expect(mockRoomInstance.localParticipant.setCameraEnabled).toHaveBeenCalledWith(false);
    expect(mockRoomInstance.localParticipant.setMicrophoneEnabled).toHaveBeenCalledWith(false);
  });

  it("activates configured end-to-end encryption before publishing local tracks", async () => {
    const workerTerminate = vi.fn();
    vi.stubGlobal("Worker", class { terminate = workerTerminate; });
    const session = new LiveKitCallSession();

    await session.connect("wss://livekit.example.com", "mock-token", {
      encryptionKey: "test-meeting-key",
      cameraEnabled: true,
      microphoneEnabled: true,
    });

    expect(mockRoomInstance.setE2EEEnabled).toHaveBeenCalledWith(true);
    expect(mockRoomInstance.setE2EEEnabled.mock.invocationCallOrder[0]).toBeLessThan(
      mockRoomInstance.localParticipant.setCameraEnabled.mock.invocationCallOrder[0],
    );
    await session.disconnect();
    expect(workerTerminate).toHaveBeenCalledOnce();
    vi.unstubAllGlobals();
  });

  it("does not enable frame encryption when no meeting encryption key is supplied", async () => {
    const session = new LiveKitCallSession();
    await session.connect("wss://livekit.example.com", "mock-token");
    expect(mockRoomInstance.setE2EEEnabled).not.toHaveBeenCalled();
  });

  it("exposes the actual local device state after each toggle", async () => {
    const session = new LiveKitCallSession();
    await session.connect("wss://livekit.example.com", "mock-token", {
      cameraEnabled: true,
      microphoneEnabled: true,
    });

    expect(session.isCameraEnabled()).toBe(true);
    expect(session.isMicrophoneEnabled()).toBe(true);
    await session.setCameraEnabled(false);
    await session.setMicrophoneEnabled(false);
    expect(session.isCameraEnabled()).toBe(false);
    expect(session.isMicrophoneEnabled()).toBe(false);
  });

  it("does not report a successful toggle when LiveKit did not change the local track", async () => {
    const session = new LiveKitCallSession();
    await session.connect("wss://livekit.example.com", "mock-token", { microphoneEnabled: true });
    mockRoomInstance.localParticipant.setMicrophoneEnabled.mockImplementationOnce(async () => undefined);

    await expect(session.setMicrophoneEnabled(false)).resolves.toBe(false);
    expect(session.isMicrophoneEnabled()).toBe(true);
  });

  it("handles remote participant tracks subscription and unsubscription", async () => {
    const onStreamsChanged = vi.fn();
    const session = new LiveKitCallSession({ onStreamsChanged });
    await session.connect("wss://livekit.example.com", "mock-token");

    const mockTrack = {
      kind: "video",
      mediaStreamTrack: { kind: "video", id: "t1" } as unknown as MediaStreamTrack,
    };
    const mockPublication = {};
    const mockParticipant = { identity: "remote-user-1" };

    mockRoomInstance.emit("trackSubscribed", mockTrack, mockPublication, mockParticipant);
    expect(onStreamsChanged).toHaveBeenCalled();
    const streamsAfterSub = onStreamsChanged.mock.calls[onStreamsChanged.mock.calls.length - 1][0];
    expect(streamsAfterSub["remote-user-1"]).toBeDefined();

    // Track unsubscribed
    mockRoomInstance.emit("trackUnsubscribed", mockTrack, mockPublication, mockParticipant);
    expect(onStreamsChanged).toHaveBeenCalled();
  });

  it("handles participant connected and disconnected events", async () => {
    const onParticipantConnected = vi.fn();
    const onParticipantDisconnected = vi.fn();
    const session = new LiveKitCallSession({ onParticipantConnected, onParticipantDisconnected });
    await session.connect("wss://livekit.example.com", "mock-token");

    const mockParticipant = { identity: "user-2" } as any;
    mockRoomInstance.emit("participantConnected", mockParticipant);
    expect(onParticipantConnected).toHaveBeenCalledWith(mockParticipant);

    mockRoomInstance.emit("participantDisconnected", mockParticipant);
    expect(onParticipantDisconnected).toHaveBeenCalledWith(mockParticipant);
  });

  it("handles active speakers change event", async () => {
    const onActiveSpeakersChanged = vi.fn();
    const session = new LiveKitCallSession({ onActiveSpeakersChanged });
    await session.connect("wss://livekit.example.com", "mock-token");

    mockRoomInstance.emit("activeSpeakersChanged", [{ identity: "speaker-1" }, { identity: "speaker-2" }]);
    expect(onActiveSpeakersChanged).toHaveBeenCalledWith(["speaker-1", "speaker-2"]);
  });

  it("reports local screen-share publish and stop events", async () => {
    const onScreenShareChanged = vi.fn();
    const session = new LiveKitCallSession({ onScreenShareChanged });
    await session.connect("wss://livekit.example.com", "mock-token");

    mockRoomInstance.emit(RoomEvent.LocalTrackPublished, { source: Track.Source.ScreenShare });
    mockRoomInstance.emit(RoomEvent.LocalTrackUnpublished, { source: Track.Source.ScreenShare });

    expect(onScreenShareChanged).toHaveBeenNthCalledWith(1, true);
    expect(onScreenShareChanged).toHaveBeenNthCalledWith(2, false);
  });

  it("exposes local LiveKit publications for the video tile and audio activity monitor", async () => {
    const cameraTrack = { kind: "video", id: "camera", readyState: "live" } as unknown as MediaStreamTrack;
    const micTrack = { kind: "audio", id: "microphone", readyState: "live" } as unknown as MediaStreamTrack;
    const screenTrack = { kind: "video", id: "screen", readyState: "live" } as unknown as MediaStreamTrack;
    mockRoomInstance.localParticipant.getTrackPublications.mockReturnValue([
      { source: Track.Source.Camera, track: { mediaStreamTrack: cameraTrack } },
      { source: Track.Source.Microphone, track: { mediaStreamTrack: micTrack } },
      { source: Track.Source.ScreenShare, track: { mediaStreamTrack: screenTrack } },
    ]);
    const session = new LiveKitCallSession();
    await session.connect("wss://livekit.example.com", "mock-token");

    const stream = session.getLocalMediaStream() as unknown as { getTracks: () => MediaStreamTrack[] };
    expect(stream.getTracks()).toEqual([screenTrack, cameraTrack, micTrack]);
  });

  it("switches camera and microphone devices", async () => {
    const cameraSettings = { deviceId: "front-cam", facingMode: "user" };
    const cameraTrack = {
      kind: "video",
      readyState: "live",
      enabled: true,
      muted: false,
      getSettings: () => ({ ...cameraSettings }),
    } as unknown as MediaStreamTrack;
    mockRoomInstance.localParticipant.getTrackPublications.mockReturnValue([
      { source: "camera", track: { mediaStreamTrack: cameraTrack } },
    ]);
    mockRoomInstance.switchActiveDevice.mockImplementation(async (kind: string, deviceId: string) => {
      if (kind === "videoinput") cameraSettings.deviceId = deviceId;
      return undefined;
    });
    const session = new LiveKitCallSession();
    await session.connect("wss://livekit.example.com", "mock-token");

    const camSwitched = await session.switchCamera("new-cam-id");
    expect(camSwitched).toBe(true);
    expect(mockRoomInstance.switchActiveDevice).toHaveBeenCalledWith("videoinput", "new-cam-id");

    const micSwitched = await session.switchMicrophone("new-mic-id");
    expect(micSwitched).toBe(true);
    expect(mockRoomInstance.switchActiveDevice).toHaveBeenCalledWith("audioinput", "new-mic-id");
  });

  it("switches a LiveKit camera using facing mode without replacing the room", async () => {
    const cameraSettings = { deviceId: "front-cam", facingMode: "user" };
    const restartTrack = vi.fn().mockImplementation(async (options: { deviceId?: string; facingMode?: "user" | "environment" }) => {
      if (options.deviceId) cameraSettings.deviceId = options.deviceId;
      if (options.facingMode) cameraSettings.facingMode = options.facingMode;
    });
    const cameraTrack = {
      kind: "video",
      readyState: "live",
      enabled: true,
      muted: false,
      getSettings: () => ({ ...cameraSettings }),
    } as unknown as MediaStreamTrack;
    mockRoomInstance.localParticipant.getTrackPublications.mockReturnValue([
      { source: "camera", track: { restartTrack, mediaStreamTrack: cameraTrack } },
    ]);
    const session = new LiveKitCallSession();
    await session.connect("wss://livekit.example.com", "mock-token");

    await expect(session.switchCameraFacingMode("environment")).resolves.toBe(true);
    expect(restartTrack).toHaveBeenCalledWith({ facingMode: "environment" });
  });

  it("falls back from a stale LiveKit device ID to facing mode only", async () => {
    const cameraSettings = { deviceId: "cam-front", facingMode: "user" };
    const restartTrack = vi.fn().mockImplementation(async (options: { deviceId?: string; facingMode?: "user" | "environment" }) => {
      if (options.deviceId) throw new Error("Selected device ID is stale");
      cameraSettings.deviceId = "cam-rear-current-id";
      cameraSettings.facingMode = options.facingMode ?? cameraSettings.facingMode;
    });
    const cameraTrack = {
      kind: "video",
      readyState: "live",
      enabled: true,
      muted: false,
      getSettings: () => ({ ...cameraSettings }),
    } as unknown as MediaStreamTrack;
    mockRoomInstance.localParticipant.getTrackPublications.mockReturnValue([
      { source: "camera", track: { restartTrack, mediaStreamTrack: cameraTrack } },
    ]);
    mockRoomInstance.switchActiveDevice.mockResolvedValue(false);
    const session = new LiveKitCallSession();
    await session.connect("wss://livekit.example.com", "mock-token", { cameraEnabled: true, videoDeviceId: "cam-front" });

    await expect(session.switchCameraFacingMode("environment", "cam-rear-stale")).resolves.toBe(true);
    expect(restartTrack).toHaveBeenNthCalledWith(1, { deviceId: "cam-rear-stale", facingMode: "environment" });
    expect(restartTrack).toHaveBeenNthCalledWith(2, { facingMode: "environment" });
  });

  it("uses a new unmuted track as constraint evidence when getSettings is unavailable", async () => {
    let currentTrack = {
      kind: "video", readyState: "live", enabled: true, muted: false,
    } as unknown as MediaStreamTrack;
    const initialTrack = currentTrack;
    const restartTrack = vi.fn().mockImplementation(async () => {
      currentTrack = {
        kind: "video", readyState: "live", enabled: true, muted: false,
      } as unknown as MediaStreamTrack;
    });
    const cameraPublication = {
      get mediaStreamTrack() { return currentTrack; },
      restartTrack,
    };
    mockRoomInstance.localParticipant.getTrackPublications.mockReturnValue([
      { source: "camera", track: cameraPublication },
    ]);
    const session = new LiveKitCallSession();
    await session.connect("wss://livekit.example.com", "mock-token", { cameraEnabled: true });

    await expect(session.switchCameraFacingMode("environment")).resolves.toBe(true);
    expect(session.getActiveVideoTrack()).not.toBe(initialTrack);
    expect(session.getCameraVerification()).toBe("constraint");
  });

  it("remembers a facing-mode choice made while the LiveKit camera is off", async () => {
    const session = new LiveKitCallSession();
    await session.connect("wss://livekit.example.com", "mock-token", { cameraEnabled: false });
    await expect(session.switchCameraFacingMode("environment")).resolves.toBe(true);
    expect(mockRoomInstance.switchActiveDevice).not.toHaveBeenCalled();
    await expect(session.setCameraEnabled(true)).resolves.toBe(true);
    expect(mockRoomInstance.localParticipant.setCameraEnabled).toHaveBeenLastCalledWith(true, { facingMode: "environment" });
  });

  it("switches to an explicit opposing deviceId on front/rear switch without reconnecting and remembers deviceId when camera is off", async () => {
    const cameraSettings = { deviceId: "cam-front", facingMode: "user" };
    const restartTrack = vi.fn().mockImplementation(async (options: { deviceId?: string; facingMode?: "user" | "environment" }) => {
      if (options.deviceId) cameraSettings.deviceId = options.deviceId;
      if (options.facingMode) cameraSettings.facingMode = options.facingMode;
    });
    const cameraTrack = {
      kind: "video",
      id: "live-cam",
      get readyState() { return "live"; },
      enabled: true,
      muted: false,
      getSettings: () => ({ ...cameraSettings }),
    } as unknown as MediaStreamTrack;
    mockRoomInstance.localParticipant.getTrackPublications.mockReturnValue([
      { source: "camera", track: { restartTrack, mediaStreamTrack: cameraTrack } },
    ]);
    mockRoomInstance.switchActiveDevice.mockImplementation(async (kind: string, deviceId: string) => {
      if (kind === "videoinput") {
        cameraSettings.deviceId = deviceId;
        cameraSettings.facingMode = deviceId === "cam-back" ? "environment" : "user";
      }
      return undefined;
    });
    const session = new LiveKitCallSession();
    await session.connect("wss://livekit.example.com", "mock-token", { cameraEnabled: true, videoDeviceId: "cam-front" });

    await expect(session.switchCameraFacingMode("environment", "cam-back")).resolves.toBe(true);
    expect(mockRoomInstance.switchActiveDevice).toHaveBeenCalledWith("videoinput", "cam-back");
    expect(mockRoomInstance.disconnect).not.toHaveBeenCalled();
    expect(session.getActiveVideoTrack()).toMatchObject({ id: "live-cam" });

    // Falls back to restartTrack if explicit device switch resolves false OR rejects
    mockRoomInstance.switchActiveDevice.mockResolvedValueOnce(false);
    await expect(session.switchCameraFacingMode("user", "cam-front")).resolves.toBe(true);
    expect(restartTrack).toHaveBeenLastCalledWith({ deviceId: "cam-front", facingMode: "user" });

    mockRoomInstance.switchActiveDevice.mockRejectedValueOnce(new Error("device unavailable"));
    await expect(session.switchCameraFacingMode("environment", "cam-back")).resolves.toBe(true);
    expect(restartTrack).toHaveBeenLastCalledWith({ deviceId: "cam-back", facingMode: "environment" });

    // A failed target restart restores the previous device and preference.
    cameraSettings.deviceId = "cam-front";
    cameraSettings.facingMode = "user";
    const onError = vi.fn();
    const errSession = new LiveKitCallSession({ onError });
    await errSession.connect("wss://livekit.example.com", "mock-token", { cameraEnabled: true, videoDeviceId: "cam-front" });
    mockRoomInstance.switchActiveDevice.mockResolvedValueOnce(false);
    restartTrack.mockRejectedValueOnce(new Error("target camera unavailable"));
    restartTrack.mockRejectedValueOnce(new Error("facing-mode fallback unavailable"));
    await expect(errSession.switchCamera("cam-back", "environment")).resolves.toBe(false);
    expect(onError).toHaveBeenCalled();
    await errSession.setCameraEnabled(false);
    await errSession.setCameraEnabled(true);
    expect(mockRoomInstance.localParticipant.setCameraEnabled).toHaveBeenLastCalledWith(true, { deviceId: "cam-front" });

    // switchCameraFacingMode rolls back preference if both switchActiveDevice and restartTrack fail
    mockRoomInstance.switchActiveDevice.mockResolvedValueOnce(false);
    restartTrack.mockRejectedValueOnce(new Error("camera busy"));
    restartTrack.mockRejectedValueOnce(new Error("facing-mode fallback unavailable"));
    await expect(errSession.switchCameraFacingMode("environment", "cam-back")).resolves.toBe(false);
    await errSession.setCameraEnabled(false);
    await errSession.setCameraEnabled(true);
    expect(mockRoomInstance.localParticipant.setCameraEnabled).toHaveBeenLastCalledWith(true, { deviceId: "cam-front" });

    // While camera is off, switching stores target deviceId for the next enable without waking hardware
    await session.setCameraEnabled(false);
    mockRoomInstance.switchActiveDevice.mockClear();
    await expect(session.switchCameraFacingMode("environment", "cam-back")).resolves.toBe(true);
    expect(mockRoomInstance.switchActiveDevice).not.toHaveBeenCalled();
    await expect(session.setCameraEnabled(true)).resolves.toBe(true);
    expect(mockRoomInstance.localParticipant.setCameraEnabled).toHaveBeenLastCalledWith(true, { deviceId: "cam-back" });
  });

  it("restores the previous LiveKit camera when a failed switch has ended its track", async () => {
    const cameraSettings = { deviceId: "cam-front", facingMode: "user" };
    let cameraReadyState: "live" | "ended" = "live";
    const restartTrack = vi.fn().mockImplementation(async (options: { deviceId?: string; facingMode?: "user" | "environment" }) => {
      if (options.facingMode === "environment") throw new Error("rear camera unavailable");
      cameraSettings.deviceId = options.deviceId ?? cameraSettings.deviceId;
      cameraSettings.facingMode = options.facingMode ?? cameraSettings.facingMode;
      cameraReadyState = "live";
    });
    const cameraTrack = {
      kind: "video",
      enabled: true,
      muted: false,
      get readyState() { return cameraReadyState; },
      getSettings: () => ({ ...cameraSettings }),
    } as unknown as MediaStreamTrack;
    mockRoomInstance.localParticipant.getTrackPublications.mockReturnValue([
      { source: "camera", track: { restartTrack, mediaStreamTrack: cameraTrack } },
    ]);
    mockRoomInstance.switchActiveDevice.mockImplementationOnce(async () => {
      cameraReadyState = "ended";
      throw new Error("LiveKit stopped the active camera before the replacement failed");
    });

    const session = new LiveKitCallSession();
    await session.connect("wss://livekit.example.com", "mock-token", { cameraEnabled: true, videoDeviceId: "cam-front" });

    await expect(session.switchCameraFacingMode("environment", "cam-back")).resolves.toBe(false);
    expect(restartTrack).toHaveBeenNthCalledWith(1, { deviceId: "cam-back", facingMode: "environment" });
    expect(restartTrack).toHaveBeenNthCalledWith(2, { facingMode: "environment" });
    expect(restartTrack).toHaveBeenNthCalledWith(3, { deviceId: "cam-front", facingMode: "user" });
    expect(session.getActiveVideoTrack()).toBe(cameraTrack);
    expect(session.getActiveVideoTrack()?.getSettings()).toEqual({ deviceId: "cam-front", facingMode: "user" });
  });

  it("waits for Android camera hardware to release and retries the published LiveKit track", async () => {
    const cameraSettings = { deviceId: "cam-front", facingMode: "user" };
    let frontState: "live" | "ended" = "live";
    let publishedTrack: MediaStreamTrack;
    let stoppedAt = 0;
    const frontTrack = {
      kind: "video",
      get readyState() { return frontState; },
      enabled: true,
      muted: false,
      getSettings: () => ({ deviceId: "cam-front", facingMode: "user" }),
      stop: vi.fn(() => { frontState = "ended"; stoppedAt = Date.now(); }),
    } as unknown as MediaStreamTrack;
    const rearTrack = {
      kind: "video",
      id: "cam-rear-livekit",
      readyState: "live",
      enabled: true,
      muted: false,
      getSettings: () => ({ ...cameraSettings }),
    } as unknown as MediaStreamTrack;
    publishedTrack = frontTrack;

    const busy = new Error("Could not start video source: camera hardware is busy");
    busy.name = "NotReadableError";
    let restartAttempts = 0;
    const restartTrack = vi.fn(async (options: { deviceId?: string; facingMode?: "user" | "environment" }) => {
      restartAttempts += 1;
      if (Date.now() - stoppedAt < 500) throw busy;
      cameraSettings.deviceId = options.deviceId ?? "cam-rear";
      cameraSettings.facingMode = options.facingMode ?? "environment";
      publishedTrack = rearTrack;
    });
    const cameraPublication = {
      restartTrack,
      get mediaStreamTrack() { return publishedTrack; },
    };
    mockRoomInstance.localParticipant.getTrackPublications.mockReturnValue([
      { source: "camera", track: cameraPublication },
    ]);
    mockRoomInstance.switchActiveDevice.mockImplementationOnce(async () => {
      frontTrack.stop();
      throw busy;
    });

    const session = new LiveKitCallSession();
    await session.connect("wss://livekit.example.com", "mock-token", {
      cameraEnabled: true,
      videoDeviceId: "cam-front",
    });

    await expect(session.switchCameraFacingMode("environment", "cam-rear")).resolves.toBe(true);

    expect(restartTrack).toHaveBeenCalledTimes(2);
    expect(Date.now() - stoppedAt).toBeGreaterThanOrEqual(CAMERA_HARDWARE_RELEASE_RETRY_DELAYS_MS[0] + CAMERA_HARDWARE_RELEASE_RETRY_DELAYS_MS[1]);
    expect(session.getActiveVideoTrack()).toBe(rearTrack);
    expect(session.getLocalMediaStream()?.getVideoTracks()).toContain(rearTrack);
    expect(mockRoomInstance.disconnect).not.toHaveBeenCalled();
  });

  it("turns the LiveKit camera off when neither the new nor previous camera can be restored", async () => {
    let cameraReadyState: "live" | "ended" = "live";
    const restartTrack = vi.fn().mockRejectedValue(new Error("camera unavailable"));
    const cameraTrack = {
      kind: "video",
      enabled: true,
      muted: false,
      get readyState() { return cameraReadyState; },
      getSettings: () => ({ deviceId: "cam-front", facingMode: "user" }),
    } as unknown as MediaStreamTrack;
    mockRoomInstance.localParticipant.getTrackPublications.mockReturnValue([
      { source: "camera", track: { restartTrack, mediaStreamTrack: cameraTrack } },
    ]);
    mockRoomInstance.switchActiveDevice.mockImplementationOnce(async () => {
      cameraReadyState = "ended";
      throw new Error("camera switch failed");
    });
    const session = new LiveKitCallSession();
    await session.connect("wss://livekit.example.com", "mock-token", { cameraEnabled: true, videoDeviceId: "cam-front" });

    await expect(session.switchCameraFacingMode("environment", "cam-back")).resolves.toBe(false);
    expect(session.isCameraEnabled()).toBe(false);
    expect(session.getActiveVideoTrack()).toBeNull();
  });

  it("stops a camera track that LiveKit acquires after the session was disconnected", async () => {
    let resolveRestart!: () => void;
    const previousTrack = { kind: "video", readyState: "live", enabled: true, muted: false } as unknown as MediaStreamTrack;
    const lateTrack = { kind: "video", readyState: "live", enabled: true, muted: false, stop: vi.fn() } as unknown as MediaStreamTrack;
    let publishedTrack = previousTrack;
    const restartTrack = vi.fn(() => new Promise<void>((resolve) => { resolveRestart = () => { publishedTrack = lateTrack; resolve(); }; }));
    const publication = { restartTrack, get mediaStreamTrack() { return publishedTrack; } };
    mockRoomInstance.localParticipant.getTrackPublications.mockReturnValue([{ source: "camera", track: publication }]);
    mockRoomInstance.switchActiveDevice.mockResolvedValue(false);
    const session = new LiveKitCallSession();
    await session.connect("wss://livekit.example.com", "mock-token", { cameraEnabled: true });
    const controller = new AbortController();
    const pendingSwitch = session.switchCameraFacingMode("environment", "cam-rear", controller.signal);
    await vi.waitFor(() => expect(restartTrack).toHaveBeenCalledOnce());

    controller.abort();
    await session.disconnect();
    resolveRestart();
    await expect(pendingSwitch).resolves.toBe(false);
    expect(lateTrack.stop).toHaveBeenCalledOnce();
  });

  it("disconnects cleanly", async () => {
    const onConnectionStateChanged = vi.fn();
    const session = new LiveKitCallSession({ onConnectionStateChanged });
    await session.connect("wss://livekit.example.com", "mock-token");

    await session.disconnect();
    expect(mockRoomInstance.disconnect).toHaveBeenCalled();
    expect(onConnectionStateChanged).toHaveBeenCalledWith(ConnectionState.Disconnected);
  });
});
