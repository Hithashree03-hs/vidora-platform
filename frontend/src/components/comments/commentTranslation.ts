export type CommentTranslationCandidate = {
  id: string;
  userId: string;
  language: string;
  status: "APPROVED" | "PENDING" | "REJECTED";
  deletedAt: string | null;
};

export function getCommentsNeedingTranslation<T extends CommentTranslationCandidate>(
  comments: T[],
  targetLanguage: string,
  viewerUserId: string,
  translations: Record<string, string>,
): T[] {
  const target = targetLanguage.trim().toLowerCase().split("-")[0];
  if (!target) return [];

  return comments.filter((comment) => {
    const canViewTranslation = comment.status === "APPROVED" ||
      (comment.status === "PENDING" && comment.userId === viewerUserId);
    if (!canViewTranslation || comment.deletedAt) return false;

    const source = comment.language.trim().toLowerCase().split("-")[0];
    if (source !== "und" && source === target) return false;
    return !translations[`${comment.id}:${targetLanguage}`];
  });
}
