import { z } from "zod";
import type { Response } from "express";
import type { AuthenticatedRequest } from "../middleware/auth.js";
import { CommentAccessError } from "../services/comment.service.js";
import {
  getUnreadNotificationCount,
  listAllUserNotifications,
  listMentionNotifications,
  listReplyNotifications,
  listUserNotifications,
  markAllNotificationsAsRead,
  markNotificationAsRead,
} from "../services/notification.service.js";

const listNotificationsQuerySchema = z.object({
  cursor: z.string().trim().min(1).max(100).optional(),
  limit: z.coerce.number().int().min(1).max(50).optional().default(20),
  type: z.enum(["ALL", "MENTION", "REPLY"]).optional().default("ALL"),
});

const notificationIdSchema = z.string().trim().min(1).max(100);

export async function getUserNotifications(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  const parsed = listNotificationsQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    return void res.status(400).json({
      success: false,
      message: parsed.error.issues[0]?.message ?? "Invalid query parameters.",
    });
  }

  try {
    const result = await listUserNotifications(req.userId, {
      cursor: parsed.data.cursor,
      limit: parsed.data.limit,
      type: parsed.data.type,
    });
    res.json({
      success: true,
      data: result.items,
      nextCursor: result.nextCursor,
      hasMore: result.hasMore,
      totalUnread: result.totalUnread,
    });
  } catch (error) {
    console.error("Notifications lookup failed:", error);
    res.status(500).json({ success: false, message: "Unable to retrieve notifications." });
  }
}

export async function getUnreadCount(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  try {
    const count = await getUnreadNotificationCount(req.userId);
    res.json({
      success: true,
      count,
      data: { unreadCount: count },
    });
  } catch (error) {
    console.error("Unread notifications count failed:", error);
    res.status(500).json({ success: false, message: "Unable to retrieve unread notification count." });
  }
}

export async function markOneAsRead(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  const idParsed = notificationIdSchema.safeParse(req.params.notificationId);
  if (!idParsed.success) {
    return void res.status(400).json({ success: false, message: "A valid notification ID is required." });
  }

  try {
    const updated = await markNotificationAsRead(req.userId, idParsed.data);
    res.json({ success: true, message: "Notification marked as read.", data: updated });
  } catch (error) {
    if (error instanceof CommentAccessError) {
      return void res.status(error.statusCode).json({ success: false, message: error.message });
    }
    console.error("Mark notification read failed:", error);
    res.status(500).json({ success: false, message: "Unable to update notification." });
  }
}

export async function markAllAsRead(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  try {
    const result = await markAllNotificationsAsRead(req.userId);
    res.json({ success: true, message: "All notifications marked as read.", count: result.count });
  } catch (error) {
    console.error("Mark all notifications read failed:", error);
    res.status(500).json({ success: false, message: "Unable to mark all notifications as read." });
  }
}

export async function getMyMentionNotifications(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  try {
    res.json({ success: true, data: await listMentionNotifications(req.userId) });
  } catch (error) {
    console.error("Mention notification lookup failed:", error);
    res.status(500).json({ success: false, message: "Unable to retrieve notifications." });
  }
}

export async function getMyReplyNotifications(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  try {
    res.json({ success: true, data: await listReplyNotifications(req.userId) });
  } catch (error) {
    console.error("Reply notification lookup failed:", error);
    res.status(500).json({ success: false, message: "Unable to retrieve notifications." });
  }
}

export async function getAllNotifications(req: AuthenticatedRequest, res: Response) {
  return getUserNotifications(req, res);
}
