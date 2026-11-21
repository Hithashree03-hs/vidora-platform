export type MediaDurationSnapshot = { durationSeconds: number; isLive: boolean };

export function readMediaDuration(durationSeconds: number): MediaDurationSnapshot {
  if (durationSeconds === Number.POSITIVE_INFINITY) return { durationSeconds: 0, isLive: true };
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return { durationSeconds: 0, isLive: false };
  return { durationSeconds, isLive: false };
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
