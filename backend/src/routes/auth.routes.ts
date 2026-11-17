import { Router } from "express";
import { getCurrentUser, login, logout, register, verifyLogin } from "../controllers/auth.controller.js";
import { authRateLimiter } from "../middleware/rateLimiter.js";
import { requireAuth } from "../middleware/auth.js";

const router = Router();

router.post("/register", authRateLimiter, register);
router.post("/login", authRateLimiter, login);
router.post("/verify-otp", authRateLimiter, verifyLogin);
router.get("/me", requireAuth, getCurrentUser);
router.post("/logout", requireAuth, logout);

export default router;
