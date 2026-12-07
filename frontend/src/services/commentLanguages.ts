export type CommentTranslationLanguage = { code: string; label: string };

// Keep the offline fallback aligned with backend/src/services/translation.service.ts.
export const COMMENT_TRANSLATION_LANGUAGE_CODES = [
  "ar", "bn", "bg", "ca", "cs", "da", "nl", "en", "et", "fi", "fr", "de", "el", "he", "hi", "hu",
  "id", "it", "ja", "kn", "ko", "lt", "lv", "ms", "mr", "ne", "no", "pl", "pt", "ro", "ru", "sk",
  "sl", "es", "sv", "sw", "th", "tr", "uk", "ur", "vi", "zh-Hans", "zh-Hant",
] as const;

const languageNames = new Intl.DisplayNames(["en"], { type: "language" });

export const defaultCommentTranslationLanguages: CommentTranslationLanguage[] =
  COMMENT_TRANSLATION_LANGUAGE_CODES.map((code) => ({
    code,
    label: languageNames.of(code) ?? code,
  }));

export function getPreferredCommentLanguage(
  value: string,
  languages: CommentTranslationLanguage[] = defaultCommentTranslationLanguages,
): string {
  const normalized = value.trim().toLowerCase();
  const exact = languages.find(({ code }) => code.toLowerCase() === normalized);
  if (exact) return exact.code;

  const baseLanguage = normalized.split("-")[0];
  return languages.find(({ code }) => code.toLowerCase() === baseLanguage)?.code ??
    languages.find(({ code }) => code.toLowerCase() === "en")?.code ??
    languages[0]?.code ??
    "en";
}
