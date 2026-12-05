import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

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
import app from "../src/app.js";
import prisma from "../src/config/prisma.js";
import {
  changeUserPassword,
  createUserSession,
  loginUser,
} from "../src/services/auth.service.js";

const testSuffix = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
const testUserIds: string[] = [];

let counter = 0;
function uniqueEmail(prefix: string) {
  counter += 1;
  return `${prefix}_${counter}_${testSuffix}@example.test`.slice(0, 50);
}

describe("Task 2 Phase 4: Password Management and Security Hardening", () => {
  beforeAll(async () => {
    process.env.JWT_SECRET = "vidora_test_jwt_secret_min_32_characters_long_for_security";
  });

  afterAll(async () => {
    if (testUserIds.length > 0) {
      await prisma.session.deleteMany({ where: { userId: { in: testUserIds } } });
      await prisma.loginRecord.deleteMany({ where: { userId: { in: testUserIds } } });
      await prisma.loginChallenge.deleteMany({ where: { userId: { in: testUserIds } } });
      await prisma.trustedDevice.deleteMany({ where: { userId: { in: testUserIds } } });
      await prisma.user.deleteMany({ where: { id: { in: testUserIds } } });
    }
  });

  async function createTestUser(initialPassword = "OldPassword123!") {
    const email = uniqueEmail("pwd_test");
    const passwordHash = await bcrypt.hash(initialPassword, 12);
    const user = await prisma.user.create({
      data: {
        name: "Password Test User",
        username: `pwd_${counter}_${testSuffix.slice(0, 8)}`,
        email,
        passwordHash,
      },
    });
    testUserIds.push(user.id);
    return { user, email, initialPassword };
  }

  // =========================================================================
  // 1. Password Policy Validation
  // =========================================================================
  describe("1. Password Policy Validation", () => {
    it("rejects new password shorter than 12 characters", async () => {
      const { user, initialPassword } = await createTestUser();
      const { token } = await createUserSession(user.id);

      const res = await request(app)
        .patch("/api/v1/security/password")
        .set("Authorization", `Bearer ${token}`)
        .send({
          currentPassword: initialPassword,
          newPassword: "Short1!",
          confirmPassword: "Short1!",
        });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.message).toMatch(/at least 12 characters/i);
    });

    it("rejects new password missing uppercase letters", async () => {
      const { user, initialPassword } = await createTestUser();
      const { token } = await createUserSession(user.id);

      const res = await request(app)
        .patch("/api/v1/security/password")
        .set("Authorization", `Bearer ${token}`)
        .send({
          currentPassword: initialPassword,
          newPassword: "lowercase123!@#",
          confirmPassword: "lowercase123!@#",
        });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.message).toMatch(/uppercase letter/i);
    });

    it("rejects new password missing lowercase letters", async () => {
      const { user, initialPassword } = await createTestUser();
      const { token } = await createUserSession(user.id);

      const res = await request(app)
        .patch("/api/v1/security/password")
        .set("Authorization", `Bearer ${token}`)
        .send({
          currentPassword: initialPassword,
          newPassword: "UPPERCASE123!@#",
          confirmPassword: "UPPERCASE123!@#",
        });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.message).toMatch(/lowercase letter/i);
    });

    it("rejects new password missing numbers", async () => {
      const { user, initialPassword } = await createTestUser();
      const { token } = await createUserSession(user.id);

      const res = await request(app)
        .patch("/api/v1/security/password")
        .set("Authorization", `Bearer ${token}`)
        .send({
          currentPassword: initialPassword,
          newPassword: "NoNumbersHere!@#",
          confirmPassword: "NoNumbersHere!@#",
        });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.message).toMatch(/number/i);
    });

    it("rejects new password missing special characters", async () => {
      const { user, initialPassword } = await createTestUser();
      const { token } = await createUserSession(user.id);

      const res = await request(app)
        .patch("/api/v1/security/password")
        .set("Authorization", `Bearer ${token}`)
        .send({
          currentPassword: initialPassword,
          newPassword: "NoSpecialChars123",
          confirmPassword: "NoSpecialChars123",
        });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.message).toMatch(/special character/i);
    });

    it("rejects password mismatch between newPassword and confirmPassword", async () => {
      const { user, initialPassword } = await createTestUser();
      const { token } = await createUserSession(user.id);

      const res = await request(app)
        .patch("/api/v1/security/password")
        .set("Authorization", `Bearer ${token}`)
        .send({
          currentPassword: initialPassword,
          newPassword: "ValidNewPassword123!",
          confirmPassword: "DifferentPassword123!",
        });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.message).toMatch(/do not match/i);
    });
  });

  // =========================================================================
  // 2. Current Password Verification & Reuse Prevention
  // =========================================================================
  describe("2. Current Password Verification & Reuse Prevention", () => {
    it("rejects change when current password is incorrect and logs INVALID_CURRENT_PASSWORD", async () => {
      const { user } = await createTestUser("OldPassword123!");
      const { token } = await createUserSession(user.id);

      const res = await request(app)
        .patch("/api/v1/security/password")
        .set("Authorization", `Bearer ${token}`)
        .send({
          currentPassword: "WrongPassword999!",
          newPassword: "BrandNewPassword123!",
          confirmPassword: "BrandNewPassword123!",
        });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.message).toMatch(/current password you entered is incorrect/i);

      // Verify password was NOT changed in DB
      const dbUser = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
      const oldStillMatches = await bcrypt.compare("OldPassword123!", dbUser.passwordHash);
      expect(oldStillMatches).toBe(true);

      // Verify security event was recorded
      const eventRecord = await prisma.loginRecord.findFirst({
        where: { userId: user.id, event: "INVALID_CURRENT_PASSWORD" },
      });
      expect(eventRecord).not.toBeNull();
      expect(eventRecord?.successful).toBe(false);
    });

    it("rejects reusing the current password as the new password", async () => {
      const { user, initialPassword } = await createTestUser("IdenticalPassword123!");
      const { token } = await createUserSession(user.id);

      const res = await request(app)
        .patch("/api/v1/security/password")
        .set("Authorization", `Bearer ${token}`)
        .send({
          currentPassword: initialPassword,
          newPassword: initialPassword,
          confirmPassword: initialPassword,
        });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.message).toMatch(/cannot be the same as your current password/i);
    });
  });

  // =========================================================================
  // 3. Successful Password Change & Hashing
  // =========================================================================
  describe("3. Successful Password Change, Hashing & Authentication", () => {
    it("successfully changes password, hashes with 12 rounds, and logs PASSWORD_CHANGED", async () => {
      const { user, initialPassword, email } = await createTestUser("OldPassword123!");
      const { token } = await createUserSession(user.id);
      const newPassword = "SuperSecureNewPassword2026!";

      const res = await request(app)
        .patch("/api/v1/security/password")
        .set("Authorization", `Bearer ${token}`)
        .send({
          currentPassword: initialPassword,
          newPassword,
          confirmPassword: newPassword,
        });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.message).toMatch(/password changed successfully/i);

      // Verify new hash in DB
      const dbUser = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
      expect(dbUser.passwordHash).not.toBe(newPassword);
      expect(dbUser.passwordHash).not.toBe(user.passwordHash);
      // Verify bcrypt 12 rounds prefix ($2a$12$ or $2b$12$)
      expect(dbUser.passwordHash).toMatch(/^\$2[ab]\$12\$/);

      const newMatches = await bcrypt.compare(newPassword, dbUser.passwordHash);
      expect(newMatches).toBe(true);

      const oldMatches = await bcrypt.compare(initialPassword, dbUser.passwordHash);
      expect(oldMatches).toBe(false);

      // Verify old password fails login
      await expect(loginUser({ email, password: initialPassword })).rejects.toThrow("INVALID_CREDENTIALS");

      // Verify new password successfully initiates login challenge
      const loginRes = await loginUser(
        { email, password: newPassword },
        { ipAddress: "127.0.0.1", userAgent: "Vidora password-management integration test" },
      );
      expect(loginRes.verificationRequired).toBe(true);

      // Verify PASSWORD_CHANGED event recorded in LoginRecord
      const event = await prisma.loginRecord.findFirst({
        where: { userId: user.id, event: "PASSWORD_CHANGED" },
      });
      expect(event).not.toBeNull();
      expect(event?.successful).toBe(true);
    }, 20000);
  });

  // =========================================================================
  // 4. Session Revocation After Password Change
  // =========================================================================
  describe("4. Session Security After Password Change", () => {
    it("revokes all other active sessions while preserving the current active session", async () => {
      const { user, initialPassword } = await createTestUser("SessionPass123!");

      // Create current session (active caller)
      const { session: currentSession, token: currentToken } = await createUserSession(user.id, {
        userAgent: "Current Device",
      });

      // Create 2 other active sessions (e.g. mobile app, another laptop)
      const { session: otherSession1, token: otherToken1 } = await createUserSession(user.id, {
        userAgent: "Remote Mobile Device",
      });
      const { session: otherSession2, token: otherToken2 } = await createUserSession(user.id, {
        userAgent: "Remote Laptop",
      });

      // Verify all 3 can access protected endpoints initially
      const r1 = await request(app).get("/api/v1/security/sessions").set("Authorization", `Bearer ${currentToken}`);
      const r2 = await request(app).get("/api/v1/security/sessions").set("Authorization", `Bearer ${otherToken1}`);
      const r3 = await request(app).get("/api/v1/security/sessions").set("Authorization", `Bearer ${otherToken2}`);
      expect(r1.status).toBe(200);
      expect(r2.status).toBe(200);
      expect(r3.status).toBe(200);

      // Perform password change from current session
      const changeRes = await request(app)
        .patch("/api/v1/security/password")
        .set("Authorization", `Bearer ${currentToken}`)
        .send({
          currentPassword: initialPassword,
          newPassword: "NewSecretPassword2026!",
          confirmPassword: "NewSecretPassword2026!",
        });

      expect(changeRes.status).toBe(200);

      // Check current session: remains valid
      const currentAccess = await request(app)
        .get("/api/v1/security/sessions")
        .set("Authorization", `Bearer ${currentToken}`);
      expect(currentAccess.status).toBe(200);

      // Check other sessions: immediately revoked (HTTP 401)
      const other1Access = await request(app)
        .get("/api/v1/security/sessions")
        .set("Authorization", `Bearer ${otherToken1}`);
      expect(other1Access.status).toBe(401);
      expect(other1Access.body.message).toMatch(/revoked/i);

      const other2Access = await request(app)
        .get("/api/v1/security/sessions")
        .set("Authorization", `Bearer ${otherToken2}`);
      expect(other2Access.status).toBe(401);
      expect(other2Access.body.message).toMatch(/revoked/i);

      // Verify in DB that other sessions have revokedAt populated
      const dbOther1 = await prisma.session.findUnique({ where: { id: otherSession1.id } });
      const dbOther2 = await prisma.session.findUnique({ where: { id: otherSession2.id } });
      const dbCurrent = await prisma.session.findUnique({ where: { id: currentSession.id } });

      expect(dbOther1?.revokedAt).not.toBeNull();
      expect(dbOther2?.revokedAt).not.toBeNull();
      expect(dbCurrent?.revokedAt).toBeNull();
    });
  });

  // =========================================================================
  // 5. Authentication & Log Privacy
  // =========================================================================
  describe("5. Authentication & Log Privacy", () => {
    it("rejects unauthenticated password-change requests with 401", async () => {
      const res = await request(app)
        .patch("/api/v1/security/password")
        .send({
          currentPassword: "OldPassword123!",
          newPassword: "NewPassword123!",
          confirmPassword: "NewPassword123!",
        });

      expect(res.status).toBe(401);
      expect(res.body.message).toMatch(/authentication required/i);
    });

    it("never leaks raw passwords or hashes in API error responses", async () => {
      const { user, initialPassword } = await createTestUser();
      const { token } = await createUserSession(user.id);
      const secretAttempt = "SecretPlaintextPasswordNotForLogs!";

      const res = await request(app)
        .patch("/api/v1/security/password")
        .set("Authorization", `Bearer ${token}`)
        .send({
          currentPassword: "WrongPassword123!",
          newPassword: secretAttempt,
          confirmPassword: secretAttempt,
        });

      const responseString = JSON.stringify(res.body);
      expect(responseString).not.toContain(secretAttempt);
      expect(responseString).not.toContain(initialPassword);
      expect(responseString).not.toContain(user.passwordHash);
    });
  });
});
