import { z, ZodError } from "zod";
import { isWellFormedBcp47Tag } from "../services/comment-language.js";
import { normalizeIpAddress } from "../services/geolocation.service.js";
import type { Response } from "express";
import type { AuthenticatedRequest } from "../middleware/auth.js";
import {
  getAccountSecurity,
  listUserSessions,
  revokeTrustedDevice,
  terminateOtherSessions,
  terminateSession,
  updatePreferredLanguage,
  updateThemePreference,
  changeUserPassword,
  updateUserProfile,
  updateCommentLocation,
} from "../services/auth.service.js";
import {
  listSecurityNotifications,
  markSecurityNotificationRead,
  markAllSecurityNotificationsRead,
} from "../services/security-notification.service.js";

export async function getActiveSessions(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  try {
    const sessions = await listUserSessions(req.userId, req.sessionId);
    res.json({ success: true, data: sessions });
  } catch (error) {
    console.error("Get active sessions error:", error);
    res.status(500).json({ success: false, message: "Unable to retrieve active sessions." });
  }
}

export async function revokeSession(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  const idParam = z.string().min(1).max(100).safeParse(req.params.id);
  if (!idParam.success) return void res.status(400).json({ success: false, message: "A valid session ID is required." });
  try {
    const result = await terminateSession(req.userId, idParam.data);
    res.json({ success: true, message: "Session revoked successfully.", data: result });
  } catch (error) {
    if (error instanceof Error && error.message === "SESSION_NOT_FOUND") {
      return void res.status(404).json({ success: false, message: "Session not found." });
    }
    if (error instanceof Error && error.message === "SESSION_FORBIDDEN") {
      return void res.status(403).json({ success: false, message: "You can only revoke your own sessions." });
    }
    console.error("Revoke session error:", error);
    res.status(500).json({ success: false, message: "Unable to revoke session." });
  }
}

export async function revokeOtherSessions(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  try {
    const result = await terminateOtherSessions(req.userId, req.sessionId);
    res.json({ success: true, message: "Other sessions revoked successfully.", data: result });
  } catch (error) {
    console.error("Revoke other sessions error:", error);
    res.status(500).json({ success: false, message: "Unable to revoke other sessions." });
  }
}

export async function getSecurityOverview(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  try { res.json({ success: true, data: await getAccountSecurity(req.userId) }); }
  catch (error) { console.error("Security history error:", error); res.status(500).json({ success: false, message: "Unable to retrieve security information." }); }
}

export async function removeTrustedDevice(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  const deviceId = z.string().min(1).max(100).safeParse(req.params.deviceId);
  if (!deviceId.success) return void res.status(400).json({ success: false, message: "A valid device ID is required." });
  try { res.json({ success: true, data: await revokeTrustedDevice(req.userId, deviceId.data) }); }
  catch (error) {
    if (error instanceof Error && error.message === "TRUSTED_DEVICE_NOT_FOUND") return void res.status(404).json({ success: false, message: "Trusted device not found." });
    console.error("Trusted device revoke error:", error); res.status(500).json({ success: false, message: "Unable to revoke trusted device." });
  }
}

export async function setThemePreference(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  const input = z.object({ theme: z.enum(["AUTO", "LIGHT", "DARK"]) }).safeParse(req.body);
  if (!input.success) return void res.status(400).json({ success: false, message: "Choose AUTO, LIGHT, or DARK." });
  try { res.json({ success: true, data: await updateThemePreference(req.userId, input.data.theme) }); }
  catch (error) { console.error("Theme preference error:", error); res.status(500).json({ success: false, message: "Unable to save theme preference." }); }
}

export async function setLanguagePreference(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  const language = z.string().trim().max(35).safeParse(req.body?.preferredLanguage);
  if (!language.success || !isWellFormedBcp47Tag(language.data) || language.data.toLowerCase() === "und") {
    return void res.status(400).json({ success: false, message: "Choose a valid preferred language tag." });
  }
  try { res.json({ success: true, data: await updatePreferredLanguage(req.userId, language.data) }); }
  catch (error) { console.error("Language preference error:", error); res.status(500).json({ success: false, message: "Unable to save language preference." }); }
}

export async function saveUserProfile(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  const input = z.object({
    name: z.string().trim().min(2).max(80),
    avatarUrl: z.union([z.string().url().max(1000), z.literal("")]).optional().default(""),
    location: z.string().trim().max(120).optional().default(""),
  }).safeParse(req.body);
  if (!input.success) return void res.status(400).json({ success: false, message: "Provide a valid name, image URL, and location." });
  if (input.data.avatarUrl && !["https:", "http:"].includes(new URL(input.data.avatarUrl).protocol)) {
    return void res.status(400).json({ success: false, message: "Profile image URL must use HTTP or HTTPS." });
  }
  try {
    res.json({ success: true, data: await updateUserProfile(req.userId, {
      name: input.data.name,
      avatarUrl: input.data.avatarUrl || null,
      location: input.data.location || null,
    }) });
  } catch (error) { console.error("Profile update error:", error); res.status(500).json({ success: false, message: "Unable to save profile." }); }
}

export async function saveCommentLocation(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  const input = z.string().trim().max(120).safeParse(req.body?.location);
  if (!input.success) return void res.status(400).json({ success: false, message: "Provide an approximate location of 120 characters or fewer." });
  try {
    const location = input.data || null;
    res.json({ success: true, data: await updateCommentLocation(req.userId, location) });
  } catch (error) {
    console.error("Comment location update error:", error);
    res.status(500).json({ success: false, message: "Unable to save comment location." });
  }
}


export async function changePassword(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) {
    return void res.status(401).json({ success: false, message: "Authentication required." });
  }

  try {
    await changeUserPassword(
      req.userId,
      req.body,
      {
        ipAddress: normalizeIpAddress(req.ip) ?? undefined,
        userAgent: req.get("user-agent"),
        deviceModel: req.get("sec-ch-ua-model"),
      },
      req.sessionId,
    );
    res.json({
      success: true,
      message: "Password changed successfully. All other active sessions have been signed out.",
    });
  } catch (error) {
    if (error instanceof ZodError) {
      const issue = error.issues[0];
      return void res.status(400).json({
        success: false,
        message: issue?.message || "Invalid password details provided.",
      });
    }

    if (error instanceof Error) {
      if (error.message === "INVALID_CURRENT_PASSWORD") {
        return void res.status(400).json({
          success: false,
          message: "The current password you entered is incorrect.",
        });
      }
      if (error.message === "CANNOT_REUSE_CURRENT_PASSWORD") {
        return void res.status(400).json({
          success: false,
          message: "New password cannot be the same as your current password.",
        });
      }
      if (error.message === "USER_NOT_FOUND") {
        return void res.status(404).json({
          success: false,
          message: "User account not found.",
        });
      }
    }

    console.error("Change password error:", error);
    res.status(500).json({ success: false, message: "Unable to change password." });
  }
}

export async function getSecurityNotifications(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  const page = typeof req.query.page === "string" ? parseInt(req.query.page, 10) : 1;
  const limit = typeof req.query.limit === "string" ? parseInt(req.query.limit, 10) : 10;
  const unreadOnly = req.query.unreadOnly === "true";

  try {
    const result = await listSecurityNotifications(req.userId, { page, limit, unreadOnly });
    res.json({ success: true, data: result });
  } catch (error) {
    console.error("List security notifications error:", error);
    res.status(500).json({ success: false, message: "Unable to retrieve security notifications." });
  }
}

export async function markNotificationRead(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  const idParam = z.string().min(1).max(100).safeParse(req.params.id);
  if (!idParam.success) return void res.status(400).json({ success: false, message: "A valid notification ID is required." });

  try {
    const result = await markSecurityNotificationRead(req.userId, idParam.data);
    res.json({ success: true, message: "Notification marked as read.", data: result });
  } catch (error) {
    if (error instanceof Error && error.message === "NOTIFICATION_NOT_FOUND") {
      return void res.status(404).json({ success: false, message: "Notification not found." });
    }
    console.error("Mark notification read error:", error);
    res.status(500).json({ success: false, message: "Unable to update notification." });
  }
}

export async function markAllNotificationsRead(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  try {
    const result = await markAllSecurityNotificationsRead(req.userId);
    res.json({ success: true, message: "All notifications marked as read.", data: result });
  } catch (error) {
    console.error("Mark all notifications read error:", error);
    res.status(500).json({ success: false, message: "Unable to update notifications." });
  }
}
