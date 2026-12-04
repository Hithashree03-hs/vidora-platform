import prisma from "../config/prisma.js";
import { sendSecurityAlertEmail } from "./email.service.js";
import { maskIpAddress } from "./geolocation.service.js";

export const SecurityEventTypes = {
  UNFAMILIAR_DEVICE_LOGIN: "UNFAMILIAR_DEVICE_LOGIN",
  NEW_LOCATION_LOGIN: "NEW_LOCATION_LOGIN",
  FAILED_LOGIN_THRESHOLD: "FAILED_LOGIN_THRESHOLD",
  PASSWORD_CHANGED: "PASSWORD_CHANGED",
  PASSWORD_CHANGE_FAILED: "PASSWORD_CHANGE_FAILED",
  DEVICE_TRUSTED: "DEVICE_TRUSTED",
  SESSION_REVOKED: "SESSION_REVOKED",
  ALL_OTHER_SESSIONS_REVOKED: "ALL_OTHER_SESSIONS_REVOKED",
} as const;

export type SecurityEventType = (typeof SecurityEventTypes)[keyof typeof SecurityEventTypes];

export type CreateSecurityAlertInput = {
  userId: string;
  type: SecurityEventType | string;
  title: string;
  message: string;
  ipAddress?: string | null;
  browser?: string | null;
  operatingSystem?: string | null;
  deviceType?: string | null;
  city?: string | null;
  state?: string | null;
  country?: string | null;
  deduplicateWithinMs?: number;
};

/**
 * Creates an in-app security notification and attempts to dispatch an email alert.
 * This function NEVER throws an error to the caller, ensuring that authentication,
 * password changes, and session revocations cannot be interrupted by notification delivery issues.
 */
export async function createSecurityAlert(input: CreateSecurityAlertInput) {
  try {
    if (input.deduplicateWithinMs && input.deduplicateWithinMs > 0) {
      const windowStart = new Date(Date.now() - input.deduplicateWithinMs);
      const existing = await prisma.securityNotification.findFirst({
        where: {
          userId: input.userId,
          type: input.type,
          createdAt: { gte: windowStart },
        },
      });
      if (existing) {
        return { notification: existing, duplicated: true };
      }
    }

    const notification = await prisma.securityNotification.create({
      data: {
        userId: input.userId,
        type: input.type,
        title: input.title,
        message: input.message,
        ipAddress: input.ipAddress || null,
        browser: input.browser || null,
        operatingSystem: input.operatingSystem || null,
        deviceType: input.deviceType || null,
        city: input.city || null,
        state: input.state || null,
        country: input.country || null,
      },
    });

    // Attempt email delivery without blocking or throwing
    try {
      const user = await prisma.user.findUnique({
        where: { id: input.userId },
        select: { email: true, name: true },
      });

      if (user?.email && typeof sendSecurityAlertEmail === "function") {
        const locationStr = [input.city, input.state, input.country].filter(Boolean).join(", ") || null;
        const deviceStr = [input.browser, input.operatingSystem, input.deviceType].filter(Boolean).join(" · ") || null;

        const emailResult = await sendSecurityAlertEmail({
          email: user.email,
          name: user.name,
          title: input.title,
          eventType: input.type,
          timestamp: notification.createdAt,
          ipAddress: input.ipAddress,
          location: locationStr,
          deviceInfo: deviceStr,
          details: input.message,
        });

        if (emailResult.sent) {
          await prisma.securityNotification.update({
            where: { id: notification.id },
            data: { emailSent: true },
          }).catch(() => {});
        } else if ("error" in emailResult && emailResult.error) {
          await prisma.securityNotification.update({
            where: { id: notification.id },
            data: { emailSent: false, emailError: emailResult.error },
          }).catch(() => {});
        }
      }
    } catch (emailError) {
      console.error("Failed to send security alert email:", emailError);
      await prisma.securityNotification.update({
        where: { id: notification.id },
        data: { emailSent: false, emailError: String(emailError) },
      }).catch(() => {});
    }

    return { notification, duplicated: false };
  } catch (error) {
    console.error("Failed to create security alert notification:", error);
    return null;
  }
}

export type ListNotificationsOptions = {
  page?: number;
  limit?: number;
  unreadOnly?: boolean;
};

export async function listSecurityNotifications(userId: string, options: ListNotificationsOptions = {}) {
  const page = Math.max(1, Number(options.page) || 1);
  const limit = Math.min(50, Math.max(1, Number(options.limit) || 10));
  const skip = (page - 1) * limit;

  const where = {
    userId,
    ...(options.unreadOnly ? { read: false } : {}),
  };

  const [notifications, total, unreadCount] = await Promise.all([
    prisma.securityNotification.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip,
      take: limit,
    }),
    prisma.securityNotification.count({ where }),
    prisma.securityNotification.count({ where: { userId, read: false } }),
  ]);

  return {
    notifications: notifications.map((notification) => ({
      ...notification,
      ipAddress: maskIpAddress(notification.ipAddress),
    })),
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    },
    unreadCount,
  };
}

export async function markSecurityNotificationRead(userId: string, notificationId: string) {
  const notification = await prisma.securityNotification.findUnique({
    where: { id: notificationId },
  });

  if (!notification || notification.userId !== userId) {
    throw new Error("NOTIFICATION_NOT_FOUND");
  }

  const updated = await prisma.securityNotification.update({
    where: { id: notificationId },
    data: { read: true, readAt: new Date() },
  });

  const unreadCount = await prisma.securityNotification.count({
    where: { userId, read: false },
  });

  return { notification: updated, unreadCount };
}

export async function markAllSecurityNotificationsRead(userId: string) {
  const result = await prisma.securityNotification.updateMany({
    where: { userId, read: false },
    data: { read: true, readAt: new Date() },
  });

  return { updatedCount: result.count, unreadCount: 0 };
}
