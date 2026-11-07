export type LessonContentAction = "hosted-video" | "youtube-video" | "external-learning" | "unavailable";

export function findLessonById<T extends { id: string }>(lessons: readonly T[], id: string): T | null {
  return lessons.find((lesson) => lesson.id === id) ?? null;
}

export function findNextPlayableLesson<T extends {
  id: string;
  videoUrl?: string | null;
  youtubeVideoId?: string | null;
}>(lessons: readonly T[], currentLessonId: string): T | null {
  const currentIndex = lessons.findIndex((lesson) => lesson.id === currentLessonId);
  if (currentIndex < 0) return null;
  return lessons.slice(currentIndex + 1).find((lesson) => Boolean(lesson.videoUrl || lesson.youtubeVideoId)) ?? null;
}

export function getLessonContentAction(
  videoUrl: string | null | undefined,
  youtubeVideoId: string | null | undefined,
  externalLearningUrl: string | null | undefined,
): LessonContentAction {
  if (videoUrl) return "hosted-video";
  if (youtubeVideoId) return "youtube-video";
  if (externalLearningUrl) return "external-learning";
  return "unavailable";
}

export function canDownloadLesson(
  downloadAvailable: boolean | null | undefined,
): boolean {
  return downloadAvailable === true;
}

export function getDownloadUnavailableReason(
  downloadAvailable: boolean | null | undefined,
  videoUrl: string | null | undefined,
  youtubeVideoId: string | null | undefined,
  externalLearningUrl: string | null | undefined,
): string | null {
  if (downloadAvailable === true) return null;
  if (youtubeVideoId && !videoUrl) return "YouTube lessons are not downloadable through Vidora.";
  if (externalLearningUrl) return "This lesson is hosted externally and cannot be downloaded through Vidora.";
  if (!videoUrl) return "No hosted video is configured for download.";
  return "This hosted video is not configured as an authorized MP4 download. The source must use HTTPS and a host listed in DOWNLOAD_ALLOWED_HOSTS.";
}
