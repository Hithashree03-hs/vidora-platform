export function getMediaAccessError(cause: unknown): string {
  const name = cause && typeof cause === "object" && "name" in cause ? String(cause.name) : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "Camera or microphone access was blocked. Allow both permissions in your browser and try again.";
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return "No camera or microphone was found. Connect a device and try again.";
  }
  if (name === "NotReadableError" || name === "TrackStartError") {
    return "The camera or microphone is busy or unavailable. Close other apps using it and try again.";
  }
  if (name === "OverconstrainedError" || name === "ConstraintNotSatisfiedError") {
    return "The selected camera does not support the requested settings.";
  }
  return cause instanceof Error ? cause.message : "Could not access the camera or microphone.";
}

export async function attachVideoStream(
  element: HTMLVideoElement | null,
  stream: MediaStream | null,
  options: { signal?: AbortSignal; firstFrameTimeoutMs?: number; requireFreshFrame?: boolean } = {},
): Promise<boolean> {
  if (!element) return false;
  const requiresFreshFrame = options.requireFreshFrame ?? (element.srcObject !== stream);
  if (element.srcObject !== stream) {
    element.srcObject = stream;
  }
  if (!stream) return true;
  if (options.signal?.aborted) return false;
  let internalController: AbortController | null = null;
  let framePromise: Promise<boolean> | null = null;
  const onParentAbort = () => internalController?.abort();
  if (typeof element.addEventListener === "function") {
    internalController = new AbortController();
    options.signal?.addEventListener("abort", onParentAbort, { once: true });
    framePromise = waitForRenderedVideoFrame(
      element,
      options.firstFrameTimeoutMs,
      internalController.signal,
      requiresFreshFrame,
    );
  }
  try {
    await element.play();
    if (options.signal?.aborted) {
      internalController?.abort();
      return false;
    }
    return framePromise
      ? await framePromise
      : await waitForRenderedVideoFrame(element, options.firstFrameTimeoutMs, options.signal, requiresFreshFrame);
  } catch {
    internalController?.abort();
    return false;
  } finally {
    options.signal?.removeEventListener("abort", onParentAbort);
  }
}

const VIDEO_STREAM_ATTACH_RETRY_DELAYS_MS = [250, 500, 1_000] as const;

/** Retry transient mobile playback/decoder stalls while keeping the same preview stream bound. */
export async function attachVideoStreamWithRetries(
  element: HTMLVideoElement | null,
  stream: MediaStream | null,
  options: {
    signal?: AbortSignal;
    firstFrameTimeoutMs?: number;
    retryDelaysMs?: readonly number[];
  } = {},
): Promise<boolean> {
  if (!element) return false;
  const retryDelays = options.retryDelaysMs ?? VIDEO_STREAM_ATTACH_RETRY_DELAYS_MS;
  for (let attempt = 0; attempt <= retryDelays.length; attempt += 1) {
    if (options.signal?.aborted) return false;
    if (attempt > 0 && stream && element.srcObject === stream && element.readyState < 2) {
      element.srcObject = null;
    }
    const attached = await attachVideoStream(element, stream, {
      signal: options.signal,
      firstFrameTimeoutMs: options.firstFrameTimeoutMs,
      requireFreshFrame: true,
    });
    if (attached || options.signal?.aborted) return attached;
    if (attempt === retryDelays.length) return false;

    const delayMs = retryDelays[attempt];
    await new Promise<void>((resolve) => {
      if (options.signal?.aborted) return resolve();
      const timeout = setTimeout(() => {
        options.signal?.removeEventListener("abort", abort);
        resolve();
      }, Math.max(0, delayMs));
      const abort = () => {
        clearTimeout(timeout);
        options.signal?.removeEventListener("abort", abort);
        resolve();
      };
      options.signal?.addEventListener("abort", abort, { once: true });
    });
  }
  return false;
}

/** Build a fresh aggregate stream when WebRTC delivers streamless track events. */
export function mergeRemoteMediaTracks(
  current: MediaStream | null,
  incomingStreams: readonly MediaStream[] = [],
  incomingTrack?: MediaStreamTrack | null,
): MediaStream | null {
  const tracksByKind = new Map<string, MediaStreamTrack>();
  const addTrack = (track: MediaStreamTrack, replaceKind: boolean) => {
    if (track.readyState === "ended") return;
    if (!replaceKind && [...tracksByKind.values()].some((existing) => existing.id === track.id)) return;
    tracksByKind.set(track.kind, track);
  };

  current?.getTracks().forEach((track) => addTrack(track, false));
  incomingStreams.forEach((stream) => stream.getTracks().forEach((track) => addTrack(track, true)));
  if (incomingTrack) addTrack(incomingTrack, true);

  const tracks = [...tracksByKind.values()];
  return tracks.length > 0 ? new MediaStream(tracks) : null;
}

export function removeRemoteMediaTrack(
  current: MediaStream | null,
  trackToRemove: MediaStreamTrack,
): MediaStream | null {
  if (!current) return null;
  const remaining = current.getTracks().filter((track) => track !== trackToRemove && track.readyState !== "ended");
  return remaining.length > 0 ? new MediaStream(remaining) : null;
}

/** Verify that an acquired camera produces a decoded frame before replacing a working camera. */
export async function waitForVideoTrackFrame(
  track: MediaStreamTrack,
  options: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<boolean> {
  if (track.kind !== "video" || track.readyState !== "live" || track.enabled !== true || track.muted === true) return false;
  if (options.signal?.aborted) return false;
  // Server-side and unit-test environments have no media element to decode with.
  if (typeof document === "undefined" || typeof MediaStream === "undefined") return track.muted === false;

  const video = document.createElement("video");
  video.autoplay = true;
  video.muted = true;
  video.playsInline = true;
  // Keep the probe unoccluded in the viewport with minimal non-zero opacity so
  // mobile Chromium does not skip frame compositing or requestVideoFrameCallback.
  video.style.position = "fixed";
  video.style.left = "0";
  video.style.top = "0";
  video.style.width = "1px";
  video.style.height = "1px";
  video.style.opacity = "0.001";
  video.style.pointerEvents = "none";
  video.style.zIndex = "0";
  const probeController = new AbortController();
  const onOuterAbort = () => probeController.abort();
  options.signal?.addEventListener("abort", onOuterAbort, { once: true });
  const stream = new MediaStream([track]);
  try {
    (document.body ?? document.documentElement).appendChild(video);
    if (video.srcObject !== stream) {
      video.srcObject = stream;
    }
    const framePromise = typeof video.addEventListener === "function"
      ? waitForRenderedVideoFrame(video, options.timeoutMs, probeController.signal, false)
      : null;
    try {
      await video.play();
    } catch (playError) {
      const errName = playError && typeof playError === "object" && "name" in playError ? String(playError.name) : "";
      if (errName !== "NotAllowedError") {
        probeController.abort();
        return false;
      }
      // On strict mobile autoplay policies after async retries, muted play() may reject
      // while metadata/frames still load on the attached stream. Wait briefly for non-zero dimensions.
      if (framePromise) {
        return await Promise.race([
          framePromise,
          new Promise<boolean>((resolve) => setTimeout(() => resolve(video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0), 300)),
        ]);
      }
      probeController.abort();
      return false;
    }
    if (options.signal?.aborted) {
      probeController.abort();
      return false;
    }
    return framePromise
      ? await framePromise
      : await waitForRenderedVideoFrame(video, options.timeoutMs, probeController.signal, false);
  } catch {
    probeController.abort();
    return false;
  } finally {
    probeController.abort();
    options.signal?.removeEventListener("abort", onOuterAbort);
    video.pause();
    video.srcObject = null;
    video.remove();
  }
}

export const VIDEO_FIRST_FRAME_TIMEOUT_MS = 5_000;

/** Wait for a decoded frame, bounded in time and cancellable when a tile unmounts. */
export function waitForRenderedVideoFrame(
  element: HTMLVideoElement,
  timeoutMs = VIDEO_FIRST_FRAME_TIMEOUT_MS,
  signal?: AbortSignal,
  requireFreshFrame = false,
): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  const hasVideoDimensions = () => element.videoWidth > 0 && element.videoHeight > 0;
  const hasCurrentFrame = () => element.readyState >= 2 && hasVideoDimensions();

  if (!requireFreshFrame && hasCurrentFrame()) {
    return Promise.resolve(true);
  }

  return new Promise((resolve) => {
    let settled = false;
    let frameCallbackId: number | null = null;
    const frameEvents = ["loadeddata", "loadedmetadata", "canplay", "playing", "resize", "timeupdate"] as const;
    const finish = (rendered: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      frameEvents.forEach((eventName) => element.removeEventListener(eventName, onFrameEvent));
      signal?.removeEventListener("abort", onAbort);
      if (frameCallbackId !== null) {
        element.cancelVideoFrameCallback?.(frameCallbackId);
      }
      resolve(rendered);
    };
    const onFrameEvent = () => {
      if (hasCurrentFrame()) finish(true);
    };
    const onAbort = () => finish(false);
    const timeout = setTimeout(() => finish(false), Math.max(0, timeoutMs));

    frameEvents.forEach((eventName) => element.addEventListener(eventName, onFrameEvent));
    signal?.addEventListener("abort", onAbort, { once: true });

    if (typeof element.requestVideoFrameCallback === "function") {
      const requestFrame = () => {
        frameCallbackId = element.requestVideoFrameCallback!((_now, metadata) => {
          if (metadata.width > 0 && metadata.height > 0 || hasVideoDimensions()) finish(true);
          else if (!settled) requestFrame();
        });
      };
      requestFrame();
    }
    if (!requireFreshFrame) {
      onFrameEvent();
    }
  });
}

export function stopMediaStream(stream: MediaStream | null): void {
  stream?.getTracks().forEach((track) => track.stop());
}

export function getLocalTrackEnabled(
  stream: MediaStream | null,
  kind: "audio" | "video",
): boolean | null {
  const track = stream?.getTracks().find((candidate) => candidate.kind === kind && candidate.readyState === "live");
  return track ? track.enabled : null;
}

export function setLocalTrackEnabled(
  stream: MediaStream | null,
  kind: "audio" | "video",
  enabled: boolean,
): boolean {
  const track = stream?.getTracks().find((candidate) => candidate.kind === kind && candidate.readyState === "live");
  if (!track) return false;
  track.enabled = enabled;
  return true;
}
