const YOUTUBE_VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/u;

export function validateYouTubeVideoId(value: string): string {
  const videoId = value.trim();
  if (!YOUTUBE_VIDEO_ID_PATTERN.test(videoId)) {
    throw new Error("Provide a valid 11-character YouTube video ID.");
  }
  return videoId;
}

export function getSafeYouTubeVideoId(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    return validateYouTubeVideoId(value);
  } catch {
    return null;
  }
}

/**
 * Registry of explicitly verified matching YouTube mirror videos.
 * A video ID is ONLY verified if it has been inspected and confirmed
 * to be an authentic mirror of the Vidora lesson, rather than a broad
 * course, unrelated tutorial, or third-party lecture.
 */
export const VERIFIED_YOUTUBE_LESSON_MIRRORS: Readonly<Record<string, string>> = Object.freeze({});

export function isVerifiedMatchingYouTubeVideo(
  lessonId: string | null | undefined,
  youtubeVideoId: string | null | undefined,
): boolean {
  if (!lessonId || !youtubeVideoId) return false;
  return VERIFIED_YOUTUBE_LESSON_MIRRORS[lessonId] === youtubeVideoId;
}
