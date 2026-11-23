import { Router } from "express";
import {
  forgotPassword,
  getCurrentUser,
  login,
  logout,
  register,
  resetPassword,
  verifyLogin,
  verifyResetOtp,
} from "../controllers/auth.controller.js";
import {
  authRateLimiter,
  forgotPasswordRateLimiter,
  passwordResetVerifyRateLimiter,
} from "../middleware/rateLimiter.js";
import { requireAuth } from "../middleware/auth.js";

const router = Router();

router.post("/register", authRateLimiter, register);
router.post("/login", authRateLimiter, login);
router.post("/verify-otp", authRateLimiter, verifyLogin);
router.post("/forgot-password", forgotPasswordRateLimiter, forgotPassword);
router.post("/verify-reset-otp", passwordResetVerifyRateLimiter, verifyResetOtp);
router.post("/reset-password", authRateLimiter, resetPassword);
router.get("/me", requireAuth, getCurrentUser);
router.post("/logout", requireAuth, logout);

export default router;
