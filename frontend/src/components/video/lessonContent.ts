export type LessonContentAction = "hosted-video" | "youtube-video" | "external-learning" | "unavailable";

export function findLessonById<T extends { id: string }>(lessons: readonly T[], id: string): T | null {
  return lessons.find((lesson) => lesson.id === id) ?? null;
}

export function findNextPlayableLesson<T extends {
  id: string;
  videoUrl?: string | null;
  youtubeVideoId?: string | null;
  youtubeVerified?: boolean;
}>(lessons: readonly T[], currentLessonId: string): T | null {
  const currentIndex = lessons.findIndex((lesson) => lesson.id === currentLessonId);
  if (currentIndex < 0) return null;
  return lessons.slice(currentIndex + 1).find((lesson) => Boolean(lesson.videoUrl || (lesson.youtubeVideoId && lesson.youtubeVerified !== false))) ?? null;
}

export function findPreviousPlayableLesson<T extends {
  id: string;
  videoUrl?: string | null;
  youtubeVideoId?: string | null;
  youtubeVerified?: boolean;
}>(lessons: readonly T[], currentLessonId: string): T | null {
  const currentIndex = lessons.findIndex((lesson) => lesson.id === currentLessonId);
  if (currentIndex <= 0) return null;
  const previous = lessons.slice(0, currentIndex);
  for (let i = previous.length - 1; i >= 0; i--) {
    if (previous[i].videoUrl || (previous[i].youtubeVideoId && previous[i].youtubeVerified !== false)) {
      return previous[i];
    }
  }
  return null;
}

export function getLessonContentAction(
  videoUrl: string | null | undefined,
  youtubeVideoId: string | null | undefined,
  externalLearningUrl: string | null | undefined,
  isYouTubeVerified: boolean = true,
): LessonContentAction {
  if (videoUrl) return "hosted-video";
  if (youtubeVideoId && isYouTubeVerified) return "youtube-video";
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
  isYouTubeVerified: boolean = true,
): string | null {
  if (downloadAvailable === true) return null;
  if (youtubeVideoId && !videoUrl) return "YouTube lessons require an authorized MP4 upload before offline download is available.";
  if (externalLearningUrl) return "This lesson is hosted externally and cannot be downloaded through Vidora.";
  if (!videoUrl) return "No hosted video is configured for download.";
  return "This hosted video is not configured as an authorized MP4 download. The source must use HTTPS and a host listed in DOWNLOAD_ALLOWED_HOSTS.";
}
