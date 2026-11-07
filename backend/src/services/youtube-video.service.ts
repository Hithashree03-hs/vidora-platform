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
