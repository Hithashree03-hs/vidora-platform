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

export const billingReceiptRateLimiter = createRateLimiter({
  windowMs: 60 * 60_000,
  limit: 3,
  key: (req) => `billing-receipt:${(req as AuthenticatedRequest).userId ?? req.ip}`,
  message: "Too many receipt requests. Try again in an hour.",
});
