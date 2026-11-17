import { Router } from "express";
import {
  getMyMentionNotifications,
  getMyReplyNotifications,
  getUnreadCount,
  getUserNotifications,
  markAllAsRead,
  markOneAsRead,
} from "../controllers/notification.controller.js";
import { requireAuth } from "../middleware/auth.js";

const router = Router();

router.get("/unread-count", requireAuth, getUnreadCount);
router.patch("/read-all", requireAuth, markAllAsRead);
router.patch("/:notificationId/read", requireAuth, markOneAsRead);
router.get("/mentions", requireAuth, getMyMentionNotifications);
router.get("/replies", requireAuth, getMyReplyNotifications);
router.get("/", requireAuth, getUserNotifications);

export default router;
