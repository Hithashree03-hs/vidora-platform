export type SubtitleTrackOption = {
  id: string;
  language: string;
  label: string;
  url: string;
};

const PYTHON_BASICS_VTT_PATH = "/subtitles/01-python-basics.vtt";
const PYTHON_BASICS_VTT_VERSION = "audio-aligned-20261121";

type SubtitleTrackInput = {
  id?: string | null;
  language?: string | null;
  label?: string | null;
  url?: string | null;
  src?: string | null;
};

function canonicalLanguage(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    return Intl.getCanonicalLocales(value.trim())[0] ?? null;
  } catch {
    return null;
  }
}

function isWebVttUrl(value: unknown, allowDevelopmentLoopback: boolean): value is string {
  if (typeof value !== "string" || !value.trim()) return false;
  const urlText = value.trim();
  const isSameOriginPath = urlText.startsWith("/") && !urlText.startsWith("//");
  try {
    const url = new URL(urlText, "https://vidora.invalid");
    const isDevelopmentLoopback = allowDevelopmentLoopback && url.protocol === "http:" &&
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname.toLowerCase());
    const secureScheme = url.protocol === "https:" || isDevelopmentLoopback;
    return secureScheme && !url.username && !url.password && !url.hash &&
      url.pathname.toLowerCase().endsWith(".vtt") &&
      (isSameOriginPath || /^https:\/\//iu.test(urlText) || isDevelopmentLoopback);
  } catch {
    return false;
  }
}

function versionKnownCorrectedSubtitle(url: string): string {
  if (!url.startsWith("/") || url.startsWith("//")) return url;
  try {
    const parsed = new URL(url, "https://vidora.invalid");
    if (parsed.pathname.toLowerCase() !== PYTHON_BASICS_VTT_PATH) return url;
    parsed.searchParams.set("v", PYTHON_BASICS_VTT_VERSION);
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return url;
  }
}

export function normalizeSubtitleTracks(
  subtitles?: SubtitleTrackInput[] | null,
  legacyCaption?: { url?: string | null; language?: string | null } | null,
  allowDevelopmentLoopback = import.meta.env.DEV,
): SubtitleTrackOption[] {
  const result: SubtitleTrackOption[] = [];
  const seenLanguages = new Set<string>();

  const addTrack = (track: SubtitleTrackInput, fallbackId?: string) => {
    const language = canonicalLanguage(track.language);
    const url = typeof track.url === "string" ? track.url.trim() : typeof track.src === "string" ? track.src.trim() : "";
    const label = typeof track.label === "string" ? track.label.trim() : "";
    if (!language || !label || !isWebVttUrl(url, allowDevelopmentLoopback)) return;
    const key = language.toLowerCase();
    if (seenLanguages.has(key)) return;
    seenLanguages.add(key);
    result.push({
      id: typeof track.id === "string" && track.id.trim() ? track.id.trim() : fallbackId || `subtitle-${key}`,
      language,
      label,
      url: versionKnownCorrectedSubtitle(url),
    });
  };

  (Array.isArray(subtitles) ? subtitles : []).forEach((track, index) => {
    addTrack(track, `subtitle-${index}`);
  });

  if (legacyCaption?.url) {
    const language = canonicalLanguage(legacyCaption.language) ?? "und";
    addTrack({
      id: `legacy-${language.toLowerCase()}`,
      language,
      label: legacyCaption.language?.trim() || "Captions",
      url: legacyCaption.url,
    });
  }

  return result;
}

export function syncSubtitleTextTrackModes(
  textTracks: ArrayLike<Pick<TextTrack, "language" | "mode">>,
  subtitleTracks: SubtitleTrackOption[],
  selectedLanguage: string | null,
): void {
  const language = canonicalLanguage(selectedLanguage)?.toLowerCase();
  const configuredLanguages = new Set(subtitleTracks.map((track) => track.language.toLowerCase()));
  const selected = language && configuredLanguages.has(language) ? language : null;

  for (let index = 0; index < textTracks.length; index += 1) {
    const track = textTracks[index];
    if (!track) continue;
    track.mode = selected && canonicalLanguage(track.language)?.toLowerCase() === selected
      ? "showing"
      : "disabled";
  }
}
