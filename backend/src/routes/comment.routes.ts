import { Router } from "express";
import { requireAdmin, requireAuth } from "../middleware/auth.js";
import { commentCaptchaChallengeRateLimiter, commentRateLimiter, commentReactionRateLimiter, commentReportRateLimiter } from "../middleware/rateLimiter.js";
import {
  getLessonComments,
  getModerationQueue,
  getReportQueue,
  getCommentRevisionHistory,
  editComment,
  postLessonComment,
  reactToComment,
  deleteReaction,
  reportComment,
  removeComment,
  reviewComment,
  reviewReport,
  translateComment,
  getMentionSuggestions,
  getCommentCaptchaChallenge,
  getCommentTranslationLanguages,
} from "../controllers/comment.controller.js";

const router = Router();

router.get("/captcha/challenge", requireAuth, commentCaptchaChallengeRateLimiter, getCommentCaptchaChallenge);
router.get("/languages", requireAuth, getCommentTranslationLanguages);
router.get("/moderation/pending", requireAuth, requireAdmin, getModerationQueue);
router.get("/:commentId/history", requireAuth, getCommentRevisionHistory);
router.get("/moderation/reports", requireAuth, requireAdmin, getReportQueue);
router.patch("/moderation/reports/:reportId", requireAuth, requireAdmin, reviewReport);
router.post("/lessons/:lessonId/:commentId/translate", requireAuth, translateComment);
router.patch("/:commentId/moderation", requireAuth, requireAdmin, reviewComment);
router.patch("/:commentId", requireAuth, editComment);
router.put("/:commentId/reaction", requireAuth, commentReactionRateLimiter, reactToComment);
router.delete("/:commentId/reaction", requireAuth, commentReactionRateLimiter, deleteReaction);
router.post("/:commentId/report", requireAuth, commentReportRateLimiter, reportComment);
router.get("/lessons/:lessonId/mentions/suggest", requireAuth, getMentionSuggestions);
router.get("/lessons/:lessonId", requireAuth, getLessonComments);
router.post("/lessons/:lessonId", requireAuth, commentRateLimiter, postLessonComment);
router.delete("/:commentId", requireAuth, removeComment);

export default router;
