import { CommentReportReason, CommentStatus } from "@prisma/client";
import prisma from "../config/prisma.js";
import { detectLanguage, isScriptMismatch } from "./language-detector.service.js";
import { CommentCaptchaStorageError, verifyCommentCaptchaChallenge } from "./comment-captcha.service.js";
import { isWellFormedBcp47Tag } from "./comment-language.js";
import { areDuplicateOrNearDuplicateComments, inspectCommentContent } from "./commentSafety.js";
import {
  getActiveProviderIdentity,
  isSupportedTranslationLanguage,
  translateCommentText,
  type TranslationResult,
} from "./translation.service.js";
import {
  processNotificationOutbox,
  recordNotificationOutboxEvents,
} from "./notification.service.js";

export class CommentAccessError extends Error {
  constructor(message: string, public readonly statusCode: number) {
    super(message);
    this.name = "CommentAccessError";
  }
}

const pendingCommentTranslations = new Map<string, Promise<TranslationResult>>();

async function findCommentThreadRoot(
  tx: any,
  commentId: string,
): Promise<{ id: string; userId: string } | null> {
  let currentId: string | null = commentId;
  const visited = new Set<string>();

  while (currentId) {
    if (visited.has(currentId)) {
      throw new CommentAccessError("This comment thread is invalid.", 409);
    }
    visited.add(currentId);

    const current: { id: string; userId: string; parentId: string | null } | null = await tx.comment.findUnique({
      where: { id: currentId },
      select: { id: true, userId: true, parentId: true },
    });
    if (!current) return null;
    if (!current.parentId) return { id: current.id, userId: current.userId };
    currentId = current.parentId;
  }

  return null;
}

export async function isCommentModerator(userId: string): Promise<boolean> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { role: true },
  });
  return user?.role === "ADMIN";
}

async function assertLessonAccess(userId: string, lessonId: string, checkModerator = false) {
  const lesson = await prisma.lesson.findFirst({
    where: { id: lessonId, course: { published: true } },
    select: { id: true, courseId: true },
  });
  if (!lesson) throw new CommentAccessError("Lesson not found.", 404);

  const enrollment = await prisma.enrollment.findUnique({
    where: { userId_courseId: { userId, courseId: lesson.courseId } },
    select: { id: true },
  });
  if (enrollment && !checkModerator) {
    return { lesson, moderator: false };
  }
  const moderator = await isCommentModerator(userId);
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
  revisionVersion: true,
  editedAt: true,
  deletedAt: true,
  createdAt: true,
  updatedAt: true,
  user: { select: { id: true, name: true, username: true, avatarUrl: true, location: true } },
  mentions: { select: { user: { select: { id: true, username: true, name: true } } } },
} as const;

function validateCommentContent(content: string): string {
  const normalized = content.normalize("NFKC").trim().replace(/\s+/gu, " ");
  if (!normalized || [...normalized].length > 2000) {
    throw new CommentAccessError("Comments must contain between 1 and 2,000 characters.", 400);
  }
  const blockedTerms = (process.env.COMMENT_BLOCKED_TERMS ?? "")
    .split(",").map((term) => term.trim()).filter(Boolean);
  const spamTerms = (process.env.COMMENT_SPAM_TERMS ?? "")
    .split(",").map((term) => term.trim()).filter(Boolean);

  const inspection = inspectCommentContent(normalized, { blockedTerms, spamTerms });
  if (inspection.isProhibited) {
    throw new CommentAccessError("Comment blocked by the safety filter. Remove abusive terms, links, or repeated symbols.", 400);
  }
  return normalized;
}

const MENTION_USERNAME_REGEX = /(?<![\p{L}\p{N}_@-])@([\p{L}\p{N}_]{2,32})(?![\p{L}\p{N}_@-]|\.\p{L})/gu;

export function extractMentionUsernames(content: string): string[] {
  const seenLower = new Set<string>();
  const usernames: string[] = [];
  for (const match of content.matchAll(MENTION_USERNAME_REGEX)) {
    const username = match[1];
    const normalized = username.toLowerCase();
    if (seenLower.has(normalized)) continue;
    seenLower.add(normalized);
    usernames.push(username);
  }
  return usernames;
}

async function findMentionedUsers(content: string, lessonId?: string) {
  const names = extractMentionUsernames(content);
  if (!names.length) return [];
  const matched = await prisma.user.findMany({
    where: {
      username: { in: names, mode: "insensitive" },
      ...(lessonId
        ? { OR: [{ enrollments: { some: { course: { lessons: { some: { id: lessonId } } } } } }, { role: "ADMIN" }] }
        : {}),
    },
    select: { id: true },
  });
  const uniqueById = new Map<string, { id: string }>();
  for (const user of matched) {
    if (user?.id && !uniqueById.has(user.id)) {
      uniqueById.set(user.id, { id: user.id });
    }
  }
  return [...uniqueById.values()];
}

export async function suggestMentionUsers(
  userId: string,
  lessonId: string,
  query = "",
  limit = 10,
) {
  await assertLessonAccess(userId, lessonId);
  const lesson = await prisma.lesson.findUnique({
    where: { id: lessonId },
    select: { courseId: true },
  });
  if (!lesson) {
    throw new CommentAccessError("Lesson not found.", 404);
  }

  const cleanQuery = query.normalize("NFKC").trim().replace(/^@/u, "").trim();

  const accessOr: Array<Record<string, unknown>> = [
    { enrollments: { some: { courseId: lesson.courseId } } },
    { role: "ADMIN" },
  ];

  const baseConditions: Array<Record<string, unknown>> = [
    { id: { not: userId } },
    { OR: accessOr },
  ];

  const selection = {
    id: true,
    name: true,
    username: true,
    avatarUrl: true,
    role: true,
  } as const;
  const searchTiers: Array<Record<string, unknown> | undefined> = cleanQuery
    ? [
        {
          OR: [
            { username: { equals: cleanQuery, mode: "insensitive" } },
            { name: { equals: cleanQuery, mode: "insensitive" } },
          ],
        },
        {
          OR: [
            { username: { startsWith: cleanQuery, mode: "insensitive" } },
            { name: { startsWith: cleanQuery, mode: "insensitive" } },
          ],
        },
        {
          OR: [
            { username: { contains: cleanQuery, mode: "insensitive" } },
            { name: { contains: cleanQuery, mode: "insensitive" } },
          ],
        },
      ]
    : [undefined];
  const usersById = new Map<string, { id: string; name: string; username: string; avatarUrl: string | null; role: string }>();

  for (const searchTier of searchTiers) {
    if (usersById.size >= limit) break;
    const users = await prisma.user.findMany({
      where: { AND: searchTier ? [...baseConditions, searchTier] : baseConditions },
      select: selection,
      take: limit,
      orderBy: { username: "asc" },
    });
    for (const user of users) {
      if (user?.id && !usersById.has(user.id)) usersById.set(user.id, user);
      if (usersById.size >= limit) break;
    }
  }

  return [...usersById.values()].map((u) => ({
    id: u.id,
    name: u.name,
    username: u.username,
    avatarUrl: u.avatarUrl,
    isModerator: u.role === "ADMIN",
  }));
}

export type CommentSortOrder = "newest" | "oldest" | "mostLiked" | "topLiked" | "relevant";

export interface ListLessonCommentsOptions {
  sort?: CommentSortOrder;
  cursor?: string;
  limit?: number;
}

export interface EnrichedComment {
  id: string;
  content: string;
  language: string;
  status: CommentStatus;
  userId: string;
  lessonId: string | null;
  parentId: string | null;
  editedAt: Date | null;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  user: {
    id: string;
    name: string;
    username: string;
    avatarUrl: string | null;
    location: string | null;
  };
  likes: number;
  dislikes: number;
  myReaction: "LIKE" | "DISLIKE" | null;
  hasReported: boolean;
}

export interface PaginatedCommentsList extends Array<EnrichedComment> {
  items: EnrichedComment[];
  nextCursor: string | null;
  hasMore: boolean;
  limit: number;
}

interface DecodedCursor {
  id: string;
  sort?: string;
  createdAt?: string;
  likes?: number;
}

function encodeCursor(payload: { id: string; sort: string; createdAt?: Date | string; likes?: number }): string {
  const data = {
    id: payload.id,
    sort: payload.sort,
    ...(payload.createdAt ? { createdAt: new Date(payload.createdAt).toISOString() } : {}),
    ...(typeof payload.likes === "number" ? { likes: payload.likes } : {}),
  };
  return Buffer.from(JSON.stringify(data), "utf-8").toString("base64url");
}

function decodeCursor(cursor: string): DecodedCursor {
  try {
    const raw = Buffer.from(cursor, "base64url").toString("utf-8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || typeof parsed.id !== "string" || !parsed.id.trim()) {
      throw new Error("Malformed cursor");
    }
    return {
      id: parsed.id.trim(),
      sort: typeof parsed.sort === "string" ? parsed.sort : undefined,
      createdAt: typeof parsed.createdAt === "string" ? parsed.createdAt : undefined,
      likes: typeof parsed.likes === "number" ? parsed.likes : undefined,
    };
  } catch {
    throw new CommentAccessError("Invalid pagination cursor.", 400);
  }
}

export async function listLessonComments(
  userId: string,
  lessonId: string,
  optionsOrSort: CommentSortOrder | ListLessonCommentsOptions = "newest",
): Promise<PaginatedCommentsList> {
  const options: ListLessonCommentsOptions =
    typeof optionsOrSort === "string" ? { sort: optionsOrSort } : (optionsOrSort ?? {});

  const rawSort = options.sort ?? "newest";
  const normalizedSort: CommentSortOrder = rawSort === "topLiked" ? "mostLiked" : rawSort;
  const limit = Math.min(Math.max(Number(options.limit) || 20, 1), 50);
  const cursorString = options.cursor?.trim();

  const { moderator } = await assertLessonAccess(userId, lessonId, true);

  let cursorInfo: DecodedCursor | null = null;
  if (cursorString) {
    cursorInfo = decodeCursor(cursorString);
    if (cursorInfo.sort) {
      const cursorTargetSort = cursorInfo.sort === "topLiked" ? "mostLiked" : cursorInfo.sort;
      if (cursorTargetSort !== normalizedSort) {
        throw new CommentAccessError("Pagination cursor does not match the requested sort order.", 400);
      }
    }
    const cursorComment = await prisma.comment.findFirst({
      where: { id: cursorInfo.id, lessonId },
      select: { id: true },
    });
    if (!cursorComment) {
      throw new CommentAccessError("Invalid pagination cursor.", 400);
    }
  }

  const commentWhere = {
    lessonId,
    AND: [
      {
        OR: [
          { deletedAt: null },
          { deletedAt: { not: null }, replies: { some: { deletedAt: null } } },
        ],
      },
      ...(moderator ? [] : [{ OR: [{ status: CommentStatus.APPROVED }, { userId }] }]),
    ],
  };

  let items: EnrichedComment[] = [];
  let hasMore = false;

  if (normalizedSort === "mostLiked" || normalizedSort === "relevant") {
    const allComments = await prisma.comment.findMany({
      where: commentWhere,
      select: commentSelection,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });

    const ids = allComments.map(({ id }) => id);
    const [reactions, myReactions, myReports] = await Promise.all([
      ids.length
        ? prisma.commentReaction.groupBy({ by: ["commentId", "type"], where: { commentId: { in: ids } }, _count: { _all: true } })
        : [],
      ids.length
        ? prisma.commentReaction.findMany({ where: { commentId: { in: ids }, userId }, select: { commentId: true, type: true } })
        : [],
      ids.length && userId && prisma.commentReport
        ? prisma.commentReport.findMany({ where: { commentId: { in: ids }, reporterId: userId }, select: { commentId: true } })
        : [],
    ]);

    const counts = new Map<string, { likes: number; dislikes: number }>();
    for (const row of reactions) {
      const value = counts.get(row.commentId) ?? { likes: 0, dislikes: 0 };
      value[row.type === "LIKE" ? "likes" : "dislikes"] = row._count._all;
      counts.set(row.commentId, value);
    }
    const mine = new Map(myReactions.map(({ commentId, type }) => [commentId, type]));
    const reportedIds = new Set(myReports.map(({ commentId }) => commentId));

    const enriched: EnrichedComment[] = allComments.map((comment) => ({
      ...comment,
      likes: counts.get(comment.id)?.likes ?? 0,
      dislikes: counts.get(comment.id)?.dislikes ?? 0,
      myReaction: (mine.get(comment.id) as "LIKE" | "DISLIKE" | null) ?? null,
      hasReported: reportedIds.has(comment.id),
    }));

    if (normalizedSort === "mostLiked") {
      enriched.sort((a, b) => b.likes - a.likes || b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id));
    } else {
      enriched.sort((a, b) => (b.likes * 2 - b.dislikes) - (a.likes * 2 - a.dislikes) || b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id));
    }

    let startIndex = 0;
    if (cursorInfo) {
      const foundIdx = enriched.findIndex((c) => c.id === cursorInfo!.id);
      if (foundIdx === -1) {
        throw new CommentAccessError("Invalid pagination cursor.", 400);
      }
      startIndex = foundIdx + 1;
    }

    const pageSlice = enriched.slice(startIndex, startIndex + limit + 1);
    hasMore = pageSlice.length > limit;
    items = pageSlice.slice(0, limit);
  } else {
    const orderDirection = normalizedSort === "oldest" ? "asc" : "desc";
    const rawComments = await prisma.comment.findMany({
      where: commentWhere,
      select: commentSelection,
      orderBy: [{ createdAt: orderDirection }, { id: orderDirection }],
      take: limit + 1,
      ...(cursorInfo ? { cursor: { id: cursorInfo.id }, skip: 1 } : {}),
    });

    hasMore = rawComments.length > limit;
    const pageComments = rawComments.slice(0, limit);
    const ids = pageComments.map(({ id }) => id);

    const [reactions, myReactions, myReports] = await Promise.all([
      ids.length
        ? prisma.commentReaction.groupBy({ by: ["commentId", "type"], where: { commentId: { in: ids } }, _count: { _all: true } })
        : [],
      ids.length
        ? prisma.commentReaction.findMany({ where: { commentId: { in: ids }, userId }, select: { commentId: true, type: true } })
        : [],
      ids.length && userId && prisma.commentReport
        ? prisma.commentReport.findMany({ where: { commentId: { in: ids }, reporterId: userId }, select: { commentId: true } })
        : [],
    ]);

    const counts = new Map<string, { likes: number; dislikes: number }>();
    for (const row of reactions) {
      const value = counts.get(row.commentId) ?? { likes: 0, dislikes: 0 };
      value[row.type === "LIKE" ? "likes" : "dislikes"] = row._count._all;
      counts.set(row.commentId, value);
    }
    const mine = new Map(myReactions.map(({ commentId, type }) => [commentId, type]));
    const reportedIds = new Set(myReports.map(({ commentId }) => commentId));

    items = pageComments.map((comment) => ({
      ...comment,
      likes: counts.get(comment.id)?.likes ?? 0,
      dislikes: counts.get(comment.id)?.dislikes ?? 0,
      myReaction: (mine.get(comment.id) as "LIKE" | "DISLIKE" | null) ?? null,
      hasReported: reportedIds.has(comment.id),
    }));
  }

  const nextCursor =
    hasMore && items.length > 0
      ? encodeCursor({
          id: items[items.length - 1].id,
          sort: rawSort,
          createdAt: items[items.length - 1].createdAt,
          likes: items[items.length - 1].likes,
        })
      : null;

  const result = Object.assign(items, {
    items,
    nextCursor,
    hasMore,
    limit,
  });

  return result as PaginatedCommentsList;
}

export async function createLessonComment(
  userId: string,
  lessonId: string,
  content: string,
  language: string,
  parentId?: string,
  captchaToken?: string,
  captchaRequired = false,
  captchaChallengeToken?: string,
  captchaAnswer?: string,
) {
  await assertLessonAccess(userId, lessonId);
  const normalized = validateCommentContent(content);
  const detected = detectLanguage(normalized);
  let finalLanguage: string = detected;
  if (language && language !== "und" && language !== "auto") {
    const trimmedLang = language.trim();
    if (!isWellFormedBcp47Tag(trimmedLang)) {
      throw new CommentAccessError("Use a valid BCP 47 language tag.", 400);
    }
    if (isScriptMismatch(normalized, trimmedLang)) {
      finalLanguage = detected;
    } else {
      finalLanguage = trimmedLang;
    }
  }
  const recent = await prisma.comment.findMany({
    where: { userId, createdAt: { gte: new Date(Date.now() - 60_000) } },
    select: { content: true },
    take: 100,
  });
  if (captchaRequired || recent.length >= 3) {
    if (captchaChallengeToken) {
      try {
        if (!await verifyCommentCaptchaChallenge(userId, captchaChallengeToken, captchaAnswer ?? "")) {
          throw new CommentAccessError("CAPTCHA_INVALID", 400);
        }
      } catch (error) {
        if (error instanceof CommentCaptchaStorageError) {
          throw new CommentAccessError("CAPTCHA_STORAGE_UNAVAILABLE", 503);
        }
        throw error;
      }
    } else if (captchaToken) {
      const secret = process.env.TURNSTILE_SECRET_KEY;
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
    } else {
      throw new CommentAccessError("CAPTCHA_REQUIRED", 429);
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
  if (duplicate.some((item) => areDuplicateOrNearDuplicateComments(item.content, normalized))) {
    throw new CommentAccessError("This comment was already posted recently.", 409);
  }
  let resolvedParentId: string | undefined = undefined;
  if (parentId) {
    const parent = await prisma.comment.findFirst({
      where: { id: parentId, lessonId, deletedAt: null, status: CommentStatus.APPROVED },
      select: { id: true, parentId: true },
    });
    if (!parent) throw new CommentAccessError("Reply target not found for this lesson.", 404);
    // Enforce 2-level discussion thread limit by storing replies-to-replies under the root.
    resolvedParentId = parent.id;
  }

  const mentionedUsers = await findMentionedUsers(normalized, lessonId);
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
    if (concurrentDuplicates.some((item) => areDuplicateOrNearDuplicateComments(item.content, normalized))) {
      throw new CommentAccessError("This comment was already posted recently.", 409);
    }
    const inspection = inspectCommentContent(normalized);
    const requiresReview = inspection.requiresReview;
    const shouldPreModerate = requiresReview ||
      process.env.COMMENT_REQUIRE_PRE_MODERATION === "true" ||
      (process.env.NODE_ENV === "test" && process.env.COMMENT_AUTO_APPROVE !== "true");
    const initialStatus = shouldPreModerate ? CommentStatus.PENDING : CommentStatus.APPROVED;
    const initialReason = requiresReview
      ? (inspection.reviewReason || "Flagged for moderator review: detected personal insults or harassment")
      : (initialStatus === CommentStatus.APPROVED ? "Auto-approved: passed content safety filters" : "Submitted for moderation");

    const parentComment = resolvedParentId
      ? await findCommentThreadRoot(tx, resolvedParentId)
      : null;
    if (resolvedParentId && !parentComment) {
      throw new CommentAccessError("Reply target not found for this lesson.", 404);
    }
    if (parentComment) resolvedParentId = parentComment.id;

    const comment = await tx.comment.create({
      data: {
        userId,
        lessonId,
        parentId: resolvedParentId,
        content: normalized,
        language: finalLanguage,
        status: initialStatus,
        ...(mentionedUsers.length ? { mentions: { create: mentionedUsers.map(({ id }) => ({ userId: id })) } } : {}),
      },
      select: commentSelection,
    });
    await tx.commentModerationAction.create({
      data: {
        commentId: comment.id,
        actorId: userId,
        action: initialStatus,
        reason: initialReason,
      },
    });
    if (
      initialStatus === CommentStatus.APPROVED &&
      typeof (tx as { notificationOutbox?: { upsert?: unknown } }).notificationOutbox?.upsert === "function"
    ) {
      await recordNotificationOutboxEvents(tx, {
        id: comment.id,
        userId: comment.userId,
        lessonId: comment.lessonId,
        parentId: comment.parentId,
        status: initialStatus,
        mentions: mentionedUsers.map(({ id }) => ({ userId: id })),
        parent: parentComment,
      });
    }
    return comment;
  });
  if (
    created.status === CommentStatus.APPROVED &&
    typeof (prisma as { notificationOutbox?: { findMany?: unknown } }).notificationOutbox?.findMany === "function"
  ) {
    await processNotificationOutbox().catch((err) => {
      console.error("Immediate notification outbox processing error:", err);
    });
  }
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
  const detected = detectLanguage(normalized);
  let finalLanguage: string = detected;
  if (language && language !== "und" && language !== "auto") {
    const trimmedLang = language.trim();
    if (!isWellFormedBcp47Tag(trimmedLang)) {
      throw new CommentAccessError("Use a valid BCP 47 language tag.", 400);
    }
    if (isScriptMismatch(normalized, trimmedLang)) {
      finalLanguage = detected;
    } else {
      finalLanguage = trimmedLang;
    }
  }
  const mentionedUsers = await findMentionedUsers(normalized, comment.lessonId ?? undefined);
  const edited = await prisma.$transaction(async (tx) => {
    const inspection = inspectCommentContent(normalized);
    const requiresReview = inspection.requiresReview;
    const wasRejected = comment.status === CommentStatus.REJECTED;
    const shouldPreModerate = requiresReview ||
      wasRejected ||
      process.env.COMMENT_REQUIRE_PRE_MODERATION === "true" ||
      (process.env.NODE_ENV === "test" && process.env.COMMENT_AUTO_APPROVE !== "true");
    const editStatus = shouldPreModerate ? CommentStatus.PENDING : CommentStatus.APPROVED;
    const editReason = requiresReview
      ? (inspection.reviewReason || "Flagged for moderator review: detected personal insults or harassment in edit")
      : wasRejected
        ? "Edited rejected comment requires moderator review"
        : (editStatus === CommentStatus.APPROVED ? "Edited comment passed safety filters" : "Edited comment requires review");

    const result = await tx.comment.updateMany({
      where: { id: commentId, userId, revisionVersion: comment.revisionVersion },
      data: { content: normalized, language: finalLanguage, editedAt: new Date(), status: editStatus, revisionVersion: { increment: 1 } },
    });
    if (result.count !== 1) throw new CommentAccessError("Comment changed while you were editing. Reload and try again.", 409);
    await tx.commentRevision.create({
      data: { commentId, editorId: userId, content: comment.content, language: comment.language },
    });
    await tx.commentMention.deleteMany({ where: { commentId } });
    if (mentionedUsers.length) {
      await tx.commentMention.createMany({ data: mentionedUsers.map(({ id }) => ({ commentId, userId: id })) });
    }
    await tx.commentModerationAction.create({
      data: {
        commentId,
        actorId: userId,
        action: editStatus,
        reason: editReason,
      },
    });
    if (
      editStatus === CommentStatus.APPROVED &&
      typeof (tx as { notificationOutbox?: { upsert?: unknown } }).notificationOutbox?.upsert === "function"
    ) {
      const parentComment = comment.parentId
        ? await findCommentThreadRoot(tx, comment.parentId)
        : null;
      await recordNotificationOutboxEvents(tx, {
        id: commentId,
        userId: comment.userId,
        lessonId: comment.lessonId,
        parentId: comment.parentId,
        status: editStatus,
        mentions: mentionedUsers.map(({ id }) => ({ userId: id })),
        parent: parentComment,
      });
    }
    return editStatus;
  });
  if (
    edited === CommentStatus.APPROVED &&
    typeof (prisma as { notificationOutbox?: { findMany?: unknown } }).notificationOutbox?.findMany === "function"
  ) {
    await processNotificationOutbox().catch((err) => {
      console.error("Immediate notification outbox processing error:", err);
    });
  }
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

export async function removeCommentReaction(userId: string, commentId: string) {
  const comment = await prisma.comment.findFirst({
    where: { id: commentId, status: CommentStatus.APPROVED, deletedAt: null },
    select: { id: true, lessonId: true },
  });
  if (!comment) throw new CommentAccessError("Comment not found.", 404);
  if (!comment.lessonId) throw new CommentAccessError("Comment not found.", 404);
  await assertLessonAccess(userId, comment.lessonId);

  const deleted = await prisma.commentReaction.deleteMany({
    where: { commentId, userId },
  });

  return {
    commentId,
    removed: deleted.count > 0,
  };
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

export async function listCommentReports(userId: string, filter: CommentModerationFilter = {}) {
  if (!(await isCommentModerator(userId))) throw new CommentAccessError("Moderator access is required.", 403);
  return prisma.commentReport.findMany({
    where: {
      status: "OPEN",
      ...(filter.lessonId ? { comment: { lessonId: filter.lessonId } } : {}),
      ...(filter.courseId ? { comment: { lesson: { is: { courseId: filter.courseId } } } } : {}),
    },
    include: {
      reporter: { select: { username: true } },
      comment: { select: { id: true, content: true, status: true, parentId: true, lesson: { select: { id: true, title: true, course: { select: { id: true, title: true } } } } } },
    },
    orderBy: { createdAt: "asc" },
    take: 200,
  });
}

export async function reviewCommentReport(userId: string, reportId: string, status: "RESOLVED" | "DISMISSED", removeComment = false) {
  if (!(await isCommentModerator(userId))) throw new CommentAccessError("Moderator access is required.", 403);
  if (status === "DISMISSED" && removeComment) {
    throw new CommentAccessError("Cannot remove a comment when dismissing a report.", 400);
  }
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

    if (removeComment) {
      if (!report.comment.deletedAt) {
        const hasReplies = (report.comment._count?.replies ?? 0) > 0;
        const moderated = await tx.comment.updateMany({
          where: { id: report.comment.id, deletedAt: null, revisionVersion: report.comment.revisionVersion },
          data: {
            status: hasReplies ? CommentStatus.APPROVED : CommentStatus.REJECTED,
            deletedAt: reviewedAt,
            content: "[hidden by moderation]",
            revisionVersion: { increment: 1 },
          },
        });
        if (!moderated.count) throw new CommentAccessError("Comment changed while the report was being reviewed. Reload and try again.", 409);
        await tx.commentRevision.create({
          data: { commentId: report.comment.id, editorId: userId, content: report.comment.content, language: report.comment.language },
        });
        await tx.commentModerationAction.create({
          data: { commentId: report.comment.id, actorId: userId, action: CommentStatus.REJECTED, reason: `Removed after report ${reportId} was reviewed` },
        });
      }

      // Cascade resolve all other OPEN reports for this comment
      await tx.commentReport.updateMany({
        where: {
          commentId: report.comment.id,
          id: { not: reportId },
          status: "OPEN",
        },
        data: {
          status: "RESOLVED",
          reviewedBy: userId,
          reviewedAt,
        },
      });
    }
    return tx.commentReport.findUniqueOrThrow({ where: { id: reportId } });
  });
}

export interface CommentHistoryOptions {
  cursor?: string;
  limit?: number;
}

function encodeHistoryCursor(payload: { id: string; createdAt: Date | string }): string {
  const data = {
    id: payload.id,
    createdAt: new Date(payload.createdAt).toISOString(),
  };
  return Buffer.from(JSON.stringify(data), "utf-8").toString("base64url");
}

function decodeHistoryCursor(cursor: string): { id: string; createdAt: string } {
  try {
    const raw = Buffer.from(cursor, "base64url").toString("utf-8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || typeof parsed.id !== "string" || !parsed.id.trim() || typeof parsed.createdAt !== "string") {
      throw new Error("Malformed cursor");
    }
    return {
      id: parsed.id.trim(),
      createdAt: parsed.createdAt,
    };
  } catch {
    throw new CommentAccessError("Invalid pagination cursor.", 400);
  }
}

export async function getCommentHistory(
  userId: string,
  commentId: string,
  options?: CommentHistoryOptions,
) {
  const comment = await prisma.comment.findUnique({ where: { id: commentId }, select: { id: true, userId: true } });
  if (!comment) throw new CommentAccessError("Comment not found.", 404);
  if (comment.userId !== userId && !(await isCommentModerator(userId))) {
    throw new CommentAccessError("You cannot view this comment's history.", 403);
  }
  const moderator = await isCommentModerator(userId);

  if (!options) {
    const [revisions, moderationActions, reports] = await Promise.all([
      prisma.commentRevision.findMany({
        where: { commentId },
        orderBy: { createdAt: "asc" },
        include: { editor: { select: { id: true, name: true, username: true } } },
      }),
      prisma.commentModerationAction.findMany({
        where: { commentId },
        orderBy: { createdAt: "asc" },
        include: { actor: { select: { name: true } } },
      }),
      moderator && prisma.commentReport
        ? prisma.commentReport.findMany({ where: { commentId }, orderBy: { createdAt: "asc" } })
        : Promise.resolve([]),
    ]);
    return { revisions, moderationActions, reports };
  }

  const limit = Math.min(Math.max(Number(options.limit) || 20, 1), 50);
  let cursorInfo: { id: string; createdAt: string } | null = null;
  if (options.cursor?.trim()) {
    cursorInfo = decodeHistoryCursor(options.cursor.trim());
    const cursorRevision = await prisma.commentRevision.findFirst({
      where: { id: cursorInfo.id, commentId },
      select: { id: true },
    });
    if (!cursorRevision) {
      throw new CommentAccessError("Invalid pagination cursor.", 400);
    }
  }

  const [rawRevisions, moderationActions, reports] = await Promise.all([
    prisma.commentRevision.findMany({
      where: { commentId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: limit + 1,
      ...(cursorInfo ? { cursor: { id: cursorInfo.id }, skip: 1 } : {}),
      include: { editor: { select: { id: true, name: true, username: true } } },
    }),
    prisma.commentModerationAction.findMany({
      where: { commentId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: 50,
      include: { actor: { select: { name: true } } },
    }),
    moderator && prisma.commentReport
      ? prisma.commentReport.findMany({
          where: { commentId },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          take: 50,
        })
      : Promise.resolve([]),
  ]);

  const hasMore = rawRevisions.length > limit;
  const revisions = rawRevisions.slice(0, limit);
  const nextCursor =
    hasMore && revisions.length > 0
      ? encodeHistoryCursor({
          id: revisions[revisions.length - 1].id,
          createdAt: revisions[revisions.length - 1].createdAt,
        })
      : null;

  return {
    revisions,
    moderationActions,
    reports,
    nextCursor,
    hasMore,
    limit,
  };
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
    await (tx as { commentReport?: typeof tx.commentReport }).commentReport?.updateMany?.({
      where: { commentId, status: "OPEN" },
      data: { status: "RESOLVED", reviewedBy: userId, reviewedAt: deletedAt },
    });
  });
  return { id: commentId };
}

export type CommentModerationFilter = {
  lessonId?: string;
  courseId?: string;
};

function moderationCommentFilter(filter: CommentModerationFilter) {
  if (filter.lessonId) return { lessonId: filter.lessonId };
  if (filter.courseId) return { lesson: { is: { courseId: filter.courseId } } };
  return {};
}

export async function listPendingComments(userId: string, filter: CommentModerationFilter = {}) {
  if (!(await isCommentModerator(userId))) {
    throw new CommentAccessError("Moderator access is required.", 403);
  }
  const pending = await prisma.comment.findMany({
    where: {
      status: CommentStatus.PENDING,
      lessonId: { not: null },
      ...moderationCommentFilter(filter),
    },
    select: {
      ...commentSelection,
      lesson: { select: { id: true, title: true, course: { select: { title: true } } } },
    },
    orderBy: { createdAt: "asc" },
    take: 200,
  });
  return pending.filter((comment) => !comment.deletedAt);
}

export async function moderateComment(
  userId: string,
  commentId: string,
  status: "APPROVED" | "REJECTED",
) {
  if (!(await isCommentModerator(userId))) {
    throw new CommentAccessError("Moderator access is required.", 403);
  }
  const moderated = await prisma.$transaction(async (tx) => {
    const existing = await tx.comment.findUnique({
      where: { id: commentId },
      select: {
        id: true,
        content: true,
        language: true,
        deletedAt: true,
        revisionVersion: true,
        userId: true,
        lessonId: true,
        parentId: true,
        _count: { select: { replies: true } },
        mentions: { select: { userId: true } },
        parent: { select: { id: true, userId: true } },
      },
    });
    if (!existing) throw new CommentAccessError("Comment not found.", 404);
    if (existing.deletedAt) throw new CommentAccessError("Deleted comments cannot be moderated.", 409);
    const hasReplies = (existing._count?.replies ?? 0) > 0;
    const isThreadedRemoval = status === "REJECTED" && hasReplies;
    const nextStatus = isThreadedRemoval ? CommentStatus.APPROVED : status;
    const content = isThreadedRemoval ? "[hidden by moderation]" : undefined;
    const moderatedAt = new Date();
    const updated = await tx.comment.updateMany({
      where: isThreadedRemoval
        ? { id: commentId, deletedAt: null, revisionVersion: existing.revisionVersion }
        : { id: commentId, status: { not: status }, revisionVersion: existing.revisionVersion },
      data: {
        status: nextStatus,
        ...(content ? { content, deletedAt: moderatedAt } : {}),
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
    if (status === "REJECTED") {
      await (tx as { commentReport?: typeof tx.commentReport }).commentReport?.updateMany?.({
        where: { commentId, status: "OPEN" },
        data: { status: "RESOLVED", reviewedBy: userId, reviewedAt: moderatedAt },
      });
    }

    // Durable Transactional Outbox: Record notification events within the same atomic transaction
    if (status === "APPROVED") {
      const parentComment = existing.parentId
        ? await findCommentThreadRoot(tx, existing.parentId)
        : null;
      await recordNotificationOutboxEvents(tx, { ...existing, parent: parentComment, status: nextStatus });
    }

    return tx.comment.findUniqueOrThrow({ where: { id: commentId }, select: commentSelection });
  });

  if (status === "APPROVED") {
    // Immediate outbox processing attempt; failure is non-fatal and will be retried
    await processNotificationOutbox().catch((err) => {
      console.error("Immediate notification outbox processing error:", err);
    });
  }

  return moderated;
}

export async function getCommentTranslation(
  userId: string,
  lessonId: string,
  commentId: string,
  requestedTargetLanguage?: string,
) {
  await assertLessonAccess(userId, lessonId);
  const comment = await prisma.comment.findFirst({
    where: {
      id: commentId,
      lessonId,
      deletedAt: null,
      OR: [
        { status: CommentStatus.APPROVED },
        { status: CommentStatus.PENDING, userId },
      ],
    },
    select: { id: true, content: true, language: true, revisionVersion: true },
  });
  if (!comment) throw new CommentAccessError("Comment not found.", 404);

  const preference = requestedTargetLanguage
    ? null
    : await prisma.user.findUnique({ where: { id: userId }, select: { preferredLanguage: true } });
  const rawPreferenceLanguage = preference?.preferredLanguage?.trim();
  const normalizedPreferenceLanguage = rawPreferenceLanguage && !isSupportedTranslationLanguage(rawPreferenceLanguage) && rawPreferenceLanguage.includes("-")
    ? (isSupportedTranslationLanguage(rawPreferenceLanguage.split("-")[0].toLowerCase()) ? rawPreferenceLanguage.split("-")[0].toLowerCase() : rawPreferenceLanguage)
    : rawPreferenceLanguage;
  const targetLanguage = requestedTargetLanguage ?? normalizedPreferenceLanguage ?? "en";

  const providerIdentity = getActiveProviderIdentity();

  // Check persistent database translation cache first with source language, revision and provider isolation
  const cached = await prisma.commentTranslation.findUnique({
    where: {
      commentId_revisionVersion_sourceLanguage_targetLanguage_provider: {
        commentId: comment.id,
        revisionVersion: comment.revisionVersion,
        sourceLanguage: comment.language,
        targetLanguage,
        provider: providerIdentity,
      },
    },
  });
  const cachedIsUsable = Boolean(cached && cached.expiresAt > new Date());
  const detectedLanguageCache = !cachedIsUsable && comment.language === "und" &&
      typeof prisma.commentTranslation.findFirst === "function"
    ? await prisma.commentTranslation.findFirst({
        where: {
          commentId: comment.id,
          revisionVersion: comment.revisionVersion,
          sourceLanguage: { not: "und" },
          targetLanguage,
          provider: providerIdentity,
        },
      })
    : null;
  const usableCache = cachedIsUsable ? cached : detectedLanguageCache;

  if (usableCache && usableCache.expiresAt > new Date()) {
    return {
      translatedText: usableCache.translatedText,
      sourceLanguage: comment.language,
      targetLanguage: usableCache.targetLanguage,
      ...(comment.language === "und" && usableCache.sourceLanguage !== "und"
        ? { detectedLanguage: usableCache.sourceLanguage }
        : {}),
      fromCache: true,
    };
  }

  const requestKey = JSON.stringify([
    comment.id,
    comment.revisionVersion,
    comment.language,
    targetLanguage,
    providerIdentity,
  ]);
  let translationRequest = pendingCommentTranslations.get(requestKey);
  if (!translationRequest) {
    const pending = Promise.resolve().then(async () => {
      const result = await translateCommentText(comment.content, targetLanguage, comment.language);
      const detectedLanguage = result.detectedLanguage?.trim();
      const cacheSourceLanguage = comment.language === "und" && detectedLanguage && detectedLanguage.length <= 35
        ? detectedLanguage
        : comment.language;

      // Persist successful translations only. A provider error leaves no cache entry.
      const ttlDays = Math.max(1, Number(process.env.TRANSLATION_CACHE_TTL_DAYS) || 30);
      const expiresAt = new Date(Date.now() + ttlDays * 24 * 60 * 60_000);
      try {
        await prisma.commentTranslation.upsert({
          where: {
            commentId_revisionVersion_sourceLanguage_targetLanguage_provider: {
              commentId: comment.id,
              revisionVersion: comment.revisionVersion,
              sourceLanguage: cacheSourceLanguage,
              targetLanguage: result.targetLanguage,
              provider: providerIdentity,
            },
          },
          create: {
            commentId: comment.id,
            revisionVersion: comment.revisionVersion,
            sourceLanguage: cacheSourceLanguage,
            targetLanguage: result.targetLanguage,
            translatedText: result.translatedText,
            provider: providerIdentity,
            expiresAt,
          },
          update: {
            translatedText: result.translatedText,
            sourceLanguage: cacheSourceLanguage,
            provider: providerIdentity,
            expiresAt,
          },
        });
      } catch (error) {
        console.error("Failed to persist translation cache:", error);
      }
      return result;
    }).finally(() => {
      if (pendingCommentTranslations.get(requestKey) === pending) {
        pendingCommentTranslations.delete(requestKey);
      }
    });
    pendingCommentTranslations.set(requestKey, pending);
    translationRequest = pending;
  }

  const result = await translationRequest;
  return {
    translatedText: result.translatedText,
    sourceLanguage: comment.language,
    targetLanguage: result.targetLanguage,
    ...(result.detectedLanguage ? { detectedLanguage: result.detectedLanguage } : {}),
  };
}
