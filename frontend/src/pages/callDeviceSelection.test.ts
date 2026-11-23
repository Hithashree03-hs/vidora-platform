import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildMediaConstraints,
  calculateGridColumns,
  enumerateCallDevices,
  getParticipantInitials,
  requestPreviewStream,
} from "./callDeviceSelection";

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
});
