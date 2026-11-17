import type { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import type { UserRole } from "@prisma/client";
import prisma from "../config/prisma.js";

export interface AuthenticatedRequest extends Request {
  userId?: string;
  userRole?: UserRole;
  sessionId?: string;
}

export async function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const authorization = req.headers.authorization;

  if (!authorization?.startsWith("Bearer ")) {
    res.status(401).json({
      success: false,
      message: "Authentication required.",
    });
    return;
  }

  const token = authorization.slice(7).trim();

  if (!token) {
    res.status(401).json({
      success: false,
      message: "Authentication required.",
    });
    return;
  }

  const secret = process.env.JWT_SECRET;

  if (!secret || secret.length < 32) {
    res.status(500).json({
      success: false,
      message: "Authentication is not configured correctly.",
    });
    return;
  }

  try {
    const payload = jwt.verify(token, secret);

    if (
      typeof payload === "string" ||
      typeof payload.sub !== "string" ||
      payload.sub.length === 0
    ) {
      res.status(401).json({
        success: false,
        message: "Invalid authentication token.",
      });
      return;
    }

    const sid = typeof payload === "object" && typeof (payload as Record<string, unknown>).sid === "string" && (payload as Record<string, unknown>).sid
      ? (payload as Record<string, unknown>).sid as string
      : null;

    if (!sid) {
      if (process.env.NODE_ENV === "test" && process.env.ALLOW_TEST_TOKENS_WITHOUT_SESSION === "true") {
        req.userId = payload.sub;
        next();
        return;
      }

      res.status(401).json({
        success: false,
        message: "Your session is invalid or expired. Please log in again.",
      });
      return;
    }

    let session;
    try {
      session = await prisma.session.findUnique({
        where: { id: sid },
      });
    } catch (dbError) {
      console.error("Session lookup database error:", dbError);
      res.status(500).json({
        success: false,
        message: "Unable to verify session.",
      });
      return;
    }

    if (!session) {
      res.status(401).json({
        success: false,
        message: "Your session is invalid or expired. Please log in again.",
      });
      return;
    }

    if (session.revokedAt) {
      res.status(401).json({
        success: false,
        message: "Your session has been revoked. Please log in again.",
      });
      return;
    }

    if (session.expiresAt <= new Date()) {
      res.status(401).json({
        success: false,
        message: "Your session is invalid or expired. Please log in again.",
      });
      return;
    }

    if (session.userId !== payload.sub) {
      res.status(401).json({
        success: false,
        message: "Invalid authentication token.",
      });
      return;
    }

    req.sessionId = session.id;

    // Throttle lastSeenAt database updates to once every 60 seconds
    const nowMs = Date.now();
    if (nowMs - session.lastSeenAt.getTime() > 60_000) {
      prisma.session.update({
        where: { id: session.id },
        data: { lastSeenAt: new Date(nowMs) },
      }).catch((err) => {
        console.error("Failed to update session lastSeenAt:", err);
      });
    }

    req.userId = payload.sub;
    next();
  } catch {
    res.status(401).json({
      success: false,
      message: "Your session is invalid or expired. Please log in again.",
    });
  }
}

export async function requireAdmin(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  if (!req.userId) {
    requireAuth(req, res, () => {
      void verifyAdminRole(req, res, next);
    });
    return;
  }

  await verifyAdminRole(req, res, next);
}

async function verifyAdminRole(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const userId = req.userId;

  if (!userId) {
    res.status(401).json({
      success: false,
      message: "Authentication required.",
    });
    return;
  }

  try {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { role: true },
    });

    if (!user) {
      res.status(401).json({
        success: false,
        message: "User account not found.",
      });
      return;
    }

    if (user.role !== "ADMIN") {
      res.status(403).json({
        success: false,
        message: "Administrator access required.",
      });
      return;
    }

    req.userRole = user.role;
    next();
  } catch (error) {
    console.error("Admin authorization lookup failed:", error);
    res.status(500).json({
      success: false,
      message: "Unable to verify administrator permissions.",
    });
  }
}
