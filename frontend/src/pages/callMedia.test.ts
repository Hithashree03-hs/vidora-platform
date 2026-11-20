import { describe, expect, it, vi } from "vitest";
import { attachVideoStream, getLocalTrackEnabled, getMediaAccessError, setLocalTrackEnabled, stopMediaStream } from "./callMedia";

describe("local call media", () => {
  it("explains permission and missing-device failures", () => {
    expect(getMediaAccessError({ name: "NotAllowedError" })).toContain("permissions");
    expect(getMediaAccessError({ name: "NotFoundError" })).toContain("No camera or microphone");
  });

  it("attaches a stream to the mounted preview and starts playback", async () => {
    const stream = {} as MediaStream;
    const video = { srcObject: null, play: vi.fn().mockResolvedValue(undefined) } as unknown as HTMLVideoElement;
    await expect(attachVideoStream(video, stream)).resolves.toBe(true);
    expect(video.srcObject).toBe(stream);
    expect(video.play).toHaveBeenCalledOnce();
  });

  it("reports when the conditional video element has not mounted yet", async () => {
    await expect(attachVideoStream(null, {} as MediaStream)).resolves.toBe(false);
  });

  it("stops every local media track during call cleanup", () => {
    const audio = { stop: vi.fn() } as unknown as MediaStreamTrack;
    const video = { stop: vi.fn() } as unknown as MediaStreamTrack;
    stopMediaStream({ getTracks: () => [audio, video] } as unknown as MediaStream);
    expect(audio.stop).toHaveBeenCalledOnce();
    expect(video.stop).toHaveBeenCalledOnce();
    expect(() => stopMediaStream(null)).not.toThrow();
  });

  it("reads and changes only the requested live local media track", () => {
    const audio = { kind: "audio", enabled: true, readyState: "live" } as unknown as MediaStreamTrack;
    const video = { kind: "video", enabled: true, readyState: "live" } as unknown as MediaStreamTrack;
    const stream = { getTracks: () => [audio, video] } as unknown as MediaStream;

    expect(getLocalTrackEnabled(stream, "audio")).toBe(true);
    expect(setLocalTrackEnabled(stream, "audio", false)).toBe(true);
    expect(getLocalTrackEnabled(stream, "audio")).toBe(false);
    expect(video.enabled).toBe(true);
    expect(setLocalTrackEnabled(null, "video", false)).toBe(false);
    expect(getLocalTrackEnabled(null, "video")).toBeNull();
  });
});
