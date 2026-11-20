import { Router } from "express";
import { requireAuth } from "../middleware/auth.js";
import { passwordChangeRateLimiter } from "../middleware/rateLimiter.js";
import {
  changePassword,
  getActiveSessions,
  getSecurityNotifications,
  getSecurityOverview,
  markAllNotificationsRead,
  markNotificationRead,
  removeTrustedDevice,
  revokeOtherSessions,
  revokeSession,
  saveUserProfile,
  saveCommentLocation,
  setLanguagePreference,
  setThemePreference,
} from "../controllers/security.controller.js";

const router = Router();

router.get("/account", requireAuth, getSecurityOverview);
router.get("/notifications", requireAuth, getSecurityNotifications);
router.patch("/notifications/read-all", requireAuth, markAllNotificationsRead);
router.post("/notifications/read-all", requireAuth, markAllNotificationsRead);
router.patch("/notifications/:id/read", requireAuth, markNotificationRead);
router.get("/sessions", requireAuth, getActiveSessions);
router.delete("/sessions/others", requireAuth, revokeOtherSessions);
router.delete("/sessions/:id", requireAuth, revokeSession);
router.delete("/devices/:deviceId", requireAuth, removeTrustedDevice);
router.patch("/password", requireAuth, passwordChangeRateLimiter, changePassword);
router.patch("/theme", requireAuth, setThemePreference);
router.patch("/language", requireAuth, setLanguagePreference);
router.patch("/profile", requireAuth, saveUserProfile);
router.patch("/profile/location", requireAuth, saveCommentLocation);

export default router;
