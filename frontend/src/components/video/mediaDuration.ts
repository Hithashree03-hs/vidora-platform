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
