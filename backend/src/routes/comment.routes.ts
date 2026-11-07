import { Router } from "express";
import { requireAuth } from "../middleware/auth.js";
import { commentRateLimiter } from "../middleware/rateLimiter.js";
import {
  getLessonComments,
  getModerationQueue,
  getReportQueue,
  getCommentRevisionHistory,
  editComment,
  postLessonComment,
  reactToComment,
  reportComment,
  removeComment,
  reviewComment,
  reviewReport,
  translateComment,
} from "../controllers/comment.controller.js";

const router = Router();

router.get("/moderation/pending", requireAuth, getModerationQueue);
router.get("/:commentId/history", requireAuth, getCommentRevisionHistory);
router.get("/moderation/reports", requireAuth, getReportQueue);
router.patch("/moderation/reports/:reportId", requireAuth, reviewReport);
router.post("/lessons/:lessonId/:commentId/translate", requireAuth, translateComment);
router.patch("/:commentId/moderation", requireAuth, reviewComment);
router.patch("/:commentId", requireAuth, editComment);
router.put("/:commentId/reaction", requireAuth, reactToComment);
router.post("/:commentId/report", requireAuth, reportComment);
router.get("/lessons/:lessonId", requireAuth, getLessonComments);
router.post("/lessons/:lessonId", requireAuth, commentRateLimiter, postLessonComment);
router.delete("/:commentId", requireAuth, removeComment);

export default router;
