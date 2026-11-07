export type LessonMediaInput = {
  videoUrl: string;
  durationSec: number;
};

export function getAllowedVideoHosts(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean);
}

export type DownloadableLessonUrlResult =
  | { valid: true; url: URL }
  | { valid: false; reason: "invalid-url" | "unsupported-media" | "host-not-allowed" };

export function inspectDownloadableLessonUrl(
  value: string | null | undefined,
  allowedHosts: string[],
): DownloadableLessonUrlResult {
  if (typeof value !== "string" || !value) {
    return { valid: false, reason: "invalid-url" };
  }

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { valid: false, reason: "invalid-url" };
  }

  if (url.protocol !== "https:" || url.port || url.username || url.password || url.hash ||
    !url.pathname.toLowerCase().endsWith(".mp4")) {
    return { valid: false, reason: "unsupported-media" };
  }

  const hosts = allowedHosts.map((host) => host.trim().toLowerCase()).filter(Boolean);
  if (!hosts.includes(url.hostname.toLowerCase())) {
    return { valid: false, reason: "host-not-allowed" };
  }

  return { valid: true, url };
}

export function isDownloadableLessonUrl(
  value: string | null | undefined,
  allowedHosts: string[] = getAllowedVideoHosts(process.env.DOWNLOAD_ALLOWED_HOSTS),
): boolean {
  return inspectDownloadableLessonUrl(value, allowedHosts).valid;
}

export function validateLessonMediaInput(
  urlValue: string,
  durationValue: string | undefined,
  allowedHosts: string[],
): LessonMediaInput {
  const urlText = urlValue.trim();
  let url: URL;
  try {
    url = new URL(urlText);
  } catch {
    throw new Error("Provide a valid absolute video URL.");
  }

  if (url.protocol !== "https:" || url.port || url.username || url.password || url.hash) {
    throw new Error("Video URLs must use HTTPS and cannot contain credentials or fragments.");
  }
  if (!url.pathname.toLowerCase().endsWith(".mp4")) {
    throw new Error("Provide a direct MP4 video URL.");
  }

  const hosts = allowedHosts.map((host) => host.trim().toLowerCase()).filter(Boolean);
  if (!hosts.includes(url.hostname.toLowerCase())) {
    throw new Error("The video host must be listed in DOWNLOAD_ALLOWED_HOSTS.");
  }

  let durationSec = 0;
  if (durationValue !== undefined) {
    if (!/^\d+$/u.test(durationValue)) {
      throw new Error("Duration must be a whole number of seconds.");
    }
    durationSec = Number(durationValue);
    if (!Number.isSafeInteger(durationSec) || durationSec < 1 || durationSec > 86_400) {
      throw new Error("Duration must be between 1 and 86400 seconds.");
    }
  }

  return { videoUrl: url.toString(), durationSec };
}
