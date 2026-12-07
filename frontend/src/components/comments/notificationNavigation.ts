export type CommentNotificationTarget = {
  courseId?: string | null;
  lessonId: string;
  commentId: string | null;
};

export function buildNotificationTargetHref(target: CommentNotificationTarget, currentHref: string): string {
  const url = new URL(currentHref);
  if (target.courseId) {
    url.searchParams.set("course", target.courseId);
    url.searchParams.delete("courseId");
  }
  url.searchParams.set("lesson", target.lessonId);
  url.searchParams.delete("lessonId");
  url.searchParams.delete("section");
  url.hash = target.commentId ? `comment-${encodeURIComponent(target.commentId)}` : "";
  return `${url.pathname}${url.search}${url.hash}`;
}

export function getCommentTargetId(hash: string): string | null {
  const encoded = hash.match(/^#comment-(.+)$/u)?.[1];
  if (!encoded) return null;
  try { return decodeURIComponent(encoded); } catch { return encoded; }
}
