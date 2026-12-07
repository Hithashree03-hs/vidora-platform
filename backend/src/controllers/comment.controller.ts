import { z } from "zod";
import type { Response } from "express";
import type { AuthenticatedRequest } from "../middleware/auth.js";
import { randomUUID } from "node:crypto";
import { getSafeCommentServerError } from "../services/safe-comment-error.js";
import { CommentCaptchaStorageError, createCommentCaptchaChallenge } from "../services/comment-captcha.service.js";
import { isWellFormedBcp47Tag } from "../services/comment-language.js";
import { listSupportedTranslationLanguages } from "../services/translation.service.js";
import {
  CommentAccessError,
  createLessonComment,
  deleteLessonComment,
  editLessonComment,
  getCommentHistory,
  getCommentTranslation,
  listLessonComments,
  listPendingComments,
  moderateComment,
  listCommentReports,
  reviewCommentReport,
  reportLessonComment,
  removeCommentReaction,
  setCommentReaction,
  suggestMentionUsers,
} from "../services/comment.service.js";

type CaptchaAwareRequest = AuthenticatedRequest & { commentCaptchaRequired?: boolean };

const lessonIdSchema = z.string().trim().min(1).max(100);
const languageSchema = z
  .string()
  .trim()
  .max(35)
  .refine((value) => isWellFormedBcp47Tag(value), "Use a valid BCP 47 language tag.");
const createSchema = z.object({
  content: z.string().trim().min(1).max(2000).refine(
    (value) => !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u.test(value),
    "Comment contains unsupported control characters.",
  ),
  language: languageSchema.optional().default("und"),
  parentId: z.string().trim().min(1).max(100).optional(),
  captchaToken: z.string().trim().max(4096).optional(),
  captchaChallengeToken: z.string().trim().max(4096).optional(),
  captchaAnswer: z.string().trim().max(8).optional(),
});
const moderationSchema = z.object({ status: z.enum(["APPROVED", "REJECTED"]) });
const editSchema = createSchema;
const reactionSchema = z.object({ type: z.enum(["LIKE", "DISLIKE"]) });
const reportSchema = z.object({
  reason: z.enum(["SPAM", "HARASSMENT", "HATE_SPEECH", "OFFENSIVE", "IMPERSONATION", "MISINFORMATION", "OTHER"]),
  details: z.string().trim().max(500).optional(),
});
const translationSchema = z.object({ targetLanguage: languageSchema.refine((value) => value !== "und").optional() });
const reportReviewSchema = z
  .object({ status: z.enum(["RESOLVED", "DISMISSED"]), removeComment: z.boolean().optional().default(false) })
  .refine((data) => !(data.status === "DISMISSED" && data.removeComment), {
    message: "Cannot remove a comment when dismissing a report.",
    path: ["removeComment"],
  });
const moderationFilterSchema = z.object({
  lessonId: lessonIdSchema.optional(),
  courseId: lessonIdSchema.optional(),
}).refine((filter) => !(filter.lessonId && filter.courseId), {
  message: "Choose either a lesson or a course moderation scope.",
});

function sendError(res: Response, error: unknown, fallback: string) {
  if (error instanceof CommentAccessError) {
    res.status(error.statusCode).json({ success: false, message: error.message });
    return;
  }
  const referenceId = randomUUID();
  const safeError = getSafeCommentServerError(error, referenceId);
  console.error(fallback, { referenceId, error });
  res.status(500).json({
    success: false,
    message: fallback === "Unable to create comment."
      ? safeError.message
      : `${fallback} Contact support with reference ${referenceId}.`,
    ...(safeError.errorCode ? { errorCode: safeError.errorCode } : {}),
    referenceId,
  });
}

export async function getCommentCaptchaChallenge(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) {
    res.status(401).json({ success: false, message: "Authentication required." });
    return;
  }
  try {
    res.json({ success: true, data: await createCommentCaptchaChallenge(req.userId) });
  } catch (error) {
    if (error instanceof CommentCaptchaStorageError) {
      res.status(503).json({ success: false, message: "CAPTCHA_STORAGE_UNAVAILABLE" });
      return;
    }
    sendError(res, error, "Unable to create a comment security check.");
  }
}

export async function getCommentTranslationLanguages(req: AuthenticatedRequest, res: Response) {
  res.json({ success: true, data: await listSupportedTranslationLanguages(String(req.query.refresh ?? "") === "true") });
}

const listQuerySchema = z.object({
  sort: z.enum(["newest", "oldest", "mostLiked", "topLiked", "relevant"]).optional().default("newest"),
  cursor: z.string().trim().min(1, "Cursor cannot be empty.").max(500, "Cursor is too long.").optional(),
  limit: z.coerce
    .number()
    .int("Limit must be an integer.")
    .min(1, "Page size must be at least 1.")
    .max(50, "Page size must be at most 50.")
    .optional()
    .default(20),
});

export async function getLessonComments(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) {
    res.status(401).json({ success: false, message: "Authentication required." });
    return;
  }
  const lessonId = lessonIdSchema.safeParse(req.params.lessonId);
  if (!lessonId.success) {
    res.status(400).json({ success: false, message: "A valid lesson ID is required." });
    return;
  }
  const query = listQuerySchema.safeParse(req.query);
  if (!query.success) {
    res.status(400).json({
      success: false,
      message: query.error.issues[0]?.message ?? "Invalid query parameters.",
    });
    return;
  }
  try {
    const result = await listLessonComments(req.userId, lessonId.data, {
      sort: query.data.sort,
      cursor: query.data.cursor,
      limit: query.data.limit,
    });
    res.json({
      success: true,
      data: result.items,
      pagination: {
        nextCursor: result.nextCursor,
        hasMore: result.hasMore,
        limit: result.limit,
      },
      nextCursor: result.nextCursor,
    });
  } catch (error) {
    sendError(res, error, "Unable to retrieve lesson comments.");
  }
}

export async function postLessonComment(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) {
    res.status(401).json({ success: false, message: "Authentication required." });
    return;
  }
  const lessonId = lessonIdSchema.safeParse(req.params.lessonId);
  const input = createSchema.safeParse(req.body);
  if (!lessonId.success || !input.success) {
    res.status(400).json({
      success: false,
      message: !input.success
        ? input.error.issues[0]?.message ?? "Invalid comment."
        : "A valid lesson ID is required.",
    });
    return;
  }
  try {
    const captchaRequired = (req as CaptchaAwareRequest).commentCaptchaRequired === true ||
      Boolean(input.data.captchaChallengeToken);
    const commentArguments = [
      req.userId,
      lessonId.data,
      input.data.content,
      input.data.language,
      input.data.parentId,
      input.data.captchaToken,
    ] as const;
    const comment = captchaRequired
      ? await createLessonComment(...commentArguments, true, input.data.captchaChallengeToken, input.data.captchaAnswer)
      : await createLessonComment(...commentArguments);
    res.status(201).json({
      success: true,
      message: comment.status === "APPROVED" ? "Comment posted successfully." : "Comment submitted for moderation.",
      data: comment,
    });
  } catch (error) {
    sendError(res, error, "Unable to create comment.");
  }
}

export async function removeComment(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) {
    res.status(401).json({ success: false, message: "Authentication required." });
    return;
  }
  const commentId = lessonIdSchema.safeParse(req.params.commentId);
  if (!commentId.success) {
    res.status(400).json({ success: false, message: "A valid comment ID is required." });
    return;
  }
  try {
    res.json({ success: true, data: await deleteLessonComment(req.userId, commentId.data) });
  } catch (error) {
    sendError(res, error, "Unable to delete comment.");
  }
}

export async function getModerationQueue(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) {
    res.status(401).json({ success: false, message: "Authentication required." });
    return;
  }
  const filter = moderationFilterSchema.safeParse(req.query ?? {});
  if (!filter.success) {
    res.status(400).json({ success: false, message: "Choose a valid lesson or course moderation scope." });
    return;
  }
  try {
    res.json({ success: true, data: await listPendingComments(req.userId, filter.data) });
  } catch (error) {
    sendError(res, error, "Unable to retrieve moderation queue.");
  }
}

export async function reviewComment(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) {
    res.status(401).json({ success: false, message: "Authentication required." });
    return;
  }
  const commentId = lessonIdSchema.safeParse(req.params.commentId);
  const input = moderationSchema.safeParse(req.body);
  if (!commentId.success || !input.success) {
    res.status(400).json({ success: false, message: "Choose APPROVED or REJECTED." });
    return;
  }
  try {
    res.json({
      success: true,
      data: await moderateComment(req.userId, commentId.data, input.data.status),
    });
  } catch (error) {
    sendError(res, error, "Unable to review comment.");
  }
}

export async function editComment(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  const id = lessonIdSchema.safeParse(req.params.commentId);
  const input = editSchema.safeParse(req.body);
  if (!id.success || !input.success) return void res.status(400).json({ success: false, message: "Provide valid comment text and language." });
  try {
    const updated = await editLessonComment(req.userId, id.data, input.data.content, input.data.language);
    res.json({
      success: true,
      message: updated.status === "APPROVED" ? "Comment updated successfully." : "Comment updated and sent for review.",
      data: updated,
    });
  } catch (error) { sendError(res, error, "Unable to edit comment."); }
}

export async function reactToComment(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  const id = lessonIdSchema.safeParse(req.params.commentId);
  const input = reactionSchema.safeParse(req.body);
  if (!id.success || !input.success) return void res.status(400).json({ success: false, message: "Choose LIKE or DISLIKE." });
  try {
    res.json({ success: true, data: await setCommentReaction(req.userId, id.data, input.data.type) });
  } catch (error) { sendError(res, error, "Unable to record reaction."); }
}

export async function deleteReaction(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  const id = lessonIdSchema.safeParse(req.params.commentId);
  if (!id.success) return void res.status(400).json({ success: false, message: "A valid comment ID is required." });
  try {
    const result = await removeCommentReaction(req.userId, id.data);
    res.json({ success: true, message: "Reaction removed.", data: result });
  } catch (error) { sendError(res, error, "Unable to remove reaction."); }
}

export async function reportComment(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  const id = lessonIdSchema.safeParse(req.params.commentId);
  const input = reportSchema.safeParse(req.body);
  if (!id.success || !input.success) return void res.status(400).json({ success: false, message: "Choose a report reason and provide valid details." });
  try {
    res.status(201).json({ success: true, message: "Report sent for administrator review.", data: await reportLessonComment(req.userId, id.data, input.data.reason, input.data.details) });
  } catch (error) { sendError(res, error, "Unable to report comment."); }
}

export async function translateComment(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  const lessonId = lessonIdSchema.safeParse(req.params.lessonId);
  const commentId = lessonIdSchema.safeParse(req.params.commentId);
  const input = translationSchema.safeParse(req.body ?? {});
  if (!lessonId.success || !commentId.success || !input.success) return void res.status(400).json({ success: false, message: "Choose a valid target language." });
  try {
    res.json({ success: true, data: await getCommentTranslation(req.userId, lessonId.data, commentId.data, input.data.targetLanguage) });
  } catch (error) { sendError(res, error, "Unable to translate comment."); }
}

export async function getReportQueue(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  const filter = moderationFilterSchema.safeParse(req.query ?? {});
  if (!filter.success) return void res.status(400).json({ success: false, message: "Choose a valid lesson or course moderation scope." });
  try { res.json({ success: true, data: await listCommentReports(req.userId, filter.data) }); }
  catch (error) { sendError(res, error, "Unable to retrieve report queue."); }
}

export async function reviewReport(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  const id = lessonIdSchema.safeParse(req.params.reportId);
  const input = reportReviewSchema.safeParse(req.body);
  if (!id.success || !input.success) {
    const customMsg = !input.success && input.error.issues.some((issue) => issue.path.includes("removeComment"))
      ? "Cannot remove a comment when dismissing a report."
      : "Choose RESOLVED or DISMISSED.";
    return void res.status(400).json({ success: false, message: customMsg });
  }
  try { res.json({ success: true, data: await reviewCommentReport(req.userId, id.data, input.data.status, input.data.removeComment) }); }
  catch (error) { sendError(res, error, "Unable to review report."); }
}

const historyPaginationSchema = z.object({
  cursor: z.string().trim().optional(),
  limit: z.coerce.number().int().min(1).max(50).optional().default(20),
});

export async function getCommentRevisionHistory(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  const id = lessonIdSchema.safeParse(req.params.commentId);
  if (!id.success) return void res.status(400).json({ success: false, message: "A valid comment ID is required." });
  const query = historyPaginationSchema.safeParse(req.query ?? {});
  if (!query.success) {
    return void res.status(400).json({ success: false, message: "Invalid pagination options." });
  }
  try {
    res.json({
      success: true,
      data: await getCommentHistory(req.userId, id.data, {
        cursor: query.data.cursor,
        limit: query.data.limit,
      }),
    });
  } catch (error) {
    sendError(res, error, "Unable to retrieve comment history.");
  }
}

const mentionQuerySchema = z.object({
  q: z.string().trim().max(80).optional().default(""),
  limit: z.coerce.number().int().min(1).max(20).optional().default(10),
});

export async function getMentionSuggestions(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) {
    res.status(401).json({ success: false, message: "Authentication required." });
    return;
  }
  const lessonId = lessonIdSchema.safeParse(req.params.lessonId);
  if (!lessonId.success) {
    res.status(400).json({ success: false, message: "A valid lesson ID is required." });
    return;
  }
  const query = mentionQuerySchema.safeParse(req.query);
  if (!query.success) {
    res.status(400).json({
      success: false,
      message: query.error.issues[0]?.message ?? "Invalid query parameters.",
    });
    return;
  }
  try {
    const suggestions = await suggestMentionUsers(req.userId, lessonId.data, query.data.q, query.data.limit);
    res.json({ success: true, data: suggestions });
  } catch (error) {
    sendError(res, error, "Unable to retrieve mention suggestions.");
  }
}
