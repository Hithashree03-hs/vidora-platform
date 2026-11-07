import { CommentReportReason, CommentStatus } from "@prisma/client";
import prisma from "../config/prisma.js";

export class CommentAccessError extends Error {
  constructor(message: string, public readonly statusCode: number) {
    super(message);
    this.name = "CommentAccessError";
  }
}

export async function isCommentModerator(userId: string): Promise<boolean> {
  const configured = (process.env.COMMENT_MODERATOR_EMAILS ?? "")
    .split(",")
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean);
  if (!configured.length) return false;

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { email: true },
  });
  return Boolean(user && configured.includes(user.email.toLowerCase()));
}

async function assertLessonAccess(userId: string, lessonId: string) {
  const lesson = await prisma.lesson.findFirst({
    where: { id: lessonId, course: { published: true } },
    select: { id: true, courseId: true },
  });
  if (!lesson) throw new CommentAccessError("Lesson not found.", 404);

  const [enrollment, moderator] = await Promise.all([
    prisma.enrollment.findUnique({
      where: { userId_courseId: { userId, courseId: lesson.courseId } },
      select: { id: true },
    }),
    isCommentModerator(userId),
  ]);
  if (!enrollment && !moderator) {
    throw new CommentAccessError("Enroll in this course to view or comment.", 403);
  }
  return { lesson, moderator };
}

const commentSelection = {
  id: true,
  content: true,
  language: true,
  status: true,
  userId: true,
  lessonId: true,
  parentId: true,
  editedAt: true,
  deletedAt: true,
  createdAt: true,
  updatedAt: true,
  user: { select: { id: true, name: true, username: true, avatarUrl: true, location: true } },
} as const;

function validateCommentContent(content: string): string {
  const normalized = content.normalize("NFKC").trim().replace(/\s+/gu, " ");
  if (!normalized || [...normalized].length > 2000) {
    throw new CommentAccessError("Comments must contain between 1 and 2,000 characters.", 400);
  }
  const blockedTerms = [
    "fuck", "shit", "bitch", "asshole", "bastard", "cunt",
    "chutiya", "madarchod", "behenchod", "bhosdi", "gandu", "randi",
    "puta", "mierda", "joder", "pendejo", "putain", "merde", "connard", "schei\u00dfe", "arschloch",
    "\u091a\u0942\u0924\u093f\u092f\u093e", "\u092e\u093e\u0926\u0930\u091a\u094b\u0926", "\u092c\u0939\u0928\u091a\u094b\u0926", "\u092d\u094b\u0938\u0921\u093c\u0940", "\u0930\u0902\u0921\u0940",
    ...((process.env.COMMENT_BLOCKED_TERMS ?? "")
    .split(",").map((term) => term.trim()).filter(Boolean))];
  const lower = normalized.toLocaleLowerCase();
  const containsBlockedTerm = blockedTerms.some((term) =>
    new RegExp(`(?:^|[^\\p{L}\\p{N}])${term.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}(?:$|[^\\p{L}\\p{N}])`, "iu").test(lower),
  );
  const linkCheckText = normalized.replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/gu, "");
  const links = /(?:\b(?:https?|ftp):\/\/|www\.\S+|\b(?:[\p{L}\p{N}-]+\.)+[\p{L}]{2,}\b|\b(?:\d{1,3}\.){3}\d{1,3}\b)/iu.test(linkCheckText);
  const visibleChars = [...normalized].filter((char) => !/\s/u.test(char));
  const unusualChars = visibleChars.filter((char) => /[^\p{L}\p{N}]/u.test(char));
  const compact = normalized.replace(/\s/gu, "");
  const repeatedCharacters = /(.)\1{7,}/u.test(compact);
  const repeatedPunctuation = /([^\p{L}\p{N}\s])\1{5,}/u.test(normalized);
  const repeatedEmoji = /(\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?)\1{3,}/u.test(normalized);
  const emojiCount = [...normalized.matchAll(/\p{Extended_Pictographic}/gu)].length;
  const excessiveEmoji = emojiCount >= 8 || (emojiCount >= 5 && emojiCount / Math.max(1, visibleChars.length) >= 0.5);
  const spamTerms = ["click here", "free money", "crypto giveaway", "buy followers", ...((process.env.COMMENT_SPAM_TERMS ?? "")
    .split(",").map((term) => term.trim()).filter(Boolean))];
  const containsSpamTerm = spamTerms.some((term) =>
    new RegExp(`(?:^|[^\\p{L}\\p{N}])${term.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}(?:$|[^\\p{L}\\p{N}])`, "iu").test(normalized),
  );
  if (containsBlockedTerm || containsSpamTerm || links || repeatedCharacters || repeatedPunctuation || repeatedEmoji || excessiveEmoji ||
    (visibleChars.length > 8 && unusualChars.length / visibleChars.length > 0.7)) {
    throw new CommentAccessError("Comment blocked by the safety filter. Remove abusive terms, links, or repeated symbols.", 400);
  }
  return normalized;
}

function normalizeForDuplicateCheck(content: string) {
  return content.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().replace(/\s+/gu, " ");
}

async function findMentionedUsers(content: string) {
  const names = [...new Set([...content.matchAll(/@([\p{L}\p{N}_]{2,32})/gu)].map((match) => match[1]))];
  return names.length
    ? prisma.user.findMany({ where: { username: { in: names, mode: "insensitive" } }, select: { id: true } })
    : [];
}

export async function listLessonComments(userId: string, lessonId: string, sort: "newest" | "oldest" | "mostLiked" | "relevant" = "newest") {
  const { moderator } = await assertLessonAccess(userId, lessonId);
  const comments = await prisma.comment.findMany({
    where: {
      lessonId,
      AND: [
        { OR: [
          { deletedAt: null },
          { deletedAt: { not: null }, replies: { some: { deletedAt: null } } },
        ] },
        ...(moderator ? [] : [{ OR: [{ status: CommentStatus.APPROVED }, { userId }] }]),
      ],
    },
    select: commentSelection,
    orderBy: { createdAt: sort === "oldest" ? "asc" : "desc" },
    take: 200,
  });
  const ids = comments.map(({ id }) => id);
  const [reactions, myReactions] = await Promise.all([
    prisma.commentReaction.groupBy({ by: ["commentId", "type"], where: { commentId: { in: ids } }, _count: { _all: true } }),
    prisma.commentReaction.findMany({ where: { commentId: { in: ids }, userId }, select: { commentId: true, type: true } }),
  ]);
  const counts = new Map<string, { likes: number; dislikes: number }>();
  for (const row of reactions) {
    const value = counts.get(row.commentId) ?? { likes: 0, dislikes: 0 };
    value[row.type === "LIKE" ? "likes" : "dislikes"] = row._count._all;
    counts.set(row.commentId, value);
  }
  const mine = new Map(myReactions.map(({ commentId, type }) => [commentId, type]));
  const enriched = comments.map((comment) => ({
    ...comment,
    likes: counts.get(comment.id)?.likes ?? 0,
    dislikes: counts.get(comment.id)?.dislikes ?? 0,
    myReaction: mine.get(comment.id) ?? null,
  }));
  if (sort === "mostLiked") enriched.sort((a, b) => b.likes - a.likes || b.createdAt.getTime() - a.createdAt.getTime());
  if (sort === "relevant") enriched.sort((a, b) => (b.likes * 2 - b.dislikes) - (a.likes * 2 - a.dislikes) || b.createdAt.getTime() - a.createdAt.getTime());
  return enriched;
}

export async function createLessonComment(
  userId: string,
  lessonId: string,
  content: string,
  language: string,
  parentId?: string,
  captchaToken?: string,
  captchaRequired = false,
) {
  await assertLessonAccess(userId, lessonId);
  const normalized = validateCommentContent(content);
  const recent = await prisma.comment.findMany({
    where: { userId, createdAt: { gte: new Date(Date.now() - 60_000) } },
    select: { content: true },
    take: 100,
  });
  if (captchaRequired || recent.length >= 3) {
    const secret = process.env.TURNSTILE_SECRET_KEY;
    if (!captchaToken) throw new CommentAccessError("CAPTCHA_REQUIRED", 429);
    if (!secret) throw new CommentAccessError("CAPTCHA_UNAVAILABLE", 503);
    const form = new URLSearchParams({ secret, response: captchaToken });
    try {
      const verification = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
        method: "POST", body: form, signal: AbortSignal.timeout(8_000),
      });
      const result = await verification.json() as { success?: boolean };
      if (!verification.ok || !result.success) throw new CommentAccessError("CAPTCHA_INVALID", 400);
    } catch (error) {
      if (error instanceof CommentAccessError) throw error;
      throw new CommentAccessError("CAPTCHA verification is temporarily unavailable. Please try again later.", 503);
    }
  }
  const duplicate = await prisma.comment.findMany({
    where: {
      userId,
      lessonId,
      createdAt: { gte: new Date(Date.now() - 24 * 60 * 60_000) },
    },
    select: { id: true, content: true },
    orderBy: { createdAt: "desc" },
    take: 100,
  });
  if (duplicate.some((item) => normalizeForDuplicateCheck(item.content) === normalizeForDuplicateCheck(normalized))) {
    throw new CommentAccessError("This comment was already posted recently.", 409);
  }
  if (parentId) {
    const parent = await prisma.comment.findFirst({
      where: { id: parentId, lessonId, deletedAt: null },
      select: { id: true },
    });
    if (!parent) throw new CommentAccessError("Reply target not found for this lesson.", 404);
  }

  const mentionedUsers = await findMentionedUsers(normalized);
  const created = await prisma.$transaction(async (tx) => {
    // Serialize the duplicate check and insert for this author/lesson pair.
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${userId}), hashtext(${lessonId}))::text`;
    const concurrentDuplicates = await tx.comment.findMany({
      where: {
        userId,
        lessonId,
        createdAt: { gte: new Date(Date.now() - 24 * 60 * 60_000) },
      },
      select: { id: true, content: true },
      orderBy: { createdAt: "desc" },
      take: 100,
    });
    if (concurrentDuplicates.some((item) => normalizeForDuplicateCheck(item.content) === normalizeForDuplicateCheck(normalized))) {
      throw new CommentAccessError("This comment was already posted recently.", 409);
    }
    const comment = await tx.comment.create({
      data: {
        userId, lessonId, parentId, content: normalized, language, status: CommentStatus.PENDING,
        ...(mentionedUsers.length ? { mentions: { create: mentionedUsers.map(({ id }) => ({ userId: id })) } } : {}),
      },
      select: commentSelection,
    });
    await tx.commentModerationAction.create({
      data: { commentId: comment.id, actorId: userId, action: CommentStatus.PENDING, reason: "Submitted for moderation" },
    });
    return comment;
  });
  return created;
}

export async function editLessonComment(userId: string, commentId: string, content: string, language: string) {
  const comment = await prisma.comment.findUnique({ where: { id: commentId } });
  if (!comment || comment.deletedAt) throw new CommentAccessError("Comment not found.", 404);
  if (comment.userId !== userId) throw new CommentAccessError("You can edit only your own comments.", 403);
  const editWindowMinutes = Math.max(1, Number(process.env.COMMENT_EDIT_WINDOW_MINUTES) || 15);
  const editWindowMs = editWindowMinutes * 60_000;
  if (Date.now() - comment.createdAt.getTime() > editWindowMs) {
    throw new CommentAccessError(`Comments can only be edited within ${editWindowMinutes} minutes of posting.`, 403);
  }
  const normalized = validateCommentContent(content);
  const mentionedUsers = await findMentionedUsers(normalized);
  await prisma.$transaction(async (tx) => {
    const result = await tx.comment.updateMany({
      where: { id: commentId, userId, revisionVersion: comment.revisionVersion },
      data: { content: normalized, language, editedAt: new Date(), status: CommentStatus.PENDING, revisionVersion: { increment: 1 } },
    });
    if (result.count !== 1) throw new CommentAccessError("Comment changed while you were editing. Reload and try again.", 409);
    await tx.commentRevision.create({
      data: { commentId, editorId: userId, content: comment.content, language: comment.language },
    });
    await tx.commentMention.deleteMany({ where: { commentId } });
    if (mentionedUsers.length) {
      await tx.commentMention.createMany({ data: mentionedUsers.map(({ id }) => ({ commentId, userId: id })) });
    }
    await tx.commentModerationAction.create({ data: { commentId, actorId: userId, action: CommentStatus.PENDING, reason: "Edited comment requires review" } });
  });
  return prisma.comment.findUniqueOrThrow({ where: { id: commentId }, select: commentSelection });
}

export async function setCommentReaction(userId: string, commentId: string, type: "LIKE" | "DISLIKE") {
  const comment = await prisma.comment.findFirst({ where: { id: commentId, status: CommentStatus.APPROVED, deletedAt: null }, select: { id: true, lessonId: true } });
  if (!comment) throw new CommentAccessError("Comment not found.", 404);
  if (!comment.lessonId) throw new CommentAccessError("Comment not found.", 404);
  await assertLessonAccess(userId, comment.lessonId);
  return prisma.commentReaction.upsert({
    where: { commentId_userId: { commentId, userId } },
    create: { commentId, userId, type },
    update: { type },
  });
}

export async function reportLessonComment(userId: string, commentId: string, reason: CommentReportReason, details?: string) {
  const comment = await prisma.comment.findFirst({ where: { id: commentId, status: CommentStatus.APPROVED, deletedAt: null }, select: { id: true, userId: true, lessonId: true } });
  if (!comment) throw new CommentAccessError("Comment not found.", 404);
  if (comment.userId === userId) throw new CommentAccessError("You cannot report your own comment.", 400);
  if (!comment.lessonId) throw new CommentAccessError("Comment not found.", 404);
  await assertLessonAccess(userId, comment.lessonId);
  const exists = await prisma.commentReport.findUnique({ where: { commentId_reporterId: { commentId, reporterId: userId } } });
  if (exists) throw new CommentAccessError("You already reported this comment.", 409);
  try {
    return await prisma.commentReport.create({
      data: { commentId, reporterId: userId, reason, details },
    });
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "P2002") {
      throw new CommentAccessError("You already reported this comment.", 409);
    }
    throw error;
  }
}

export async function listCommentReports(userId: string) {
  if (!(await isCommentModerator(userId))) throw new CommentAccessError("Moderator access is required.", 403);
  return prisma.commentReport.findMany({
    where: { status: "OPEN" },
    include: {
      reporter: { select: { id: true, name: true, username: true, email: true } },
      comment: { select: { id: true, content: true, status: true, lesson: { select: { title: true } } } },
    },
    orderBy: { createdAt: "asc" },
    take: 200,
  });
}

export async function reviewCommentReport(userId: string, reportId: string, status: "RESOLVED" | "DISMISSED", removeComment = false) {
  if (!(await isCommentModerator(userId))) throw new CommentAccessError("Moderator access is required.", 403);
  return prisma.$transaction(async (tx) => {
    const report = await tx.commentReport.findFirst({
      where: { id: reportId, status: "OPEN" },
      select: {
        id: true,
        comment: {
          select: { id: true, content: true, language: true, deletedAt: true, revisionVersion: true, _count: { select: { replies: true } } },
        },
      },
    });
    if (!report) throw new CommentAccessError("Open report not found.", 404);
    const reviewedAt = new Date();
    const result = await tx.commentReport.updateMany({
      where: { id: reportId, status: "OPEN" },
      data: { status, reviewedBy: userId, reviewedAt },
    });
    if (!result.count) throw new CommentAccessError("Open report not found.", 404);

    if (removeComment && !report.comment.deletedAt) {
      const content = report.comment._count.replies > 0 ? "[hidden by moderation]" : undefined;
      const moderated = await tx.comment.updateMany({
        where: { id: report.comment.id, deletedAt: null, revisionVersion: report.comment.revisionVersion },
        data: {
          status: CommentStatus.REJECTED,
          revisionVersion: { increment: 1 },
          ...(content ? { content, deletedAt: reviewedAt } : {}),
        },
      });
      if (!moderated.count) throw new CommentAccessError("Comment changed while the report was being reviewed. Reload and try again.", 409);
      if (content) {
        await tx.commentRevision.create({
          data: { commentId: report.comment.id, editorId: userId, content: report.comment.content, language: report.comment.language },
        });
      }
      await tx.commentModerationAction.create({
        data: { commentId: report.comment.id, actorId: userId, action: CommentStatus.REJECTED, reason: `Removed after report ${reportId} was reviewed` },
      });
    }
    return tx.commentReport.findUniqueOrThrow({ where: { id: reportId } });
  });
}

export async function getCommentHistory(userId: string, commentId: string) {
  const comment = await prisma.comment.findUnique({ where: { id: commentId }, select: { id: true, userId: true } });
  if (!comment) throw new CommentAccessError("Comment not found.", 404);
  if (comment.userId !== userId && !(await isCommentModerator(userId))) {
    throw new CommentAccessError("You cannot view this comment's history.", 403);
  }
  const moderator = await isCommentModerator(userId);
  const [revisions, moderationActions, reports] = await Promise.all([
    prisma.commentRevision.findMany({
      where: { commentId }, orderBy: { createdAt: "asc" },
      include: { editor: { select: { id: true, name: true, username: true } } },
    }),
    prisma.commentModerationAction.findMany({ where: { commentId }, orderBy: { createdAt: "asc" }, include: { actor: { select: { name: true } } } }),
    moderator
      ? prisma.commentReport.findMany({ where: { commentId }, orderBy: { createdAt: "asc" } })
      : Promise.resolve([]),
  ]);
  return { revisions, moderationActions, reports };
}

export async function deleteLessonComment(userId: string, commentId: string) {
  const comment = await prisma.comment.findUnique({
    where: { id: commentId },
    select: { id: true, userId: true, lessonId: true, content: true, language: true, deletedAt: true, createdAt: true, revisionVersion: true, _count: { select: { replies: true } } },
  });
  if (!comment || comment.deletedAt) throw new CommentAccessError("Comment not found.", 404);

  const moderator = await isCommentModerator(userId);
  const author = comment.userId === userId;
  if (!author && !moderator) {
    throw new CommentAccessError("You can delete only your own comments.", 403);
  }
  if (author && !moderator) {
    const deleteWindowMinutes = Math.max(1, Number(process.env.COMMENT_DELETE_WINDOW_MINUTES) || 15);
    if (Date.now() - comment.createdAt.getTime() > deleteWindowMinutes * 60_000) {
      throw new CommentAccessError(`Comments can only be deleted within ${deleteWindowMinutes} minutes of posting.`, 403);
    }
  }
  const deletedAt = new Date();
  await prisma.$transaction(async (tx) => {
    const deleted = await tx.comment.updateMany({
      where: { id: commentId, deletedAt: null, revisionVersion: comment.revisionVersion },
      data: {
        deletedAt,
        content: "[deleted]",
        status: comment._count.replies > 0 ? CommentStatus.APPROVED : CommentStatus.REJECTED,
        revisionVersion: { increment: 1 },
      },
    });
    if (!deleted.count) throw new CommentAccessError("Comment changed while you were deleting. Reload and try again.", 409);
    await tx.commentRevision.create({
      data: { commentId, editorId: userId, content: comment.content, language: comment.language },
    });
    await tx.commentModerationAction.create({
      data: { commentId, actorId: userId, action: CommentStatus.REJECTED, reason: author ? "Deleted by author" : "Deleted by moderator" },
    });
  });
  return { id: commentId };
}

export async function listPendingComments(userId: string) {
  if (!(await isCommentModerator(userId))) {
    throw new CommentAccessError("Moderator access is required.", 403);
  }
  return prisma.comment.findMany({
    where: { status: CommentStatus.PENDING, lessonId: { not: null } },
    select: {
      ...commentSelection,
      lesson: { select: { id: true, title: true, course: { select: { title: true } } } },
    },
    orderBy: { createdAt: "asc" },
    take: 200,
  });
}

export async function moderateComment(
  userId: string,
  commentId: string,
  status: "APPROVED" | "REJECTED",
) {
  if (!(await isCommentModerator(userId))) {
    throw new CommentAccessError("Moderator access is required.", 403);
  }
  return prisma.$transaction(async (tx) => {
    const existing = await tx.comment.findUnique({ where: { id: commentId }, select: { id: true, content: true, language: true, revisionVersion: true, _count: { select: { replies: true } } } });
    if (!existing) throw new CommentAccessError("Comment not found.", 404);
    const content = status === "REJECTED" && existing._count.replies > 0 ? "[hidden by moderation]" : undefined;
    const updated = await tx.comment.updateMany({
      where: { id: commentId, status: { not: status }, revisionVersion: existing.revisionVersion },
      data: {
        status,
        ...(content ? { content, deletedAt: new Date() } : {}),
        revisionVersion: { increment: 1 },
      },
    });
    if (!updated.count) {
      const current = await tx.comment.findUnique({ where: { id: commentId }, select: { status: true } });
      if (current?.status === status) throw new CommentAccessError("This comment has already been reviewed.", 409);
      throw new CommentAccessError("Comment changed while moderation was in progress. Reload and try again.", 409);
    }
    if (content) {
      await tx.commentRevision.create({
        data: { commentId, editorId: userId, content: existing.content, language: existing.language },
      });
    }
    await tx.commentModerationAction.create({ data: { commentId, actorId: userId, action: status } });
    return tx.comment.findUniqueOrThrow({ where: { id: commentId }, select: commentSelection });
  });
}

export async function getCommentTranslation(
  userId: string,
  lessonId: string,
  commentId: string,
  requestedTargetLanguage?: string,
) {
  await assertLessonAccess(userId, lessonId);
  const comment = await prisma.comment.findFirst({
    where: { id: commentId, lessonId, status: CommentStatus.APPROVED, deletedAt: null },
    select: { content: true, language: true },
  });
  if (!comment) throw new CommentAccessError("Comment not found.", 404);

  const preference = requestedTargetLanguage
    ? null
    : await prisma.user.findUnique({ where: { id: userId }, select: { preferredLanguage: true } });
  const targetLanguage = requestedTargetLanguage ?? preference?.preferredLanguage ?? "en";
  if (targetLanguage === "und" || !/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/u.test(targetLanguage)) {
    throw new CommentAccessError("Choose a valid target language for translation.", 400);
  }
  const endpoint = process.env.TRANSLATION_API_URL;
  if (!endpoint) throw new CommentAccessError("Translation service is not configured.", 503);
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(process.env.TRANSLATION_API_KEY ? { "X-API-Key": process.env.TRANSLATION_API_KEY } : {}),
      },
      body: JSON.stringify({
        q: comment.content,
        source: comment.language === "und" ? "auto" : comment.language,
        target: targetLanguage,
        format: "text",
        ...(process.env.TRANSLATION_API_KEY ? { api_key: process.env.TRANSLATION_API_KEY } : {}),
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error(`Translation provider returned ${response.status}`);
    const result = await response.json() as { translatedText?: unknown };
    if (typeof result.translatedText !== "string" || !result.translatedText.trim()) throw new Error("Translation response is empty");
    return { translatedText: result.translatedText, sourceLanguage: comment.language, targetLanguage };
  } catch {
    throw new CommentAccessError("Translation is unavailable. Please try again later.", 503);
  }
}
