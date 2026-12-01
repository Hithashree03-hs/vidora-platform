import type { NextFunction, Request, Response } from "express";
import type { AuthenticatedRequest } from "./auth.js";
import { classifyProxyDiagnosticIp, normalizeIpAddress } from "../services/geolocation.service.js";

export function resolveRateLimitIp(req: Request): string | null {
  return normalizeIpAddress(req.ip);
}

type Entry = { count: number; resetAt: number };
const buckets = new Map<string, Entry>();

export function createRateLimiter(options: {
  windowMs: number;
  limit: number;
  key: (req: Request) => string | null;
  message: string;
  unavailableMessage?: string;
  onUnavailable?: (req: Request) => void;
  onAttempt?: (req: Request, count: number) => void;
}) {
  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    for (const [key, bucket] of buckets) if (bucket.resetAt <= now) buckets.delete(key);
    const key = options.key(req);
    if (!key) {
      options.onUnavailable?.(req);
      res.status(503).json({
        success: false,
        message: options.unavailableMessage ?? "Could not determine the network for secure authentication. Please try again.",
      });
      return;
    }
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
  key: (req) => {
    const ip = resolveRateLimitIp(req);
    return ip ? `auth:${ip}` : null;
  },
  message: "Too many authentication attempts. Try again in 15 minutes.",
  onUnavailable: (req) => {
    const rawXff = req.headers?.["x-forwarded-for"];
    const xffHeader = Array.isArray(rawXff) ? rawXff.join(",") : (rawXff ?? "");
    const xffCount = xffHeader.split(",").map((entry) => entry.trim()).filter(Boolean).length;
    console.warn("[auth] Rate limiter blocked request: client IP unavailable", {
      path: req.path,
      xffCount,
      socketClass: classifyProxyDiagnosticIp(req.socket?.remoteAddress),
      resolvedIpClass: classifyProxyDiagnosticIp(req.ip),
      cfHeaderClass: classifyProxyDiagnosticIp(req.get?.("cf-connecting-ip")),
    });
  },
});

export const commentRateLimiter = createRateLimiter({
  windowMs: 60_000,
  limit: 12,
  key: (req) => {
    const authenticated = req as AuthenticatedRequest;
    const identity = authenticated.userId ?? resolveRateLimitIp(req);
    return identity ? `comments:${identity}` : null;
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
    const identity = authenticated.userId ?? resolveRateLimitIp(req);
    return identity ? `comment-captcha:${identity}` : null;
  },
  message: "Too many security checks requested. Wait a minute before trying again.",
});

export const billingReceiptRateLimiter = createRateLimiter({
  windowMs: 60 * 60_000,
  limit: 3,
  key: (req) => {
    const identity = (req as AuthenticatedRequest).userId ?? resolveRateLimitIp(req);
    return identity ? `billing-receipt:${identity}` : null;
  },
  message: "Too many receipt requests. Try again in an hour.",
});

export const passwordChangeRateLimiter = createRateLimiter({
  windowMs: 15 * 60_000,
  limit: 5,
  key: (req) => {
    const authenticated = req as AuthenticatedRequest;
    const identity = authenticated.userId ?? resolveRateLimitIp(req);
    return identity ? `password-change:${identity}` : null;
  },
  message: "Too many password change attempts. Please wait 15 minutes before trying again.",
});

export const commentReactionRateLimiter = createRateLimiter({
  windowMs: 60_000,
  limit: 60,
  key: (req) => {
    const authenticated = req as AuthenticatedRequest;
    const identity = authenticated.userId ?? resolveRateLimitIp(req);
    return identity ? `reaction:${identity}` : null;
  },
  message: "Too many reaction requests. Please wait a minute before reacting again.",
});

export const commentReportRateLimiter = createRateLimiter({
  windowMs: 60_000,
  limit: 10,
  key: (req) => {
    const authenticated = req as AuthenticatedRequest;
    const identity = authenticated.userId ?? resolveRateLimitIp(req);
    return identity ? `report:${identity}` : null;
  },
  message: "Too many comment reports submitted. Please wait before submitting another report.",
});

export const callCreateRateLimiter = createRateLimiter({
  windowMs: 15 * 60_000,
  limit: 30,
  key: (req) => {
    const authenticated = req as AuthenticatedRequest;
    const identity = authenticated.userId ?? resolveRateLimitIp(req);
    return identity ? `call-create:${identity}` : null;
  },
  message: "Too many meetings created. Please wait before creating another meeting.",
});

export const callControlRateLimiter = createRateLimiter({
  windowMs: 60_000,
  limit: 60,
  key: (req) => {
    const authenticated = req as AuthenticatedRequest;
    const identity = authenticated.userId ?? resolveRateLimitIp(req);
    return identity ? `call-control:${identity}` : null;
  },
  message: "Too many call control requests. Please wait a moment.",
});

export const forgotPasswordRateLimiter = createRateLimiter({
  windowMs: 15 * 60_000,
  limit: 5,
  key: (req) => {
    const ip = resolveRateLimitIp(req);
    return ip ? `forgot-password:${ip}` : null;
  },
  message: "Too many password reset requests. Try again in 15 minutes.",
});

export const passwordResetVerifyRateLimiter = createRateLimiter({
  windowMs: 15 * 60_000,
  limit: 10,
  key: (req) => {
    const ip = resolveRateLimitIp(req);
    return ip ? `reset-verify:${ip}` : null;
  },
  message: "Too many verification attempts. Try again in 15 minutes.",
});
