const VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/u;
const YOUTUBE_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtube-nocookie.com",
  "www.youtube-nocookie.com",
]);

export function isYouTubeVideoId(value: string): boolean {
  return VIDEO_ID_PATTERN.test(value);
}

export function getYouTubeVideoId(value: string | null | undefined): string | null {
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password) return null;

  const hostname = url.hostname.toLowerCase();
  let candidate: string | null = null;
  if (hostname === "youtu.be") {
    candidate = url.pathname.split("/").filter(Boolean)[0] ?? null;
  } else if (YOUTUBE_HOSTS.has(hostname)) {
    const parts = url.pathname.split("/").filter(Boolean);
    if (url.pathname === "/watch") candidate = url.searchParams.get("v");
    else if (["embed", "shorts", "live", "v"].includes(parts[0] ?? "")) candidate = parts[1] ?? null;
  }
  return candidate && isYouTubeVideoId(candidate) ? candidate : null;
}

export function createYouTubeEmbedUrl(videoId: string, origin: string): string {
  const config = createYouTubePlayerConfig(videoId, origin);
  const params = new URLSearchParams(config.playerVars);
  return `https://www.youtube.com/embed/${config.videoId}?${params.toString()}`;
}

export function createYouTubePlayerConfig(videoId: string, origin: string) {
  if (!isYouTubeVideoId(videoId)) throw new Error("Invalid YouTube video ID.");
  const safeOrigin = new URL(origin);
  if (safeOrigin.protocol !== "https:" && safeOrigin.hostname !== "localhost") {
    throw new Error("YouTube embed origin must use HTTPS.");
  }
  return {
    videoId,
    playerVars: createYouTubePlayerVars(safeOrigin.origin),
  };
}

function createYouTubePlayerVars(origin: string) {
  return {
    autoplay: "0",
    controls: "1",
    enablejsapi: "1",
    origin,
    playsinline: "1",
  };
}

export const VERIFIED_YOUTUBE_LESSON_MIRRORS: Readonly<Record<string, string>> = Object.freeze({});

export function isVerifiedMatchingYouTubeVideo(
  lessonId: string | null | undefined,
  youtubeVideoId: string | null | undefined,
  backendVerified?: boolean,
): boolean {
  if (backendVerified === true) return true;
  if (backendVerified === false) return false;
  if (!lessonId || !youtubeVideoId) return false;
  return VERIFIED_YOUTUBE_LESSON_MIRRORS[lessonId] === youtubeVideoId;
}
