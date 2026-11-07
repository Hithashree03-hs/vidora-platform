import { Router } from "express";
import { getMyMentionNotifications } from "../controllers/notification.controller.js";
import { requireAuth } from "../middleware/auth.js";

const router = Router();
router.get("/mentions", requireAuth, getMyMentionNotifications);

export default router;
