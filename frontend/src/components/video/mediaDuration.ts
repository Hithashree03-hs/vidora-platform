export type MediaDurationSnapshot = { durationSeconds: number; isLive: boolean };

export function readMediaDuration(durationSeconds: number): MediaDurationSnapshot {
  if (durationSeconds === Number.POSITIVE_INFINITY) return { durationSeconds: 0, isLive: true };
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return { durationSeconds: 0, isLive: false };
  return { durationSeconds, isLive: false };
}

/**
 * Resolve the duration used by a lesson timeline. Some browser/CDN combinations
 * briefly expose a truncated MP4 duration even though the lesson media is
 * complete. The API duration is the course's trusted fallback in that case.
 */
export function resolveLessonMediaDuration(
  mediaDurationSeconds: number,
  expectedDurationSeconds: number | null | undefined,
  metadataLoaded: boolean,
): MediaDurationSnapshot {
  const mediaDuration = readMediaDuration(mediaDurationSeconds);
  if (mediaDuration.isLive) return mediaDuration;

  const hasExpectedDuration = Number.isFinite(expectedDurationSeconds) && (expectedDurationSeconds ?? 0) > 0;
  if (!metadataLoaded) return { durationSeconds: 0, isLive: false };
  if (!hasExpectedDuration) return mediaDuration;

  const expectedDuration = expectedDurationSeconds!;
  if (mediaDuration.durationSeconds === 0) {
    return { durationSeconds: expectedDuration, isLive: false };
  }

  // Preserve the precise media duration when it agrees with lesson metadata.
  // Switch to the known lesson duration only for a clear metadata mismatch.
  const toleranceSeconds = Math.max(2, expectedDuration * 0.02);
  if (Math.abs(mediaDuration.durationSeconds - expectedDuration) > toleranceSeconds) {
    return { durationSeconds: expectedDuration, isLive: false };
  }

  return mediaDuration;
}

export function watchMediaDurationChanges(
  media: Pick<HTMLMediaElement, "duration" | "addEventListener" | "removeEventListener">,
  onChange: (snapshot: MediaDurationSnapshot) => void,
): () => void {
  const handleDurationChange = () => onChange(readMediaDuration(media.duration));
  media.addEventListener("durationchange", handleDurationChange);
  return () => media.removeEventListener("durationchange", handleDurationChange);
}

export function getMediaProgressPercent(positionSeconds: number, durationSeconds: number): number {
  if (!Number.isFinite(positionSeconds) || !Number.isFinite(durationSeconds) || durationSeconds <= 0) return 0;
  return Math.max(0, Math.min(100, (positionSeconds / durationSeconds) * 100));
}

export function formatMediaDuration(durationSeconds: number | null | undefined): string | null {
  if (durationSeconds === null || durationSeconds === undefined || !Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    return null;
  }

  const roundedSeconds = Math.round(durationSeconds);
  return `${Math.floor(roundedSeconds / 60)}:${String(roundedSeconds % 60).padStart(2, "0")}`;
}

export function getLessonDurationLabel(
  videoUrl: string | null | undefined,
  mediaDurationSeconds: number | null | undefined,
  youtubeVideoId?: string | null,
  externalLearningUrl?: string | null,
): string {
  if (!videoUrl && !youtubeVideoId) return externalLearningUrl ? "External learning page" : "Video unavailable";
  return formatMediaDuration(mediaDurationSeconds) ?? "Duration loads when played";
}
