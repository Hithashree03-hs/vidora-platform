import { Router } from "express";
import { requireAdmin, requireAuth } from "../middleware/auth.js";
import {
  attachMedia,
  configureSubtitles,
  detachMedia,
  getCourseAudit,
  getMediaStatus,
} from "../controllers/video-management.controller.js";

const router = Router();

router.get("/lessons/:lessonId/status", requireAuth, requireAdmin, getMediaStatus);
router.post("/lessons/:lessonId/media", requireAuth, requireAdmin, attachMedia);
router.put("/lessons/:lessonId/subtitles", requireAuth, requireAdmin, configureSubtitles);
router.delete("/lessons/:lessonId/media", requireAuth, requireAdmin, detachMedia);
router.get("/courses/:courseId/audit", requireAuth, requireAdmin, getCourseAudit);

export default router;
