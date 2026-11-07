
import { Router } from "express";
import { requireAuth } from "../middleware/auth.js";
import {
  downloadLesson,
  getMyDownloadUsage,
  getMyDownloadHistory,
  streamAuthorizedDownload,
} from "../controllers/download.controller.js";

const router = Router();

router.get("/usage", requireAuth, getMyDownloadUsage);
router.get("/history", requireAuth, getMyDownloadHistory);
router.get("/file/:token", streamAuthorizedDownload);
router.post("/:lessonId", requireAuth, downloadLesson);

export default router;
