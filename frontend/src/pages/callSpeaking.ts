type AudioTrackLike = Pick<MediaStreamTrack, "enabled" | "muted" | "readyState" | "addEventListener" | "removeEventListener">;
type AudioStreamLike = Pick<MediaStream, "getAudioTracks">;
type AudioAnalyserLike = Pick<AnalyserNode, "fftSize" | "getFloatTimeDomainData"> & { disconnect?: () => void };
type AudioSourceLike = { connect: (destination: AudioAnalyserLike) => unknown; disconnect?: () => void };
type AudioContextLike = {
  createMediaStreamSource: (stream: MediaStream) => AudioSourceLike;
  createAnalyser: () => AudioAnalyserLike;
  resume?: () => Promise<void>;
  close: () => Promise<void>;
};

export type AudioActivityDependencies = {
  createAudioContext?: () => AudioContextLike | null;
  requestFrame?: (callback: FrameRequestCallback) => number;
  cancelFrame?: (frameId: number) => void;
  threshold?: number;
};

export function hasAudioActivity(samples: ArrayLike<number>, threshold = 0.025): boolean {
  if (samples.length === 0) return false;
  let squaredTotal = 0;
  for (let index = 0; index < samples.length; index += 1) squaredTotal += samples[index] * samples[index];
  return Math.sqrt(squaredTotal / samples.length) >= threshold;
}

/** Monitors real audio energy without playing or forwarding audio to speakers. */
export function createAudioActivityMonitor(
  stream: AudioStreamLike,
  onSpeakingChange: (speaking: boolean) => void,
  dependencies: AudioActivityDependencies = {},
): (() => void) | null {
  const tracks = stream.getAudioTracks() as AudioTrackLike[];
  if (!tracks.length) {
    onSpeakingChange(false);
    return () => undefined;
  }

  const createContext = dependencies.createAudioContext ?? (() => {
    if (typeof globalThis.AudioContext === "undefined") return null;
    return new globalThis.AudioContext() as unknown as AudioContextLike;
  });
  let context: AudioContextLike | null;
  try { context = createContext(); }
  catch { return null; }
  if (!context) return null;

  let analyser: AudioAnalyserLike;
  let source: AudioSourceLike;
  try {
    analyser = context.createAnalyser();
    analyser.fftSize = 512;
    source = context.createMediaStreamSource(stream as MediaStream);
    source.connect(analyser);
    void context.resume?.().catch(() => undefined);
  } catch {
    void context.close().catch(() => undefined);
    return null;
  }

  const samples = new Float32Array(analyser.fftSize);
  const threshold = dependencies.threshold ?? 0.025;
  const requestFrame = dependencies.requestFrame ?? (typeof window !== "undefined" ? window.requestAnimationFrame.bind(window) : undefined);
  const cancelFrame = dependencies.cancelFrame ?? (typeof window !== "undefined" ? window.cancelAnimationFrame.bind(window) : undefined);
  if (!requestFrame || !cancelFrame) {
    source.disconnect?.();
    analyser.disconnect?.();
    void context.close().catch(() => undefined);
    return null;
  }

  let stopped = false;
  let currentSpeaking: boolean | null = null;
  let frameId = 0;
  let onTrackStateChange: () => void;
  const publish = (speaking: boolean) => {
    if (speaking === currentSpeaking) return;
    currentSpeaking = speaking;
    onSpeakingChange(speaking);
  };
  const sample = () => {
    if (stopped) return;
    const hasLiveMic = tracks.some((track) => track.readyState === "live" && track.enabled && !track.muted);
    if (!hasLiveMic) publish(false);
    else {
      try {
        analyser.getFloatTimeDomainData(samples);
        publish(hasAudioActivity(samples, threshold));
      } catch { publish(false); }
    }
    frameId = requestFrame(sample);
  };
  const cleanup = () => {
    if (stopped) return;
    stopped = true;
    cancelFrame(frameId);
    for (const track of tracks) {
      track.removeEventListener("mute", onTrackStateChange);
      track.removeEventListener("ended", onTrackStateChange);
      track.removeEventListener("unmute", onTrackStateChange);
    }
    source.disconnect?.();
    analyser.disconnect?.();
    void context.close().catch(() => undefined);
  };
  onTrackStateChange = () => {
    if (tracks.every((track) => track.readyState !== "live")) {
      publish(false);
      cleanup();
    } else if (tracks.every((track) => track.readyState !== "live" || !track.enabled || track.muted)) publish(false);
  };
  for (const track of tracks) {
    track.addEventListener("mute", onTrackStateChange);
    track.addEventListener("ended", onTrackStateChange);
    track.addEventListener("unmute", onTrackStateChange);
  }
  frameId = requestFrame(sample);

  return cleanup;
}
