import type { Response } from "express";
import type { AuthenticatedRequest } from "../middleware/auth.js";
import { listMentionNotifications } from "../services/notification.service.js";

export async function getMyMentionNotifications(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  try {
    res.json({ success: true, data: await listMentionNotifications(req.userId) });
  } catch (error) {
    console.error("Mention notification lookup failed:", error);
    res.status(500).json({ success: false, message: "Unable to retrieve notifications." });
  }
}
