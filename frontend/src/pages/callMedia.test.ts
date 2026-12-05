import { afterEach, describe, expect, it, vi } from "vitest";
import { attachVideoStream, attachVideoStreamWithRetries, getLocalTrackEnabled, getMediaAccessError, mergeRemoteMediaTracks, removeRemoteMediaTrack, setLocalTrackEnabled, stopMediaStream, waitForVideoTrackFrame } from "./callMedia";

afterEach(() => vi.unstubAllGlobals());

describe("local call media", () => {
  it("explains permission and missing-device failures", () => {
    expect(getMediaAccessError({ name: "NotAllowedError" })).toContain("permissions");
    expect(getMediaAccessError({ name: "NotFoundError" })).toContain("No camera or microphone");
  });

  it("attaches a stream to the mounted preview and starts playback", async () => {
    const stream = {} as MediaStream;
    const video = {
      srcObject: null,
      play: vi.fn().mockResolvedValue(undefined),
      requestVideoFrameCallback: vi.fn((callback: VideoFrameRequestCallback) => {
        callback(1, { width: 640, height: 480 } as VideoFrameCallbackMetadata);
        return 1;
      }),
      cancelVideoFrameCallback: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as HTMLVideoElement;
    await expect(attachVideoStream(video, stream)).resolves.toBe(true);
    expect(video.srcObject).toBe(stream);
    expect(video.play).toHaveBeenCalledOnce();
  });

  it("attaches a remote participant stream and waits for an actual decoded frame", async () => {
    const stream = {} as MediaStream;
    const video = {
      srcObject: null,
      play: vi.fn().mockResolvedValue(undefined),
      requestVideoFrameCallback: vi.fn((callback: VideoFrameRequestCallback) => {
        queueMicrotask(() => callback(1, { width: 1280, height: 720 } as VideoFrameCallbackMetadata));
        return 1;
      }),
      cancelVideoFrameCallback: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as HTMLVideoElement;

    await expect(attachVideoStream(video, stream)).resolves.toBe(true);
    expect(video.srcObject).toBe(stream);
    expect(video.play).toHaveBeenCalledOnce();
  });

  it("reports playback rejection instead of clearing the preview error", async () => {
    const video = { srcObject: null, play: vi.fn().mockRejectedValue(new Error("autoplay blocked")) } as unknown as HTMLVideoElement;
    await expect(attachVideoStream(video, {} as MediaStream)).resolves.toBe(false);
  });

  it("reattaches the same local preview stream after a transient mobile playback failure", async () => {
    const stream = {} as MediaStream;
    const video = {
      srcObject: null,
      play: vi.fn().mockRejectedValueOnce(new Error("temporary decoder startup failure")).mockResolvedValue(undefined),
      requestVideoFrameCallback: vi.fn((callback: VideoFrameRequestCallback) => {
        queueMicrotask(() => callback(1, { width: 640, height: 480 } as VideoFrameCallbackMetadata));
        return 1;
      }),
      cancelVideoFrameCallback: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as HTMLVideoElement;

    await expect(attachVideoStreamWithRetries(video, stream, { retryDelaysMs: [0], firstFrameTimeoutMs: 100 }))
      .resolves.toBe(true);
    expect(video.srcObject).toBe(stream);
    expect(video.play).toHaveBeenCalledTimes(2);
  });

  it("cancels preview playback retries when the tile is replaced or unmounted", async () => {
    const controller = new AbortController();
    const stream = {} as MediaStream;
    const video = {
      srcObject: null,
      play: vi.fn().mockRejectedValue(new Error("temporary decoder startup failure")),
      requestVideoFrameCallback: vi.fn(() => 1),
      cancelVideoFrameCallback: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as HTMLVideoElement;

    const attachment = attachVideoStreamWithRetries(video, stream, {
      signal: controller.signal,
      retryDelaysMs: [1_000],
      firstFrameTimeoutMs: 100,
    });
    await Promise.resolve();
    controller.abort();
    await expect(attachment).resolves.toBe(false);
    expect(video.play).toHaveBeenCalledOnce();
  });

  it("fails when playback starts but no rendered video frame arrives before timeout", async () => {
    const video = {
      srcObject: null,
      play: vi.fn().mockResolvedValue(undefined),
      requestVideoFrameCallback: vi.fn(() => 7),
      cancelVideoFrameCallback: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as HTMLVideoElement;
    await expect(attachVideoStream(video, {} as MediaStream, { firstFrameTimeoutMs: 0 })).resolves.toBe(false);
    expect(video.cancelVideoFrameCallback).toHaveBeenCalledWith(7);
  });

  it("keeps waiting when an early frame callback has no dimensions and accepts a later decoded frame", async () => {
    let callbackCount = 0;
    const video = {
      srcObject: null,
      play: vi.fn().mockResolvedValue(undefined),
      requestVideoFrameCallback: vi.fn((callback: VideoFrameRequestCallback) => {
        callbackCount += 1;
        const count = callbackCount;
        setTimeout(() => callback(1, count === 1
          ? { width: 0, height: 0 } as VideoFrameCallbackMetadata
          : { width: 640, height: 480 } as VideoFrameCallbackMetadata), 0);
        return count;
      }),
      cancelVideoFrameCallback: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as HTMLVideoElement;

    await expect(attachVideoStream(video, {} as MediaStream, { firstFrameTimeoutMs: 100 })).resolves.toBe(true);
    expect(callbackCount).toBe(2);
  });

  it("combines streamless P2P audio and video tracks and replaces stale video without losing audio", () => {
    class TestMediaStream {
      constructor(private readonly tracks: MediaStreamTrack[] = []) {}
      getTracks() { return this.tracks; }
    }
    vi.stubGlobal("MediaStream", TestMediaStream);

    const audio = { id: "remote-audio", kind: "audio", readyState: "live" } as unknown as MediaStreamTrack;
    const firstVideo = { id: "remote-video-front", kind: "video", readyState: "live" } as unknown as MediaStreamTrack;
    const rearVideo = { id: "remote-video-rear", kind: "video", readyState: "live" } as unknown as MediaStreamTrack;
    const withAudio = mergeRemoteMediaTracks(null, [], audio)!;
    const withVideo = mergeRemoteMediaTracks(withAudio, [], firstVideo)!;
    const replaced = mergeRemoteMediaTracks(withVideo, [], rearVideo)!;

    expect(withVideo.getTracks()).toEqual([audio, firstVideo]);
    expect(replaced.getTracks()).toEqual([audio, rearVideo]);
    expect(removeRemoteMediaTrack(replaced, rearVideo)?.getTracks()).toEqual([audio]);
    expect(removeRemoteMediaTrack(replaced, audio)?.getTracks()).toEqual([rearVideo]);
  });

  it("verifies a candidate camera by decoding a frame before publication", async () => {
    class TestMediaStream {
      constructor(private readonly tracks: MediaStreamTrack[] = []) {}
      getTracks() { return this.tracks; }
    }
    const video = {
      srcObject: null,
      style: {} as CSSStyleDeclaration,
      autoplay: false,
      muted: false,
      playsInline: false,
      play: vi.fn().mockResolvedValue(undefined),
      pause: vi.fn(),
      remove: vi.fn(),
      requestVideoFrameCallback: vi.fn((callback: VideoFrameRequestCallback) => {
        queueMicrotask(() => callback(1, { width: 640, height: 480 } as VideoFrameCallbackMetadata));
        return 1;
      }),
      cancelVideoFrameCallback: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as HTMLVideoElement;
    const appendChild = vi.fn();
    vi.stubGlobal("MediaStream", TestMediaStream);
    vi.stubGlobal("document", { createElement: vi.fn(() => video), body: { appendChild }, documentElement: { appendChild } });
    const track = { kind: "video", readyState: "live", enabled: true, muted: false } as unknown as MediaStreamTrack;

    await expect(waitForVideoTrackFrame(track)).resolves.toBe(true);
    expect(video.autoplay).toBe(true);
    expect(video.muted).toBe(true);
    expect(video.playsInline).toBe(true);
    expect(appendChild).toHaveBeenCalledWith(video);
    expect(video.pause).toHaveBeenCalledOnce();
    expect(video.srcObject).toBeNull();
  });

  it("keeps probe video visible to mobile Chromium compositors and resolves via loadeddata even without rVFC callbacks", async () => {
    class TestMediaStream {
      constructor(private readonly tracks: MediaStreamTrack[] = []) {}
      getTracks() { return this.tracks; }
    }
    const listeners = new Map<string, EventListener>();
    const video = {
      srcObject: null,
      style: {} as CSSStyleDeclaration,
      autoplay: false,
      muted: false,
      playsInline: false,
      readyState: 0,
      videoWidth: 0,
      videoHeight: 0,
      play: vi.fn().mockImplementation(async () => {
        video.readyState = 2;
        video.videoWidth = 720;
        video.videoHeight = 1280;
        listeners.get("loadeddata")?.(new Event("loadeddata"));
      }),
      pause: vi.fn(),
      remove: vi.fn(),
      requestVideoFrameCallback: vi.fn(() => 1),
      cancelVideoFrameCallback: vi.fn(),
      addEventListener: vi.fn((name: string, listener: EventListener) => listeners.set(name, listener)),
      removeEventListener: vi.fn((name: string) => listeners.delete(name)),
    } as unknown as HTMLVideoElement;
    vi.stubGlobal("MediaStream", TestMediaStream);
    vi.stubGlobal("document", { createElement: vi.fn(() => video), body: { appendChild: vi.fn() }, documentElement: { appendChild: vi.fn() } });
    const track = { kind: "video", readyState: "live", enabled: true, muted: false } as unknown as MediaStreamTrack;

    await expect(waitForVideoTrackFrame(track, { timeoutMs: 100 })).resolves.toBe(true);
    expect(video.style.left).toBe("0");
    expect(video.style.opacity).not.toBe("0");
  });

  it("cleans up frame listeners when video.play() rejects on preview failure", async () => {
    const removeEventListener = vi.fn();
    const cancelVideoFrameCallback = vi.fn();
    const video = {
      srcObject: null,
      readyState: 0,
      videoWidth: 0,
      videoHeight: 0,
      play: vi.fn().mockRejectedValue(new Error("NotAllowedError")),
      requestVideoFrameCallback: vi.fn(() => 99),
      cancelVideoFrameCallback,
      addEventListener: vi.fn(),
      removeEventListener,
    } as unknown as HTMLVideoElement;

    await expect(attachVideoStream(video, {} as MediaStream)).resolves.toBe(false);
    expect(cancelVideoFrameCallback).toHaveBeenCalledWith(99);
    expect(removeEventListener).toHaveBeenCalled();
  });

  it("rejects a candidate camera when playback has no decoded frame", async () => {
    class TestMediaStream {
      constructor(private readonly tracks: MediaStreamTrack[] = []) {}
      getTracks() { return this.tracks; }
    }
    const video = {
      srcObject: null,
      style: {} as CSSStyleDeclaration,
      autoplay: false,
      muted: false,
      playsInline: false,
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
    const track = { kind: "video", readyState: "live", enabled: true, muted: false } as unknown as MediaStreamTrack;

    await expect(waitForVideoTrackFrame(track, { timeoutMs: 0 })).resolves.toBe(false);
  });

  it("accepts a decoded frame on browsers without requestVideoFrameCallback", async () => {
    const listeners = new Map<string, EventListener>();
    const video = {
      srcObject: null,
      play: vi.fn().mockResolvedValue(undefined),
      readyState: 2,
      videoWidth: 640,
      videoHeight: 480,
      addEventListener: vi.fn((name: string, listener: EventListener) => {
        listeners.set(name, listener);
        if (name === "loadeddata") queueMicrotask(() => listener(new Event("loadeddata")));
      }),
      removeEventListener: vi.fn((name: string) => listeners.delete(name)),
    } as unknown as HTMLVideoElement;
    await expect(attachVideoStream(video, {} as MediaStream)).resolves.toBe(true);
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

  it("avoids redundant srcObject reassignment on in-place track unmute while resetting stalled retries", async () => {
    const stream = { getTracks: () => [] } as unknown as MediaStream;
    let srcAssignments = 0;
    let assignedSrc: MediaStream | null = stream;
    const listeners = new Map<string, EventListener>();
    const video = {
      get srcObject() { return assignedSrc; },
      set srcObject(value: MediaStream | null) {
        srcAssignments += 1;
        assignedSrc = value;
      },
      readyState: 0,
      videoWidth: 0,
      videoHeight: 0,
      play: vi.fn()
        .mockResolvedValueOnce(undefined)
        .mockImplementationOnce(async () => {
          video.readyState = 2;
          video.videoWidth = 1280;
          video.videoHeight = 720;
          listeners.get("loadeddata")?.(new Event("loadeddata"));
        }),
      addEventListener: vi.fn((name: string, listener: EventListener) => listeners.set(name, listener)),
      removeEventListener: vi.fn((name: string) => listeners.delete(name)),
    } as unknown as HTMLVideoElement;

    const ok = await attachVideoStreamWithRetries(video, stream, {
      firstFrameTimeoutMs: 5,
      retryDelaysMs: [1],
    });
    expect(ok).toBe(true);
    // Attempt 0 preserves same srcObject; attempt 1 after stall resets null -> stream
    expect(srcAssignments).toBe(2);
    expect(assignedSrc).toBe(stream);
  });

  it("verifies a camera frame even if hidden probe play() throws NotAllowedError when dimensions arrive, while rejecting 0x0 frames", async () => {
    class TestMediaStream {
      constructor(private readonly tracks: MediaStreamTrack[] = []) {}
      getTracks() { return this.tracks; }
    }
    const listeners = new Map<string, EventListener>();
    const playNotAllowed = Object.assign(new Error("play() failed"), { name: "NotAllowedError" });
    const video = {
      srcObject: null,
      style: {} as CSSStyleDeclaration,
      autoplay: false,
      muted: false,
      playsInline: false,
      readyState: 2,
      videoWidth: 1280,
      videoHeight: 720,
      play: vi.fn().mockRejectedValue(playNotAllowed),
      pause: vi.fn(),
      remove: vi.fn(),
      requestVideoFrameCallback: undefined,
      cancelVideoFrameCallback: vi.fn(),
      addEventListener: vi.fn((name: string, listener: EventListener) => {
        listeners.set(name, listener);
        if (name === "loadedmetadata") queueMicrotask(() => listener(new Event("loadedmetadata")));
      }),
      removeEventListener: vi.fn(),
    } as unknown as HTMLVideoElement;
    vi.stubGlobal("MediaStream", TestMediaStream);
    vi.stubGlobal("document", { createElement: vi.fn(() => video), body: { appendChild: vi.fn() }, documentElement: { appendChild: vi.fn() } });
    const track = { kind: "video", readyState: "live", enabled: true, muted: false } as unknown as MediaStreamTrack;

    await expect(waitForVideoTrackFrame(track, { timeoutMs: 100 })).resolves.toBe(true);

    // 0x0 frame dimensions must still fail verification
    video.readyState = 0;
    video.videoWidth = 0;
    video.videoHeight = 0;
    await expect(waitForVideoTrackFrame(track, { timeoutMs: 0 })).resolves.toBe(false);
  });
});
