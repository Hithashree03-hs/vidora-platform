import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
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
import jwt from "jsonwebtoken";
import bcrypt from "bcryptjs";

const databasePreparation = await prepareDisposablePostgresSuite({
  disposableMarker: "VIDORA_SESSION_MANAGEMENT_TEST_DB_DISPOSABLE",
  databaseNamePrefix: "vidora_session_management_it_",
  suiteLabel: "session-management",
  dataDirectoryLabel: "session-management-it",
});

if (databasePreparation.state === "skipped") {
  describe.skip(`Session management (${databasePreparation.reason})`, () => {
    it.skip("requires an explicitly opted-in disposable PostgreSQL database", () => {});
  });
} else {
  const prisma = databasePreparation.prisma;
  const [{ default: app }, authService] = await Promise.all([
    import("../src/app.js"),
    import("../src/services/auth.service.js"),
  ]);
  const {
    cleanupExpiredSessions,
    createUserSession,
    listUserSessions,
    loginUser,
    registerUser,
    revokeTrustedDevice,
    terminateCurrentSession,
    terminateOtherSessions,
    terminateSession,
    verifyLoginOtp,
  } = authService;

const testSuffix = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
const testUserIds: string[] = [];

let counter = 0;
function uniqueEmail(prefix: string) {
  counter += 1;
  return `${prefix}_${counter}_${testSuffix}@example.test`.slice(0, 50);
}

describe("Task 2 Phase 3: Active Session Management and Immediate Revocation", () => {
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

  afterAll(async () => {
    await prisma.$disconnect();
  });

  async function createTestUser(emailPrefix = "session_user") {
    const email = uniqueEmail(emailPrefix);
    const password = "Password123!";
    const passwordHash = await bcrypt.hash(password, 12);
    const user = await prisma.user.create({
      data: {
        name: "Session Test User",
        username: `user_${counter}_${testSuffix.slice(0, 8)}`,
        email,
        passwordHash,
      },
    });
    testUserIds.push(user.id);
    return { user, password, email };
  }

  // =========================================================================
  // 1. Session Creation in Authentication Flows
  // =========================================================================
  describe("1. Session Creation in Authentication Flows", () => {
    it("createUserSession creates a database session and returns a signed token with sid claim", async () => {
      const { user } = await createTestUser("create_session");
      const metadata = {
        ipAddress: "192.168.1.100",
        userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0 Safari/537.36",
      };

      const { session, token } = await createUserSession(user.id, metadata);

      expect(session).toBeDefined();
      expect(session.id).toBeDefined();
      expect(session.userId).toBe(user.id);
      expect(session.browser).toBe("Chrome 120.0.0.0");
      expect(session.operatingSystem).toBe("Windows");
      expect(session.deviceType).toBe("Desktop");
      expect(session.revokedAt).toBeNull();
      expect(session.expiresAt.getTime()).toBeGreaterThan(Date.now());

      const payload = jwt.verify(token, process.env.JWT_SECRET!) as Record<string, unknown>;
      expect(payload.sub).toBe(user.id);
      expect(payload.sid).toBe(session.id);
    });

    it("OTP-verified login creates a session in database and embeds sid in the token", async () => {
      const { user, password, email } = await createTestUser("otp_session");
      const metadata = {
        ipAddress: "127.0.0.1",
        userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) Safari/604.1",
      };

      // 1. Request login to generate challenge
      const loginResult = await loginUser({ email, password }, metadata);
      expect(loginResult.verificationRequired).toBe(true);
      expect(loginResult.challengeId).toBeDefined();

      // Retrieve the generated challenge
      const challenge = await prisma.loginChallenge.findUniqueOrThrow({
        where: { id: loginResult.challengeId },
      });

      // Find the code from emailMock calls
      const calls = emailMock.sendLoginOtp.mock.calls;
      const lastCall = calls[calls.length - 1];
      const code = lastCall[2];

      // 2. Verify OTP
      const verifyResult = await verifyLoginOtp({
        challengeId: challenge.id,
        code,
        trustDevice: false,
      }, metadata);

      expect(verifyResult.token).toBeDefined();

      const decoded = jwt.verify(verifyResult.token, process.env.JWT_SECRET!) as Record<string, unknown>;
      expect(decoded.sid).toBeDefined();

      const dbSession = await prisma.session.findUnique({
        where: { id: decoded.sid as string },
      });
      expect(dbSession).not.toBeNull();
      expect(dbSession?.userId).toBe(user.id);
      expect(dbSession?.deviceType).toBe("Mobile");
    });

    it("trusted-device login directly creates a session without OTP", async () => {
      const { user, password, email } = await createTestUser("trusted_session");
      const metadata = {
        ipAddress: "127.0.0.1",
        userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/119.0.0.0 Safari/537.36",
      };

      // Seed a trusted device
      const crypto = await import("node:crypto");
      const deviceHash = crypto.createHash("sha256")
        .update(`${metadata.userAgent}|${metadata.ipAddress}`)
        .digest("hex");

      const trustedDevice = await prisma.trustedDevice.create({
        data: {
          userId: user.id,
          deviceHash,
          ipAddress: metadata.ipAddress,
          browser: "Chrome 119.0.0.0",
          operatingSystem: "macOS",
          deviceType: "Desktop",
          trustedUntil: new Date(Date.now() + 30 * 86_400_000),
        },
      });

      const loginResult = await loginUser({ email, password }, metadata);
      expect(loginResult.verificationRequired).toBe(false);
      expect(loginResult.token).toBeDefined();

      const decoded = jwt.verify(loginResult.token!, process.env.JWT_SECRET!) as Record<string, unknown>;
      expect(decoded.sid).toBeDefined();

      const session = await prisma.session.findUnique({
        where: { id: decoded.sid as string },
      });
      expect(session).not.toBeNull();
      expect(session?.operatingSystem).toBe("macOS");

      await revokeTrustedDevice(user.id, trustedDevice.id);
      const loginAfterRevocation = await loginUser({ email, password }, metadata);
      expect(loginAfterRevocation.verificationRequired).toBe(true);
      expect(loginAfterRevocation.challengeId).toBeDefined();
      expect(await prisma.session.findUnique({ where: { id: decoded.sid as string } })).not.toBeNull();
    });
  });

  // =========================================================================
  // 2. Active Session Listing & Current Session Flag
  // =========================================================================
  describe("2. Active Session Listing API (GET /api/v1/security/sessions)", () => {
    it("returns active sessions with correct metadata and identifies the current session", async () => {
      const { user } = await createTestUser("list_sessions");

      // Create session 1 (calling session)
      const { session: session1, token: token1 } = await createUserSession(user.id, {
        ipAddress: "127.0.0.1",
        userAgent: "Chrome on Windows",
      });

      // Create session 2 (another active session)
      const { session: session2 } = await createUserSession(user.id, {
        ipAddress: "192.168.1.50",
        userAgent: "Safari on iOS",
      });

      // Create session 3 (revoked session)
      await prisma.session.create({
        data: {
          userId: user.id,
          ipAddress: "10.0.0.1",
          userAgent: "Old session",
          expiresAt: new Date(Date.now() + 3600_000),
          revokedAt: new Date(),
        },
      });

      // Create session 4 (expired session)
      await prisma.session.create({
        data: {
          userId: user.id,
          ipAddress: "10.0.0.2",
          userAgent: "Expired session",
          expiresAt: new Date(Date.now() - 1000),
          revokedAt: null,
        },
      });

      const response = await request(app)
        .get("/api/v1/security/sessions")
        .set("Authorization", `Bearer ${token1}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);

      const sessions = response.body.data;
      expect(Array.isArray(sessions)).toBe(true);
      // Only active, unrevoked, unexpired sessions should be returned (session1 & session2)
      expect(sessions.length).toBe(2);

      const current = sessions.find((s: { id: string }) => s.id === session1.id);
      const other = sessions.find((s: { id: string }) => s.id === session2.id);

      expect(current).toBeDefined();
      expect(current.isCurrent).toBe(true);
      expect(current.createdAt).toBeDefined();
      expect(current.lastSeenAt).toBeDefined();
      expect(current.expiresAt).toBeDefined();

      expect(other).toBeDefined();
      expect(other.isCurrent).toBe(false);
    });
  });

  // =========================================================================
  // 3. Immediate Session Revocation
  // =========================================================================
  describe("3. Immediate Session Revocation", () => {
    it("revoking a session immediately invalidates its token for protected requests", async () => {
      const { user } = await createTestUser("revoke_single");
      const { session, token } = await createUserSession(user.id, {
        ipAddress: "127.0.0.1",
        userAgent: "Chrome on Windows",
      });

      // 1. Verify token works initially
      const initialRes = await request(app)
        .get("/api/v1/security/sessions")
        .set("Authorization", `Bearer ${token}`);
      expect(initialRes.status).toBe(200);

      // 2. Revoke the session via API
      const revokeRes = await request(app)
        .delete(`/api/v1/security/sessions/${session.id}`)
        .set("Authorization", `Bearer ${token}`);
      expect(revokeRes.status).toBe(200);
      expect(revokeRes.body.success).toBe(true);

      // 3. Attempt protected access immediately with the revoked session's token
      const accessAfterRevoke = await request(app)
        .get("/api/v1/security/sessions")
        .set("Authorization", `Bearer ${token}`);
      expect(accessAfterRevoke.status).toBe(401);
      expect(accessAfterRevoke.body.message).toMatch(/revoked/i);
    });

    it("rejects attempt to revoke another user's session with 403", async () => {
      const { user: userA } = await createTestUser("user_a");
      const { user: userB } = await createTestUser("user_b");

      const { token: tokenA } = await createUserSession(userA.id);
      const { session: sessionB } = await createUserSession(userB.id);

      const response = await request(app)
        .delete(`/api/v1/security/sessions/${sessionB.id}`)
        .set("Authorization", `Bearer ${tokenA}`);

      expect(response.status).toBe(403);
      expect(response.body.message).toMatch(/only revoke your own/i);
    });

    it("returns 404 when attempting to revoke a non-existent session ID", async () => {
      const { user } = await createTestUser("non_existent_session");
      const { token } = await createUserSession(user.id);

      const response = await request(app)
        .delete("/api/v1/security/sessions/cuidnonexistent123")
        .set("Authorization", `Bearer ${token}`);

      expect(response.status).toBe(404);
      expect(response.body.message).toMatch(/not found/i);
    });

    it("DELETE /api/v1/security/sessions/others revokes all other sessions while preserving current session", async () => {
      const { user } = await createTestUser("revoke_others");

      const { session: currentSession, token: currentToken } = await createUserSession(user.id, {
        userAgent: "Current Browser",
      });
      const { session: other1, token: otherToken1 } = await createUserSession(user.id, {
        userAgent: "Other Device 1",
      });
      const { session: other2, token: otherToken2 } = await createUserSession(user.id, {
        userAgent: "Other Device 2",
      });

      // Call revoke others
      const response = await request(app)
        .delete("/api/v1/security/sessions/others")
        .set("Authorization", `Bearer ${currentToken}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.data.count).toBe(2);

      // Verify other sessions are revoked
      const other1Res = await request(app)
        .get("/api/v1/security/sessions")
        .set("Authorization", `Bearer ${otherToken1}`);
      expect(other1Res.status).toBe(401);
      expect(other1Res.body.message).toMatch(/revoked/i);

      const other2Res = await request(app)
        .get("/api/v1/security/sessions")
        .set("Authorization", `Bearer ${otherToken2}`);
      expect(other2Res.status).toBe(401);
      expect(other2Res.body.message).toMatch(/revoked/i);

      // Verify current session remains active
      const currentRes = await request(app)
        .get("/api/v1/security/sessions")
        .set("Authorization", `Bearer ${currentToken}`);
      expect(currentRes.status).toBe(200);
      expect(currentRes.body.data.length).toBe(1);
      expect(currentRes.body.data[0].id).toBe(currentSession.id);
      expect(currentRes.body.data[0].isCurrent).toBe(true);
    });
  });

  // =========================================================================
  // 4. Session Expiration & Missing Session Rejection
  // =========================================================================
  describe("4. Expiration and Missing Session Rejection", () => {
    it("rejects token without sid claim with 401 (rejecting legacy tokens in production)", async () => {
      const { user } = await createTestUser("no_sid_user");

      // Generate a token WITHOUT a sid claim
      const legacyToken = jwt.sign(
        { sub: user.id },
        process.env.JWT_SECRET!,
        { expiresIn: "1h" },
      );

      const response = await request(app)
        .get("/api/v1/security/sessions")
        .set("Authorization", `Bearer ${legacyToken}`);

      expect(response.status).toBe(401);
      expect(response.body.message).toMatch(/invalid or expired/i);
    });

    it("rejects token belonging to an expired session with 401", async () => {
      const { user } = await createTestUser("expired_session");

      // Create a session that expired 1 second ago
      const expiredSession = await prisma.session.create({
        data: {
          userId: user.id,
          expiresAt: new Date(Date.now() - 1000),
          revokedAt: null,
        },
      });

      const token = jwt.sign(
        { sub: user.id, sid: expiredSession.id },
        process.env.JWT_SECRET!,
        { expiresIn: "1h" },
      );

      const response = await request(app)
        .get("/api/v1/security/sessions")
        .set("Authorization", `Bearer ${token}`);

      expect(response.status).toBe(401);
      expect(response.body.message).toMatch(/invalid or expired/i);
    });

    it("rejects token with a session ID that does not exist in the database with 401", async () => {
      const { user } = await createTestUser("missing_session");

      const token = jwt.sign(
        { sub: user.id, sid: "non_existent_session_id" },
        process.env.JWT_SECRET!,
        { expiresIn: "1h" },
      );

      const response = await request(app)
        .get("/api/v1/security/sessions")
        .set("Authorization", `Bearer ${token}`);

      expect(response.status).toBe(401);
      expect(response.body.message).toMatch(/invalid or expired/i);
    });

    it("rejects token if session belongs to a different user than sub claim with 401", async () => {
      const { user: userA } = await createTestUser("mismatch_a");
      const { user: userB } = await createTestUser("mismatch_b");

      const { session: sessionA } = await createUserSession(userA.id);

      // Token has userB as subject but sessionA belongs to userA
      const forgedToken = jwt.sign(
        { sub: userB.id, sid: sessionA.id },
        process.env.JWT_SECRET!,
        { expiresIn: "1h" },
      );

      const response = await request(app)
        .get("/api/v1/security/sessions")
        .set("Authorization", `Bearer ${forgedToken}`);

      expect(response.status).toBe(401);
      expect(response.body.message).toMatch(/invalid authentication token/i);
    });
  });

  // =========================================================================
  // 5. Logout Session Invalidation
  // =========================================================================
  describe("5. Logout Session Invalidation", () => {
    it("POST /api/v1/auth/logout invalidates the current session immediately", async () => {
      const { user } = await createTestUser("logout_user");
      const { session, token } = await createUserSession(user.id);

      // 1. Verify access works
      const beforeLogout = await request(app)
        .get("/api/v1/security/sessions")
        .set("Authorization", `Bearer ${token}`);
      expect(beforeLogout.status).toBe(200);

      // 2. Call logout endpoint
      const logoutRes = await request(app)
        .post("/api/v1/auth/logout")
        .set("Authorization", `Bearer ${token}`);
      expect(logoutRes.status).toBe(200);
      expect(logoutRes.body.success).toBe(true);

      // Verify in DB that session is marked revoked
      const dbSession = await prisma.session.findUnique({
        where: { id: session.id },
      });
      expect(dbSession?.revokedAt).not.toBeNull();

      // 3. Subsequent request with the token is rejected
      const afterLogout = await request(app)
        .get("/api/v1/security/sessions")
        .set("Authorization", `Bearer ${token}`);
      expect(afterLogout.status).toBe(401);
      expect(afterLogout.body.message).toMatch(/revoked/i);
    });
  });

  // =========================================================================
  // 6. Cleanup of Expired Sessions
  // =========================================================================
  describe("6. Expired Session Maintenance Cleanup", () => {
    it("cleanupExpiredSessions removes sessions older than retention threshold without deleting LoginRecords", async () => {
      const { user } = await createTestUser("cleanup_user");

      // Create an ancient expired session (> 30 days old)
      const ancientDate = new Date(Date.now() - 35 * 86_400_000);
      await prisma.session.create({
        data: {
          userId: user.id,
          expiresAt: ancientDate,
          revokedAt: null,
        },
      });

      // Create a LoginRecord for the user
      await prisma.loginRecord.create({
        data: {
          userId: user.id,
          event: "TRUSTED_DEVICE_LOGIN",
          successful: true,
          verified: true,
          createdAt: ancientDate,
        },
      });

      const { deletedCount } = await cleanupExpiredSessions();
      expect(deletedCount).toBeGreaterThanOrEqual(1);

      // Verify LoginRecord was NOT deleted
      const loginRecords = await prisma.loginRecord.findMany({
        where: { userId: user.id },
      });
      expect(loginRecords.length).toBeGreaterThanOrEqual(1);
    });
  });

  // =========================================================================
  // 7. Concurrent Sessions & Protected Module Compatibility
  // =========================================================================
  describe("7. Concurrent Sessions & Protected Module Compatibility", () => {
    it("handles concurrent session creations cleanly without conflicts", async () => {
      const { user } = await createTestUser("concurrent_user");

      const [s1, s2, s3] = await Promise.all([
        createUserSession(user.id, { userAgent: "Browser 1" }),
        createUserSession(user.id, { userAgent: "Browser 2" }),
        createUserSession(user.id, { userAgent: "Browser 3" }),
      ]);

      expect(s1.session.id).not.toBe(s2.session.id);
      expect(s2.session.id).not.toBe(s3.session.id);

      // All 3 tokens should be valid and active
      const [r1, r2, r3] = await Promise.all([
        request(app).get("/api/v1/security/sessions").set("Authorization", `Bearer ${s1.token}`),
        request(app).get("/api/v1/security/sessions").set("Authorization", `Bearer ${s2.token}`),
        request(app).get("/api/v1/security/sessions").set("Authorization", `Bearer ${s3.token}`),
      ]);

      expect(r1.status).toBe(200);
      expect(r2.status).toBe(200);
      expect(r3.status).toBe(200);
      expect(r1.body.data.length).toBe(3);
    });

    it("session validation remains compatible with subscriptions, downloads, and admin checks", async () => {
      const { user } = await createTestUser("module_compat");
      const { token } = await createUserSession(user.id);

      // 1. Subscription endpoint
      const subRes = await request(app)
        .get("/api/v1/subscriptions/me")
        .set("Authorization", `Bearer ${token}`);
      expect(subRes.status).toBe(200);
      expect(subRes.body.success).toBe(true);

      // 2. Download usage endpoint
      const dlRes = await request(app)
        .get("/api/v1/downloads/usage")
        .set("Authorization", `Bearer ${token}`);
      expect(dlRes.status).toBe(200);
      expect(dlRes.body.success).toBe(true);

      // 3. Admin protected endpoint (verifies requireAuth passes and requireAdmin rejects non-admin)
      const adminRes = await request(app)
        .get("/api/v1/videos/courses/nonexistent/audit")
        .set("Authorization", `Bearer ${token}`);
      expect(adminRes.status).toBe(403);
      expect(adminRes.body.message).toMatch(/administrator access required/i);
    });

    it("fails closed on database error during session lookup", async () => {
      const { user } = await createTestUser("db_err_user");
      const { session, token } = await createUserSession(user.id);

      // Spy on prisma.session.findUnique to simulate database failure
      const findUniqueSpy = vi.spyOn(prisma.session, "findUnique")
        .mockRejectedValueOnce(new Error("Database connection dropped"));

      const response = await request(app)
        .get("/api/v1/security/sessions")
        .set("Authorization", `Bearer ${token}`);

      expect(response.status).toBe(500);
      expect(response.body.success).toBe(false);
      expect(response.body.message).toMatch(/unable to verify session/i);

      findUniqueSpy.mockRestore();
    });
  });
});
}
