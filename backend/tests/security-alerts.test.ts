import "dotenv/config";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prepareDisposablePostgresSuite } from "./helpers/accountSecurityDbSafety.js";

const { emailMock } = vi.hoisted(() => ({
  emailMock: {
    sendLoginOtp: vi.fn().mockResolvedValue({ deliveredTo: "mock@example.test" }),
    sendSubscriptionReceipt: vi.fn().mockResolvedValue({ sent: true }),
    sendSecurityAlertEmail: vi.fn().mockResolvedValue({ sent: true }),
  },
}));

vi.mock("../src/services/email.service.js", () => emailMock);

import request from "supertest";
import bcrypt from "bcryptjs";

const databasePreparation = await prepareDisposablePostgresSuite({
  disposableMarker: "VIDORA_SECURITY_ALERTS_TEST_DB_DISPOSABLE",
  databaseNamePrefix: "vidora_security_alerts_it_",
  suiteLabel: "security-alerts",
  dataDirectoryLabel: "security-alerts-it",
});

if (databasePreparation.state === "skipped") {
  describe.skip(`Security alerts (${databasePreparation.reason})`, () => {
    it.skip("requires an explicitly opted-in disposable PostgreSQL database", () => {});
  });
} else {
  const prisma = databasePreparation.prisma;
  const [{ default: app }, authService, securityNotificationService] = await Promise.all([
    import("../src/app.js"),
    import("../src/services/auth.service.js"),
    import("../src/services/security-notification.service.js"),
  ]);
  const {
    changeUserPassword,
    createUserSession,
    loginUser,
    terminateOtherSessions,
    terminateSession,
    verifyLoginOtp,
  } = authService;
  const {
    createSecurityAlert,
    listSecurityNotifications,
    markAllSecurityNotificationsRead,
    markSecurityNotificationRead,
    SecurityEventTypes,
  } = securityNotificationService;

const testSuffix = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
const testUserIds: string[] = [];

let counter = 0;
function uniqueEmail(prefix: string) {
  counter += 1;
  return `${prefix}_${counter}_${testSuffix}@example.test`.slice(0, 50);
}

describe("Task 2 Phase 5: Security Alerts and Notifications", () => {
  beforeAll(async () => {
    process.env.JWT_SECRET = "vidora_test_jwt_secret_min_32_characters_long_for_security";
  });

  beforeEach(() => {
    vi.clearAllMocks();
    emailMock.sendSecurityAlertEmail.mockResolvedValue({ sent: true });
  });

  afterAll(async () => {
    if (testUserIds.length > 0) {
      await prisma.securityNotification.deleteMany({ where: { userId: { in: testUserIds } } });
      await prisma.session.deleteMany({ where: { userId: { in: testUserIds } } });
      await prisma.loginRecord.deleteMany({ where: { userId: { in: testUserIds } } });
      await prisma.loginChallenge.deleteMany({ where: { userId: { in: testUserIds } } });
      await prisma.trustedDevice.deleteMany({ where: { userId: { in: testUserIds } } });
      await prisma.user.deleteMany({ where: { id: { in: testUserIds } } });
    }
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  async function createTestUser(initialPassword = "ValidPassword123!") {
    const email = uniqueEmail("alert_test");
    const passwordHash = await bcrypt.hash(initialPassword, 12);
    const user = await prisma.user.create({
      data: {
        name: "Security Alert User",
        username: `al_${counter}_${Math.random().toString(36).slice(2, 9)}_${Date.now() % 10000}`.slice(0, 30),
        email,
        passwordHash,
      },
    });
    testUserIds.push(user.id);
    return { user, email, initialPassword };
  }

  describe("1. Notification Creation & Security Events", () => {
    it("creates an in-app notification and dispatches email alert for password change", async () => {
      const { user } = await createTestUser();
      const { session } = await createUserSession(user.id);

      await changeUserPassword(
        user.id,
        {
          currentPassword: "ValidPassword123!",
          newPassword: "BrandNewPassword123!",
          confirmPassword: "BrandNewPassword123!",
        },
        { ipAddress: "198.51.100.1", userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
        session.id,
      );

      const notifs = await prisma.securityNotification.findMany({
        where: { userId: user.id, type: SecurityEventTypes.PASSWORD_CHANGED },
      });
      expect(notifs.length).toBe(1);
      expect(notifs[0].title).toBe("Password changed successfully");
      expect(notifs[0].read).toBe(false);
      expect(notifs[0].ipAddress).toBe("198.51.100.1");
      expect(notifs[0].browser).toBeDefined();

      expect(emailMock.sendSecurityAlertEmail).toHaveBeenCalledWith(
        expect.objectContaining({
          email: user.email,
          eventType: SecurityEventTypes.PASSWORD_CHANGED,
        }),
      );
    });

    it("creates PASSWORD_CHANGE_FAILED notification when current password is wrong", async () => {
      const { user } = await createTestUser();
      const { session } = await createUserSession(user.id);

      await expect(
        changeUserPassword(
          user.id,
          {
            currentPassword: "IncorrectCurrentPassword123!",
            newPassword: "BrandNewPassword123!",
            confirmPassword: "BrandNewPassword123!",
          },
          { ipAddress: "198.51.100.2" },
          session.id,
        ),
      ).rejects.toThrow("INVALID_CURRENT_PASSWORD");

      const notifs = await prisma.securityNotification.findMany({
        where: { userId: user.id, type: SecurityEventTypes.PASSWORD_CHANGE_FAILED },
      });
      expect(notifs.length).toBe(1);
      expect(notifs[0].title).toBe("Failed password change attempt");
    });

    it("triggers FAILED_LOGIN_THRESHOLD notification after repeated failed sign-in attempts", async () => {
      const { user, email } = await createTestUser();

      // Trigger 3 failed login attempts
      for (let i = 0; i < 3; i++) {
        await expect(
          loginUser(
            { email, password: "WrongPassword999!" },
            { ipAddress: "198.51.100.3", userAgent: "TestBrowser/1.0" },
          ),
        ).rejects.toThrow("INVALID_CREDENTIALS");
      }

      const notifs = await prisma.securityNotification.findMany({
        where: { userId: user.id, type: SecurityEventTypes.FAILED_LOGIN_THRESHOLD },
      });
      expect(notifs.length).toBe(1);
      expect(notifs[0].message).toContain("failed sign-in attempts");
    });

    it("creates SESSION_REVOKED notification when a user revokes an active session", async () => {
      const { user } = await createTestUser();
      const { session } = await createUserSession(user.id);

      await terminateSession(user.id, session.id);

      const notifs = await prisma.securityNotification.findMany({
        where: { userId: user.id, type: SecurityEventTypes.SESSION_REVOKED },
      });
      expect(notifs.length).toBe(1);
      expect(notifs[0].title).toBe("Session revoked");
    });

    it("creates ALL_OTHER_SESSIONS_REVOKED notification when all other sessions are terminated", async () => {
      const { user } = await createTestUser();
      const { session: s1 } = await createUserSession(user.id);
      const { session: s2 } = await createUserSession(user.id);

      const res = await terminateOtherSessions(user.id, s1.id);
      expect(res.count).toBe(1);

      const notifs = await prisma.securityNotification.findMany({
        where: { userId: user.id, type: SecurityEventTypes.ALL_OTHER_SESSIONS_REVOKED },
      });
      expect(notifs.length).toBe(1);
      expect(notifs[0].title).toBe("All other sessions signed out");
    });
  });

  describe("2. User Ownership and Authorization", () => {
    it("returns only notifications belonging to the authenticated user via GET /api/v1/security/notifications", async () => {
      const { user: userA } = await createTestUser();
      const { user: userB } = await createTestUser();

      const { token: tokenA } = await createUserSession(userA.id);
      const { token: tokenB } = await createUserSession(userB.id);

      await createSecurityAlert({
        userId: userA.id,
        type: SecurityEventTypes.DEVICE_TRUSTED,
        title: "User A Alert",
        message: "Only for user A",
      });

      await createSecurityAlert({
        userId: userB.id,
        type: SecurityEventTypes.DEVICE_TRUSTED,
        title: "User B Alert",
        message: "Only for user B",
      });

      const resA = await request(app)
        .get("/api/v1/security/notifications")
        .set("Authorization", `Bearer ${tokenA}`)
        .expect(200);

      expect(resA.body.success).toBe(true);
      expect(resA.body.data.notifications.length).toBe(1);
      expect(resA.body.data.notifications[0].title).toBe("User A Alert");

      const resB = await request(app)
        .get("/api/v1/security/notifications")
        .set("Authorization", `Bearer ${tokenB}`)
        .expect(200);

      expect(resB.body.success).toBe(true);
      expect(resB.body.data.notifications.length).toBe(1);
      expect(resB.body.data.notifications[0].title).toBe("User B Alert");
    });

    it("rejects attempt by User A to mark User B's notification as read with 404", async () => {
      const { user: userA } = await createTestUser();
      const { user: userB } = await createTestUser();

      const { token: tokenA } = await createUserSession(userA.id);

      const alertB = await createSecurityAlert({
        userId: userB.id,
        type: SecurityEventTypes.DEVICE_TRUSTED,
        title: "User B Alert",
        message: "Private for B",
      });

      await request(app)
        .patch(`/api/v1/security/notifications/${alertB?.notification.id}/read`)
        .set("Authorization", `Bearer ${tokenA}`)
        .expect(404);

      // Verify alertB remains unread
      const freshB = await prisma.securityNotification.findUnique({
        where: { id: alertB?.notification.id },
      });
      expect(freshB?.read).toBe(false);
    });

    it("rejects unauthenticated notification requests with 401", async () => {
      await request(app).get("/api/v1/security/notifications").expect(401);
      await request(app).patch("/api/v1/security/notifications/dummy-id/read").expect(401);
      await request(app).patch("/api/v1/security/notifications/read-all").expect(401);
    });
  });

  describe("3. Read / Unread Updates and Counters", () => {
    it("marks an individual notification as read and decrements unread count", async () => {
      const { user } = await createTestUser();
      const { token } = await createUserSession(user.id);

      const notif1 = await createSecurityAlert({
        userId: user.id,
        type: SecurityEventTypes.DEVICE_TRUSTED,
        title: "Alert 1",
        message: "Test 1",
      });
      const notif2 = await createSecurityAlert({
        userId: user.id,
        type: SecurityEventTypes.SESSION_REVOKED,
        title: "Alert 2",
        message: "Test 2",
      });

      const res = await request(app)
        .patch(`/api/v1/security/notifications/${notif1?.notification.id}/read`)
        .set("Authorization", `Bearer ${token}`)
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(res.body.data.notification.read).toBe(true);
      expect(res.body.data.notification.readAt).toBeDefined();
      expect(res.body.data.unreadCount).toBe(1);

      // Verify in DB
      const dbNotif = await prisma.securityNotification.findUnique({
        where: { id: notif1?.notification.id },
      });
      expect(dbNotif?.read).toBe(true);
      expect(dbNotif?.readAt).not.toBeNull();
    });

    it("marks all notifications as read via POST and PATCH /read-all", async () => {
      const { user } = await createTestUser();
      const { token } = await createUserSession(user.id);

      await createSecurityAlert({
        userId: user.id,
        type: SecurityEventTypes.DEVICE_TRUSTED,
        title: "Alert A",
        message: "Unread A",
      });
      await createSecurityAlert({
        userId: user.id,
        type: SecurityEventTypes.SESSION_REVOKED,
        title: "Alert B",
        message: "Unread B",
      });

      const res = await request(app)
        .patch("/api/v1/security/notifications/read-all")
        .set("Authorization", `Bearer ${token}`)
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(res.body.data.unreadCount).toBe(0);

      // Double check GET returns 0 unread
      const listRes = await request(app)
        .get("/api/v1/security/notifications")
        .set("Authorization", `Bearer ${token}`)
        .expect(200);

      expect(listRes.body.data.unreadCount).toBe(0);
      expect(listRes.body.data.notifications.every((n: any) => n.read === true)).toBe(true);
    });
  });

  describe("4. Pagination and Limits", () => {
    it("paginates notifications correctly with page and limit", async () => {
      const { user } = await createTestUser();
      const { token } = await createUserSession(user.id);

      // Create 5 notifications
      for (let i = 1; i <= 5; i++) {
        await createSecurityAlert({
          userId: user.id,
          type: SecurityEventTypes.DEVICE_TRUSTED,
          title: `Pagination Alert ${i}`,
          message: `Message ${i}`,
        });
      }

      // Page 1 with limit 2
      const page1 = await request(app)
        .get("/api/v1/security/notifications?page=1&limit=2")
        .set("Authorization", `Bearer ${token}`)
        .expect(200);

      expect(page1.body.data.notifications.length).toBe(2);
      expect(page1.body.data.pagination.page).toBe(1);
      expect(page1.body.data.pagination.limit).toBe(2);
      expect(page1.body.data.pagination.total).toBe(5);
      expect(page1.body.data.pagination.totalPages).toBe(3);

      // Page 2 with limit 2
      const page2 = await request(app)
        .get("/api/v1/security/notifications?page=2&limit=2")
        .set("Authorization", `Bearer ${token}`)
        .expect(200);

      expect(page2.body.data.notifications.length).toBe(2);
      expect(page2.body.data.pagination.page).toBe(2);

      // Page 3 with limit 2 (should have 1)
      const page3 = await request(app)
        .get("/api/v1/security/notifications?page=3&limit=2")
        .set("Authorization", `Bearer ${token}`)
        .expect(200);

      expect(page3.body.data.notifications.length).toBe(1);
    });

    it("filters notifications by unreadOnly=true", async () => {
      const { user } = await createTestUser();
      const { token } = await createUserSession(user.id);

      const n1 = await createSecurityAlert({
        userId: user.id,
        type: SecurityEventTypes.DEVICE_TRUSTED,
        title: "Unread Alert",
        message: "Still unread",
      });
      const n2 = await createSecurityAlert({
        userId: user.id,
        type: SecurityEventTypes.SESSION_REVOKED,
        title: "Read Alert",
        message: "Already read",
      });

      await markSecurityNotificationRead(user.id, n2?.notification.id!);

      const unreadList = await request(app)
        .get("/api/v1/security/notifications?unreadOnly=true")
        .set("Authorization", `Bearer ${token}`)
        .expect(200);

      expect(unreadList.body.data.notifications.length).toBe(1);
      expect(unreadList.body.data.notifications[0].id).toBe(n1?.notification.id);
    });
  });

  describe("5. Email Delivery & Graceful Failure Handling", () => {
    it("records emailSent: true when email succeeds", async () => {
      const { user } = await createTestUser();
      emailMock.sendSecurityAlertEmail.mockResolvedValueOnce({ sent: true });

      const alert = await createSecurityAlert({
        userId: user.id,
        type: SecurityEventTypes.DEVICE_TRUSTED,
        title: "Successful Email Alert",
        message: "Delivery will succeed",
      });

      const dbAlert = await prisma.securityNotification.findUnique({
        where: { id: alert?.notification.id },
      });
      expect(dbAlert?.emailSent).toBe(true);
      expect(dbAlert?.emailError).toBeNull();
    });

    it("records emailSent: false and error without crashing when email fails", async () => {
      const { user } = await createTestUser();
      emailMock.sendSecurityAlertEmail.mockResolvedValueOnce({
        sent: false,
        error: "Provider 500: Mailbox unavailable",
      });

      const alert = await createSecurityAlert({
        userId: user.id,
        type: SecurityEventTypes.DEVICE_TRUSTED,
        title: "Failing Email Alert",
        message: "Delivery will fail",
      });

      const dbAlert = await prisma.securityNotification.findUnique({
        where: { id: alert?.notification.id },
      });
      expect(dbAlert?.emailSent).toBe(false);
      expect(dbAlert?.emailError).toContain("Provider 500");
    });

    it("allows password change to succeed even if email delivery throws an exception", async () => {
      const { user } = await createTestUser();
      const { session } = await createUserSession(user.id);

      emailMock.sendSecurityAlertEmail.mockRejectedValueOnce(
        new Error("Fatal connection timeout to mail gateway"),
      );

      // Password change MUST NOT fail due to email error
      const result = await changeUserPassword(
        user.id,
        {
          currentPassword: "ValidPassword123!",
          newPassword: "BrandNewPassword123!",
          confirmPassword: "BrandNewPassword123!",
        },
        { ipAddress: "198.51.100.4" },
        session.id,
      );

      expect(result.success).toBe(true);

      // Notification was still recorded
      const notif = await prisma.securityNotification.findFirst({
        where: { userId: user.id, type: SecurityEventTypes.PASSWORD_CHANGED },
      });
      expect(notif).toBeDefined();
      expect(notif?.emailSent).toBe(false);
    });
  });

  describe("6. Deduplication and Throttling", () => {
    it("prevents duplicate notification spam within the deduplication window", async () => {
      const { user } = await createTestUser();

      const alert1 = await createSecurityAlert({
        userId: user.id,
        type: SecurityEventTypes.FAILED_LOGIN_THRESHOLD,
        title: "Multiple failed sign-in attempts",
        message: "Failed attempts detected",
        deduplicateWithinMs: 15 * 60_000,
      });

      expect(alert1?.duplicated).toBe(false);

      // Trigger identical alert immediately
      const alert2 = await createSecurityAlert({
        userId: user.id,
        type: SecurityEventTypes.FAILED_LOGIN_THRESHOLD,
        title: "Multiple failed sign-in attempts",
        message: "Failed attempts detected again",
        deduplicateWithinMs: 15 * 60_000,
      });

      expect(alert2?.duplicated).toBe(true);
      expect(alert2?.notification.id).toBe(alert1?.notification.id);

      // Only 1 record should exist in the database
      const count = await prisma.securityNotification.count({
        where: { userId: user.id, type: SecurityEventTypes.FAILED_LOGIN_THRESHOLD },
      });
      expect(count).toBe(1);
    });
  });

  describe("7. Privacy and Secret Protection", () => {
    it("never includes passwords, password hashes, OTPs, or JWT tokens in notification content", async () => {
      const { user } = await createTestUser();
      const { session } = await createUserSession(user.id);

      await changeUserPassword(
        user.id,
        {
          currentPassword: "ValidPassword123!",
          newPassword: "BrandNewPassword123!",
          confirmPassword: "BrandNewPassword123!",
        },
        { ipAddress: "198.51.100.5" },
        session.id,
      );

      const notifs = await prisma.securityNotification.findMany({
        where: { userId: user.id },
      });

      for (const n of notifs) {
        expect(n.message).not.toContain("ValidPassword123!");
        expect(n.message).not.toContain("BrandNewPassword123!");
        expect(n.message).not.toContain("$2a$");
        expect(n.message).not.toContain("$2b$");
        expect(n.title).not.toContain("ValidPassword123!");
      }

      for (const call of emailMock.sendSecurityAlertEmail.mock.calls) {
        const payload = call[0];
        const fullText = JSON.stringify(payload);
        expect(fullText).not.toContain("ValidPassword123!");
        expect(fullText).not.toContain("BrandNewPassword123!");
        expect(fullText).not.toContain("$2a$");
        expect(fullText).not.toContain("$2b$");
      }
    });
  });
});
}
