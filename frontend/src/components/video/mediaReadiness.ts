export type MediaReadinessEvent =
  | "waiting"
  | "stalled"
  | "suspend"
  | "seeking"
  | "seeked"
  | "loadeddata"
  | "canplay"
  | "playing";

const HAVE_FUTURE_DATA = 3;

export function hasMediaSourceChanged(previousSource: string, nextSource: string): boolean {
  return previousSource !== nextSource;
}

export function getRecoveryPosition(currentTime: number, fallbackPosition: number): number {
  if (Number.isFinite(currentTime) && currentTime >= 0) return currentTime;
  return Number.isFinite(fallbackPosition) && fallbackPosition >= 0 ? fallbackPosition : 0;
}

export function isPlaybackWaitingForData(paused: boolean, readyState: number): boolean {
  return !paused && Number.isFinite(readyState) && readyState < HAVE_FUTURE_DATA;
}

export function shouldTreatMediaEventAsBuffering(
  event: MediaReadinessEvent,
  paused: boolean,
  readyState: number,
): boolean {
  return (event === "waiting" || event === "stalled") &&
    isPlaybackWaitingForData(paused, readyState);
}

export function getNextRecoveryAttempt(retryCount: number, isManual = false): number {
  if (isManual) return 1;
  return Math.max(0, Math.floor(Number.isFinite(retryCount) ? retryCount : 0)) + 1;
}
