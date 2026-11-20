import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConnectionState } from "livekit-client";
import { LiveKitCallSession } from "./livekitCallClient";

// Create hoisted mock definitions for Room
const { mockRoomInstance } = vi.hoisted(() => {
  const listeners: Record<string, Function[]> = {};
  let cameraEnabled = false;
  let microphoneEnabled = false;

  const mockLocalParticipant = {
    get isCameraEnabled() { return cameraEnabled; },
    get isMicrophoneEnabled() { return microphoneEnabled; },
    setCameraEnabled: vi.fn().mockImplementation(async (enabled: boolean) => { cameraEnabled = enabled; }),
    setMicrophoneEnabled: vi.fn().mockImplementation(async (enabled: boolean) => { microphoneEnabled = enabled; }),
    setScreenShareEnabled: vi.fn().mockResolvedValue(undefined),
  };

  const mockRoom = {
    state: "disconnected",
    localParticipant: mockLocalParticipant,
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
      for (const k of Object.keys(listeners)) delete listeners[k];
      mockLocalParticipant.setCameraEnabled.mockClear();
      mockLocalParticipant.setMicrophoneEnabled.mockClear();
      mockLocalParticipant.setScreenShareEnabled.mockClear();
      mockRoom.connect.mockClear();
      mockRoom.disconnect.mockClear();
      mockRoom.switchActiveDevice.mockClear();
      mockRoom.on.mockClear();
    },
  };

  return { mockRoomInstance: mockRoom };
});

vi.mock("livekit-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("livekit-client")>();
  return {
    ...actual,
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
        private tracks: MediaStreamTrack[] = [];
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

  it("switches camera and microphone devices", async () => {
    const session = new LiveKitCallSession();
    await session.connect("wss://livekit.example.com", "mock-token");

    const camSwitched = await session.switchCamera("new-cam-id");
    expect(camSwitched).toBe(true);
    expect(mockRoomInstance.switchActiveDevice).toHaveBeenCalledWith("videoinput", "new-cam-id");

    const micSwitched = await session.switchMicrophone("new-mic-id");
    expect(micSwitched).toBe(true);
    expect(mockRoomInstance.switchActiveDevice).toHaveBeenCalledWith("audioinput", "new-mic-id");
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
