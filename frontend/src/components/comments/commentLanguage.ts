const LANGUAGE_TAG = /^(?:[A-Za-z]{2,8})(?:-[A-Za-z0-9]{1,8})*$/u;

export function normalizeCommentLanguage(value: string): string {
  const language = value.trim();
  return language && language !== "und" && LANGUAGE_TAG.test(language) ? language : "en";
}
