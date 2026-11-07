
import { Router } from "express";
import { requireAuth } from "../middleware/auth.js";
import { getSecurityOverview, removeTrustedDevice, saveUserProfile, setLanguagePreference, setThemePreference } from "../controllers/security.controller.js";

const router = Router();

router.get("/account", requireAuth, getSecurityOverview);
router.delete("/devices/:deviceId", requireAuth, removeTrustedDevice);
router.patch("/theme", requireAuth, setThemePreference);
router.patch("/language", requireAuth, setLanguagePreference);
router.patch("/profile", requireAuth, saveUserProfile);

export default router;
