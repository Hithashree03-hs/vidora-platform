
import { Router } from "express";
import { login, register, verifyLogin } from "../controllers/auth.controller.js";
import { authRateLimiter } from "../middleware/rateLimiter.js";

const router = Router();

router.post("/register", authRateLimiter, register);
router.post("/login", authRateLimiter, login);
router.post("/verify-otp", authRateLimiter, verifyLogin);

export default router;
