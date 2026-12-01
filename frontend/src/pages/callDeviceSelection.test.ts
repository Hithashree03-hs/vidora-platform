import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  acquireCameraTrackWithLockRecovery,
  buildMediaConstraints,
  calculateGridColumns,
  CameraSwitchError,
  canSwitchCameraFacing,
  enumerateCallDevices,
  findVideoRtpSender,
  getParticipantInitials,
  inferCameraFacingMode,
  replaceOutgoingVideoTrackAcrossPeers,
  requestPreviewStream,
  selectNextCameraForFacing,
  stopUnusedStreamTracks,
  VideoTrackReplacementError,
} from "./callDeviceSelection";

const callsPageSource = readFileSync(new URL("./CallsPage.tsx", import.meta.url), "utf8");

describe("callDeviceSelection", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    if (typeof MediaStream === "undefined") {
      class MockMediaStream {
        getTracks() { return []; }
      }
      vi.stubGlobal("MediaStream", MockMediaStream);
    }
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
  });

  describe("group call WebRTC sender track replacement and hardware lock recovery", () => {
    it("allows a single logical camera to switch facing when the returned track confirms the target mode", async () => {
      const sameIdTrack = {
        kind: "video",
        id: "environment-track",
        readyState: "live",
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
      const rearTrack = { kind: "video", id: "cam-rear", readyState: "live", stop: vi.fn(), getSettings: () => ({ deviceId: "cam-rear", facingMode: "environment" }) } as unknown as MediaStreamTrack;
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
      expect(result).toEqual({ nextTrack: rearTrack, previousTrackStopped: true });
      expect(extraUnusedTrack.stop).toHaveBeenCalledOnce();

      // Failure after hardware release attempts to restore previous camera
      const liveFront = { kind: "video", id: "cam-front-2", readyState: "live", stop: vi.fn(), getSettings: () => ({ deviceId: "cam-front" }) } as unknown as MediaStreamTrack;
      const restoredFront = { kind: "video", id: "cam-front-restored", readyState: "live", stop: vi.fn(), getSettings: () => ({ deviceId: "cam-front" }) } as unknown as MediaStreamTrack;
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

    it("preserves an earlier exclusive lock error across multiple constraints so recovery still runs", async () => {
      const currentStop = vi.fn(() => { (currentTrack as { readyState: string }).readyState = "ended"; });
      const currentTrack = { kind: "video", id: "cam-front", readyState: "live", stop: currentStop, getSettings: () => ({ deviceId: "cam-front" }) } as unknown as MediaStreamTrack;
      const rearTrack = { kind: "video", id: "cam-rear", readyState: "live", stop: vi.fn(), getSettings: () => ({ deviceId: "cam-rear", facingMode: "environment" }) } as unknown as MediaStreamTrack;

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
      expect(result).toEqual({ nextTrack: rearTrack, previousTrackStopped: true });
    });

    it("guards screen sharing, clears stale cameraId on camera-off switch, and syncs audio-only fallback in CallsPage", () => {
      expect(callsPageSource).toContain("if (!localCameraEnabled)");
      expect(callsPageSource).toContain("Stop screen sharing before switching cameras.");
      expect(callsPageSource).toContain("disabled={p2pCameraRecoveryRequired || sharing || !canSwitchCamera}");
      expect(callsPageSource).toContain("pendingP2pCameraSwitchRef.current = true;");
      expect(callsPageSource).toContain("pendingP2pDisallowDeviceIdRef.current");
      expect(callsPageSource).toMatch(/replaceOutgoingVideoTrackAcrossPeers\(\s*peerConnections\.current\.values\(\),\s*null,\s*currentTrack,/);
      expect(callsPageSource).toContain("setLocalCameraEnabled(false);");
      expect(callsPageSource).toContain("setP2PCameraRecoveryRequired(true);");
      expect(callsPageSource).toContain("Leave and rejoin call");
      expect(callsPageSource).toContain("replaceError.recoveryRequired");
      expect(callsPageSource).not.toContain("nextTrackStillPublished");
    });
  });
});
