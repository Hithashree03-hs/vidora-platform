import prisma from "../config/prisma.js";

/** CommentMention is the persisted source for comment notifications. */
export async function listMentionNotifications(userId: string) {
  const mentions = await prisma.commentMention.findMany({
    where: {
      userId,
      comment: {
        userId: { not: userId },
        lessonId: { not: null },
        status: "APPROVED",
        deletedAt: null,
      },
    },
    orderBy: { createdAt: "desc" },
    take: 25,
    select: {
      id: true,
      createdAt: true,
      comment: {
        select: {
          id: true,
          content: true,
          createdAt: true,
          lesson: { select: { id: true, title: true } },
          user: { select: { id: true, name: true, username: true } },
        },
      },
    },
  });

  return mentions.map((mention) => ({
    id: mention.id,
    createdAt: mention.createdAt,
    commentId: mention.comment.id,
    comment: mention.comment.content,
    commentCreatedAt: mention.comment.createdAt,
    lesson: mention.comment.lesson,
    author: mention.comment.user,
  }));
}
