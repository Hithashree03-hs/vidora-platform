export function getSeekPreviewTime(clientX: number, left: number, width: number, duration: number): number | null {
  if (![clientX, left, width, duration].every(Number.isFinite) || width <= 0 || duration <= 0) return null;
  const progress = Math.max(0, Math.min(1, (clientX - left) / width));
  return Math.floor(progress * duration);
}

export function getPlaybackResolutionLabel(width: number, height: number): string {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return "unavailable";
  return `${Math.round(width)}×${Math.round(height)}`;
}

export const playbackSpeeds = [0.5, 1, 1.25, 1.5, 2] as const;

export function getPlaybackSpeedAfterShortcut(current: number, direction: -1 | 1): number {
  const currentIndex = playbackSpeeds.indexOf(current as (typeof playbackSpeeds)[number]);
  const startIndex = currentIndex < 0 ? playbackSpeeds.indexOf(1) : currentIndex;
  const nextIndex = Math.max(0, Math.min(playbackSpeeds.length - 1, startIndex + direction));
  return playbackSpeeds[nextIndex];
}

export function shouldSeekToSavedPosition(startAt: number, duration: number): boolean {
  return (
    Number.isFinite(startAt) &&
    Number.isFinite(duration) &&
    startAt > 0 &&
    duration > 0 &&
    startAt < duration
  );
}

