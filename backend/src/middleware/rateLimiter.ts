import type { NextFunction, Request, Response } from "express";
import type { AuthenticatedRequest } from "./auth.js";

type Entry = { count: number; resetAt: number };
const buckets = new Map<string, Entry>();

export function createRateLimiter(options: {
  windowMs: number;
  limit: number;
  key: (req: Request) => string;
  message: string;
  onAttempt?: (req: Request, count: number) => void;
}) {
  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    for (const [key, bucket] of buckets) if (bucket.resetAt <= now) buckets.delete(key);
    const key = options.key(req);
    const bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + options.windowMs });
      options.onAttempt?.(req, 1);
      next();
      return;
    }
    bucket.count += 1;
    options.onAttempt?.(req, bucket.count);
    res.setHeader("RateLimit-Limit", options.limit);
    res.setHeader("RateLimit-Remaining", Math.max(0, options.limit - bucket.count));
    res.setHeader("RateLimit-Reset", Math.ceil(bucket.resetAt / 1000));
    if (bucket.count > options.limit) {
      res.status(429).json({ success: false, message: options.message });
      return;
    }
    next();
  };
}

export const authRateLimiter = createRateLimiter({
  windowMs: 15 * 60_000,
  limit: 12,
  key: (req) => `auth:${req.ip}`,
  message: "Too many authentication attempts. Try again in 15 minutes.",
});

export const commentRateLimiter = createRateLimiter({
  windowMs: 60_000,
  limit: 12,
  key: (req) => {
    const authenticated = req as AuthenticatedRequest;
    return `comments:${authenticated.userId ?? req.ip}`;
  },
  message: "Too many comment attempts. Wait a minute before posting again.",
  onAttempt: (req, count) => {
    (req as AuthenticatedRequest & { commentCaptchaRequired?: boolean }).commentCaptchaRequired = count > 3;
  },
});

export const commentCaptchaChallengeRateLimiter = createRateLimiter({
  windowMs: 60_000,
  limit: 12,
  key: (req) => {
    const authenticated = req as AuthenticatedRequest;
    return `comment-captcha:${authenticated.userId ?? req.ip}`;
  },
  message: "Too many security checks requested. Wait a minute before trying again.",
});

export const billingReceiptRateLimiter = createRateLimiter({
  windowMs: 60 * 60_000,
  limit: 3,
  key: (req) => `billing-receipt:${(req as AuthenticatedRequest).userId ?? req.ip}`,
  message: "Too many receipt requests. Try again in an hour.",
});

export const passwordChangeRateLimiter = createRateLimiter({
  windowMs: 15 * 60_000,
  limit: 5,
  key: (req) => {
    const authenticated = req as AuthenticatedRequest;
    return `password-change:${authenticated.userId ?? req.ip}`;
  },
  message: "Too many password change attempts. Please wait 15 minutes before trying again.",
});

export const commentReactionRateLimiter = createRateLimiter({
  windowMs: 60_000,
  limit: 60,
  key: (req) => {
    const authenticated = req as AuthenticatedRequest;
    return `reaction:${authenticated.userId ?? req.ip}`;
  },
  message: "Too many reaction requests. Please wait a minute before reacting again.",
});

export const commentReportRateLimiter = createRateLimiter({
  windowMs: 60_000,
  limit: 10,
  key: (req) => {
    const authenticated = req as AuthenticatedRequest;
    return `report:${authenticated.userId ?? req.ip}`;
  },
  message: "Too many comment reports submitted. Please wait before submitting another report.",
});

export const callCreateRateLimiter = createRateLimiter({
  windowMs: 15 * 60_000,
  limit: 30,
  key: (req) => {
    const authenticated = req as AuthenticatedRequest;
    return `call-create:${authenticated.userId ?? req.ip}`;
  },
  message: "Too many meetings created. Please wait before creating another meeting.",
});

export const callControlRateLimiter = createRateLimiter({
  windowMs: 60_000,
  limit: 60,
  key: (req) => {
    const authenticated = req as AuthenticatedRequest;
    return `call-control:${authenticated.userId ?? req.ip}`;
  },
  message: "Too many call control requests. Please wait a moment.",
});

export const forgotPasswordRateLimiter = createRateLimiter({
  windowMs: 15 * 60_000,
  limit: 5,
  key: (req) => `forgot-password:${req.ip}`,
  message: "Too many password reset requests. Try again in 15 minutes.",
});

export const passwordResetVerifyRateLimiter = createRateLimiter({
  windowMs: 15 * 60_000,
  limit: 10,
  key: (req) => `reset-verify:${req.ip}`,
  message: "Too many verification attempts. Try again in 15 minutes.",
});
