export function getSeekPreviewTime(clientX: number, left: number, width: number, duration: number): number | null {
  if (![clientX, left, width, duration].every(Number.isFinite) || width <= 0 || duration <= 0) return null;
  const progress = Math.max(0, Math.min(1, (clientX - left) / width));
  return Math.floor(progress * duration);
}

export const SEEK_BACKWARD_SECONDS = 10;
export const SEEK_FORWARD_SECONDS = 30;
export const SEEK_BACKWARD_LARGE_SECONDS = 30;
export const SEEK_FORWARD_LARGE_SECONDS = 60;

export type SeekDirection = "backward" | "forward";

export function getSeekOffset(direction: SeekDirection, large = false): number {
  if (large) {
    return direction === "backward" ? -SEEK_BACKWARD_LARGE_SECONDS : SEEK_FORWARD_LARGE_SECONDS;
  }
  return direction === "backward" ? -SEEK_BACKWARD_SECONDS : SEEK_FORWARD_SECONDS;
}

export function getKeyboardSeekOffset(key: string, shiftKey = false): number | null {
  if (key === "ArrowLeft") return getSeekOffset("backward", shiftKey);
  if (key === "ArrowRight") return getSeekOffset("forward", shiftKey);
  return null;
}

export function isCtrlSeekShortcut(
  key: string,
  ctrlKey: boolean,
  metaKey = false,
  altKey = false,
): boolean {
  return ctrlKey && !metaKey && !altKey && getKeyboardSeekOffset(key) !== null;
}

export function getClampedSeekTarget(
  currentTime: number,
  offset: number,
  duration: number,
  seekableRange?: { start: number; end: number } | null,
): number | null {
  if (!Number.isFinite(currentTime) || !Number.isFinite(offset)) return null;

  if (Number.isFinite(duration) && duration > 0) {
    return Math.max(0, Math.min(duration, currentTime + offset));
  }

  if (
    seekableRange &&
    Number.isFinite(seekableRange.start) &&
    Number.isFinite(seekableRange.end) &&
    seekableRange.end >= seekableRange.start
  ) {
    const start = Math.max(0, seekableRange.start);
    const end = Math.max(start, seekableRange.end);
    return Math.max(start, Math.min(end, currentTime + offset));
  }

  return null;
}

export function seekVideoElement(
  element: Pick<HTMLMediaElement, "currentTime" | "duration" | "seekable">,
  offset: number,
  fallbackDuration = 0,
): boolean {
  const seekable = element.seekable;
  const seekableRange = seekable.length
    ? { start: seekable.start(0), end: seekable.end(seekable.length - 1) }
    : null;
  const duration = Number.isFinite(element.duration) && element.duration > 0
    ? element.duration
    : fallbackDuration;
  const target = getClampedSeekTarget(element.currentTime, offset, duration, seekableRange);
  if (target === null) return false;
  element.currentTime = target;
  return true;
}

export function getPlaybackResolutionLabel(width: number, height: number): string {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return "unavailable";
  return `${Math.round(width)}×${Math.round(height)}`;
}

export const playbackSpeeds = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2] as const;
export type PlaybackSpeed = (typeof playbackSpeeds)[number];

export function getPlaybackSpeedAfterShortcut(current: number, direction: -1 | 1): number {
  const currentIndex = playbackSpeeds.indexOf(current as (typeof playbackSpeeds)[number]);
  const startIndex = currentIndex < 0 ? playbackSpeeds.indexOf(1) : currentIndex;
  const nextIndex = Math.max(0, Math.min(playbackSpeeds.length - 1, startIndex + direction));
  return playbackSpeeds[nextIndex];
}

export function shouldSeekToSavedPosition(
  startAt: number,
  duration: number,
  completed = false
): boolean {
  if (completed) return false;
  return (
    Number.isFinite(startAt) &&
    Number.isFinite(duration) &&
    startAt > 0 &&
    duration > 0 &&
    startAt < duration
  );
}

export function getResumePlaybackPosition(
  watchedSeconds?: number | null,
  completed = false
): number {
  if (completed) return 0;
  if (typeof watchedSeconds !== "number" || !Number.isFinite(watchedSeconds) || watchedSeconds <= 0) {
    return 0;
  }
  return watchedSeconds;
}

export type NetworkPlaybackStatus =
  | "connecting"
  | "buffering"
  | "playing"
  | "paused"
  | "connection-lost"
  | "playback-interrupted"
  | "retrying"
  | "playback-failed";

export const RETRY_DELAYS = [1000, 2000, 4000] as const;
export const MAX_RETRY_ATTEMPTS = 3;

export function getRetryDelayMs(attempt: number): number | null {
  if (!Number.isFinite(attempt) || attempt < 1 || attempt > MAX_RETRY_ATTEMPTS) {
    return null;
  }
  return RETRY_DELAYS[attempt - 1];
}

export function isRecoverablePlaybackError(
  error: unknown,
  isOnline = true
): boolean {
  if (!isOnline) return true;
  if (!error) return true;

  let message = "";
  let code: number | undefined;

  if (typeof error === "string") {
    message = error.toLowerCase();
  } else if (typeof error === "object" && error !== null) {
    if ("message" in error && typeof error.message === "string") {
      message = error.message.toLowerCase();
    }
    if ("code" in error && typeof error.code === "number") {
      code = error.code;
    }
  }

  // Permanent failure indicators (unauthorized, missing resources, subscription required)
  if (
    message.includes("401") ||
    message.includes("403") ||
    message.includes("unauthorized") ||
    message.includes("forbidden") ||
    message.includes("access denied") ||
    message.includes("subscription required") ||
    message.includes("not found") ||
    message.includes("404") ||
    message.includes("invalid lesson")
  ) {
    return false;
  }

  // HTML5 MediaError:
  // code 4 (MEDIA_ERR_SRC_NOT_SUPPORTED) without network/transient indicators is a permanent format/codec error
  if (
    code === 4 &&
    (message.includes("format") ||
      message.includes("not supported") ||
      message.includes("unsupported"))
  ) {
    return false;
  }

  return true;
}

export function getRecoveryStreamUrl(src: string, retryAttempt: number): string {
  if (!src || retryAttempt <= 0) return src;
  const separator = src.includes("?") ? "&" : "?";
  return `${src}${separator}_vidora_retry=${retryAttempt}_${Date.now()}`;
}

export function getPlaybackStatusDisplay(status: NetworkPlaybackStatus): string {
  switch (status) {
    case "connecting":
      return "Connecting.";
    case "buffering":
      return "Buffering.";
    case "connection-lost":
      return "Connection lost.";
    case "playback-interrupted":
      return "Playback interrupted.";
    case "retrying":
      return "Retrying.";
    case "playback-failed":
      return "Playback failed.";
    case "playing":
      return "Playing.";
    case "paused":
      return "Paused.";
  }
}

export function getPlaybackStateLabel(options: {
  playbackError: boolean | string;
  isBuffering: boolean;
  resolution: string;
  duration: number;
  playing: boolean;
  isOnline?: boolean;
  networkStatus?: NetworkPlaybackStatus;
  retryAttempt?: number;
}): string {
  if (options.isOnline === false || options.networkStatus === "connection-lost") {
    return "· Connection lost";
  }
  if (options.networkStatus === "retrying" || (typeof options.retryAttempt === "number" && options.retryAttempt > 0)) {
    return "· Retrying";
  }
  if (options.networkStatus === "playback-interrupted") {
    return "· Playback interrupted";
  }
  if (options.networkStatus === "playback-failed") {
    return "· Playback failed";
  }
  if (options.playbackError) {
    return "· Error";
  }
  if (
    options.playing &&
    !options.isBuffering &&
    options.resolution !== "unavailable" &&
    options.duration > 0
  ) {
    return "· Playing";
  }
  if (options.networkStatus === "connecting") {
    if (options.isBuffering || options.resolution === "unavailable" || options.duration <= 0) {
      return "· Connecting";
    }
    return options.playing ? "· Playing" : "· Paused";
  }
  if (options.isBuffering) {
    if (options.networkStatus === "buffering" || options.playing) {
      return "· Buffering";
    }
    return "· Loading…";
  }
  if (options.resolution === "unavailable" || options.duration <= 0) {
    return "· Loading…";
  }
  return options.playing ? "· Playing" : "· Paused";
}

export const AUDIO_PREFERENCES_KEY = "vidora_player_audio_prefs";

export interface AudioPreferences {
  volume: number;
  muted: boolean;
}

export const DEFAULT_AUDIO_PREFERENCES: AudioPreferences = {
  volume: 1,
  muted: false,
};

export type StorageLike = {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
};

export function parseAudioPreferences(raw: string | null): AudioPreferences {
  if (!raw || typeof raw !== "string") {
    return { ...DEFAULT_AUDIO_PREFERENCES };
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ...DEFAULT_AUDIO_PREFERENCES };
    }

    const rawVolume = (parsed as { volume?: unknown }).volume;
    const rawMuted = (parsed as { muted?: unknown }).muted;

    const volume =
      typeof rawVolume === "number" &&
      Number.isFinite(rawVolume) &&
      rawVolume >= 0 &&
      rawVolume <= 1
        ? rawVolume
        : DEFAULT_AUDIO_PREFERENCES.volume;

    const muted =
      typeof rawMuted === "boolean"
        ? rawMuted
        : DEFAULT_AUDIO_PREFERENCES.muted;

    return { volume, muted };
  } catch {
    return { ...DEFAULT_AUDIO_PREFERENCES };
  }
}

export function getStoredAudioPreferences(
  storage?: Pick<StorageLike, "getItem"> | null
): AudioPreferences {
  try {
    const target = storage ?? (typeof window !== "undefined" ? window.localStorage : null);
    if (!target) {
      return { ...DEFAULT_AUDIO_PREFERENCES };
    }
    const raw = target.getItem(AUDIO_PREFERENCES_KEY);
    return parseAudioPreferences(raw);
  } catch {
    return { ...DEFAULT_AUDIO_PREFERENCES };
  }
}

export function storeAudioPreferences(
  prefs: Partial<AudioPreferences>,
  storage?: StorageLike | null
): void {
  try {
    const target = storage ?? (typeof window !== "undefined" ? window.localStorage : null);
    if (!target) return;
    const current = getStoredAudioPreferences(target);
    const volume =
      typeof prefs.volume === "number" && Number.isFinite(prefs.volume)
        ? Math.max(0, Math.min(1, prefs.volume))
        : current.volume;
    const muted =
      typeof prefs.muted === "boolean" ? prefs.muted : current.muted;

    target.setItem(
      AUDIO_PREFERENCES_KEY,
      JSON.stringify({ volume, muted })
    );
  } catch {
    // Ignore storage quota or access errors safely
  }
}

export interface VideoQualityOption {
  id: string; // "auto" | "1080p" | "720p" | "480p" | "360p"
  label: string; // "Auto", "1080p", "720p", "480p", "360p"
  resolution?: string; // "1920x1080", "1280x720", etc.
  src: string;
}

export function filterAvailableQualities(qualities?: VideoQualityOption[]): VideoQualityOption[] {
  if (!Array.isArray(qualities) || qualities.length === 0) return [];
  return qualities.filter(
    (q) => q && typeof q.id === "string" && typeof q.src === "string" && q.src.trim().length > 0
  );
}

export function resolveEffectiveQuality(
  selectedQuality: string,
  availableQualities: VideoQualityOption[],
  isLowBandwidth = false
): VideoQualityOption | null {
  if (!availableQualities || availableQualities.length === 0) return null;

  if (selectedQuality === "auto") {
    const nonAuto = availableQualities.filter((q) => q.id !== "auto");
    if (nonAuto.length === 0) return availableQualities[0];
    if (isLowBandwidth) {
      const lowOption = nonAuto.find((q) => q.id === "720p" || q.id === "480p" || q.id === "360p");
      if (lowOption) return lowOption;
    }
    return nonAuto[0];
  }

  return availableQualities.find((q) => q.id === selectedQuality) ?? availableQualities[0];
}

export function getDisplayQualityLabel(selectedQuality: string, effectiveOption?: VideoQualityOption | null): string {
  if (selectedQuality === "auto") {
    return effectiveOption ? `Auto (${effectiveOption.label})` : "Auto";
  }
  return effectiveOption?.label ?? selectedQuality;
}

export function shouldDowngradeQualityOnStall(
  stallCount: number,
  currentQualityId: string,
  availableQualities: VideoQualityOption[]
): string | null {
  if (stallCount < 2) return null;
  const nonAuto = availableQualities.filter((q) => q.id !== "auto");
  if (nonAuto.length <= 1) return null;

  const order = ["1080p", "720p", "480p", "360p"];
  const currentIdx = order.indexOf(currentQualityId);
  if (currentIdx < 0 || currentIdx >= order.length - 1) return null;

  for (let i = currentIdx + 1; i < order.length; i++) {
    const candidate = nonAuto.find((q) => q.id === order[i]);
    if (candidate) return candidate.id;
  }
  return null;
}

export function isAutoQuality(qualityId: string): boolean {
  return qualityId.toLowerCase() === "auto";
}

export function quantizePreviewTime(timeSeconds: number, step = 2): number {
  if (!Number.isFinite(timeSeconds) || timeSeconds < 0) return 0;
  return Math.floor(timeSeconds / step) * step;
}
