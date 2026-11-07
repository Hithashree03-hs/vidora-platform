import { z } from "zod";
import type { Response } from "express";
import type { AuthenticatedRequest } from "../middleware/auth.js";
import { randomUUID } from "node:crypto";
import { getSafeCommentServerError } from "../services/safe-comment-error.js";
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
  setCommentReaction,
} from "../services/comment.service.js";

type CaptchaAwareRequest = AuthenticatedRequest & { commentCaptchaRequired?: boolean };

const lessonIdSchema = z.string().trim().min(1).max(100);
const languageSchema = z
  .string()
  .trim()
  .max(35)
  .regex(/^(und|[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*)$/, "Use a valid BCP 47 language tag.");
const createSchema = z.object({
  content: z.string().trim().min(1).max(2000).refine(
    (value) => !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u.test(value),
    "Comment contains unsupported control characters.",
  ),
  language: languageSchema.optional().default("und"),
  parentId: z.string().trim().min(1).max(100).optional(),
  captchaToken: z.string().trim().max(4096).optional(),
});
const moderationSchema = z.object({ status: z.enum(["APPROVED", "REJECTED"]) });
const editSchema = createSchema;
const reactionSchema = z.object({ type: z.enum(["LIKE", "DISLIKE"]) });
const reportSchema = z.object({
  reason: z.enum(["SPAM", "HARASSMENT", "OFFENSIVE", "OTHER"]),
  details: z.string().trim().max(500).optional(),
});
const translationSchema = z.object({ targetLanguage: languageSchema.refine((value) => value !== "und").optional() });
const reportReviewSchema = z.object({ status: z.enum(["RESOLVED", "DISMISSED"]), removeComment: z.boolean().optional().default(false) });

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
  try {
    const parsedSort = z.enum(["newest", "oldest", "mostLiked", "relevant"]).safeParse(req.query.sort ?? "newest");
    if (!parsedSort.success) {
      res.status(400).json({ success: false, message: "Choose newest, oldest, mostLiked, or relevant sorting." });
      return;
    }
    res.json({ success: true, data: await listLessonComments(req.userId, lessonId.data, parsedSort.data) });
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
    const comment = await createLessonComment(
      req.userId,
      lessonId.data,
      input.data.content,
      input.data.language,
      input.data.parentId,
      input.data.captchaToken,
      ...((req as CaptchaAwareRequest).commentCaptchaRequired === true ? [true] as const : []),
    );
    res.status(201).json({
      success: true,
      message: "Comment submitted for moderation.",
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
  try {
    res.json({ success: true, data: await listPendingComments(req.userId) });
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
    res.json({ success: true, message: "Comment updated and sent for review.", data: await editLessonComment(req.userId, id.data, input.data.content, input.data.language) });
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
  try { res.json({ success: true, data: await listCommentReports(req.userId) }); }
  catch (error) { sendError(res, error, "Unable to retrieve report queue."); }
}

export async function reviewReport(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  const id = lessonIdSchema.safeParse(req.params.reportId);
  const input = reportReviewSchema.safeParse(req.body);
  if (!id.success || !input.success) return void res.status(400).json({ success: false, message: "Choose RESOLVED or DISMISSED." });
  try { res.json({ success: true, data: await reviewCommentReport(req.userId, id.data, input.data.status, input.data.removeComment) }); }
  catch (error) { sendError(res, error, "Unable to review report."); }
}

export async function getCommentRevisionHistory(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  const id = lessonIdSchema.safeParse(req.params.commentId);
  if (!id.success) return void res.status(400).json({ success: false, message: "A valid comment ID is required." });
  try { res.json({ success: true, data: await getCommentHistory(req.userId, id.data) }); }
  catch (error) { sendError(res, error, "Unable to retrieve comment history."); }
}
