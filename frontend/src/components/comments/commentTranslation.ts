import type { CommentTranslationLanguage } from "../../services/commentLanguages";

export type CommentTranslationCandidate = {
  id: string;
  userId: string;
  language: string;
  status: "APPROVED" | "PENDING" | "REJECTED";
  deletedAt: string | null;
  content?: string;
  revisionVersion?: number;
};

export function normalizeComparableTranslationLanguage(language: string): string {
  const normalized = language.trim().replace(/_/gu, "-").toLowerCase();
  if (!normalized || normalized === "und") return "und";
  if (normalized === "zh-hans" || normalized === "zh-cn" || normalized === "zh-sg" || normalized === "zh") {
    return "zh-hans";
  }
  if (normalized === "zh-hant" || normalized === "zh-tw" || normalized === "zh-hk" || normalized === "zh-mo") {
    return "zh-hant";
  }
  return normalized.split("-")[0];
}

export function isSameTranslationLanguage(sourceLanguage: string, targetLanguage: string): boolean {
  const source = normalizeComparableTranslationLanguage(sourceLanguage);
  const target = normalizeComparableTranslationLanguage(targetLanguage);
  if (source === "und" || target === "und") return false;
  return source === target;
}

export function buildTranslationCacheKey(
  commentId: string,
  sourceLanguage: string,
  targetLanguage: string,
  revisionVersion?: number,
): string {
  return `${commentId}:${sourceLanguage.trim().toLowerCase() || "und"}:${targetLanguage.trim().toLowerCase()}:${revisionVersion ?? 0}`;
}

export function runDeduplicatedTranslationRequest<T>(
  pendingRequests: Map<string, Promise<T>>,
  key: string,
  request: () => Promise<T>,
): Promise<T> {
  const current = pendingRequests.get(key);
  if (current) return current;

  const pending = Promise.resolve().then(request).finally(() => {
    if (pendingRequests.get(key) === pending) pendingRequests.delete(key);
  });
  pendingRequests.set(key, pending);
  return pending;
}

export function hasTranslatableText(content?: string): boolean {
  if (typeof content !== "string") return true;
  const withoutMentionsAndUrls = content
    .replace(/(?:https?:\/\/|www\.)\S+/giu, " ")
    .replace(/(?<![\p{L}\p{N}_@-])@[\p{L}\p{N}_]{2,32}(?![\p{L}\p{N}_@-]|\.\p{L})/gu, " ")
    .trim();
  return /\p{L}/u.test(withoutMentionsAndUrls);
}

export function formatTranslationSourceLabel(
  sourceLanguage: string,
  detectedLanguage?: string,
  languages: CommentTranslationLanguage[] = [],
): string {
  const candidate = sourceLanguage && sourceLanguage !== "und"
    ? sourceLanguage
    : (detectedLanguage && detectedLanguage !== "und" ? detectedLanguage : "");
  if (!candidate) return "auto-detected language";

  const matched = languages.find(({ code }) => code.toLowerCase() === candidate.toLowerCase());
  if (matched) return matched.label;

  try {
    const names = new Intl.DisplayNames(["en"], { type: "language" });
    return names.of(candidate) ?? candidate;
  } catch {
    return candidate;
  }
}

export function getCommentsNeedingTranslation<T extends CommentTranslationCandidate>(
  comments: T[],
  targetLanguage: string,
  viewerUserId: string,
  translations: Record<string, unknown>,
): T[] {
  const target = normalizeComparableTranslationLanguage(targetLanguage);
  if (!target || target === "und") return [];

  return comments.filter((comment) => {
    const canViewTranslation = comment.status === "APPROVED" ||
      (comment.status === "PENDING" && comment.userId === viewerUserId);
    if (!canViewTranslation || comment.deletedAt) return false;
    if (!hasTranslatableText(comment.content)) return false;

    if (isSameTranslationLanguage(comment.language, targetLanguage)) return false;
    const legacyKey = `${comment.id}:${targetLanguage}`;
    const scopedKey = buildTranslationCacheKey(comment.id, comment.language, targetLanguage, comment.revisionVersion);
    return !translations[scopedKey] && !translations[legacyKey];
  });
}
