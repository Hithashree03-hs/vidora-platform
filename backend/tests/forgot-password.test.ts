import crypto from "crypto";
import bcrypt from "bcryptjs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";

const TEST_SECRET = "test-secret-for-forgot-password-recovery-tests-32chars";
const OLD_PASSWORD = "OldPassword123!Secure";
const NEW_PASSWORD = "NewPassword123!Secure";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    user: {
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    loginChallenge: {
      create: vi.fn(),
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      delete: vi.fn(),
    },
    loginRecord: {
      count: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
    },
    session: {
      updateMany: vi.fn(),
      create: vi.fn(),
      findUnique: vi.fn(),
    },
    trustedDevice: {
      findFirst: vi.fn(),
      upsert: vi.fn(),
      update: vi.fn(),
    },
    securityNotification: {
      findFirst: vi.fn(),
      create: vi.fn(),
    },
    $transaction: vi.fn(),
  },
}));

const { sendPasswordResetOtpMock, sendLoginOtpMock } = vi.hoisted(() => ({
  sendPasswordResetOtpMock: vi.fn(),
  sendLoginOtpMock: vi.fn(),
}));

const { lookupIpLocationMock } = vi.hoisted(() => ({
  lookupIpLocationMock: vi.fn(),
}));

vi.mock("../src/config/prisma.js", () => ({ default: prismaMock }));
vi.mock("../src/services/email.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/services/email.service.js")>()),
  sendPasswordResetOtp: sendPasswordResetOtpMock,
  sendLoginOtp: sendLoginOtpMock,
}));
vi.mock("../src/services/geolocation.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/services/geolocation.service.js")>()),
  lookupIpLocation: lookupIpLocationMock,
}));

import {
  requestPasswordReset,
  verifyPasswordResetOtp,
  resetPasswordWithToken,
  loginUser,
} from "../src/services/auth.service.js";
import {
  forgotPassword,
  verifyResetOtp,
  resetPassword,
} from "../src/controllers/auth.controller.js";
import { OtpEmailDeliveryError } from "../src/services/email.service.js";

function makeResponse() {
  const res: {
    statusCode: number;
    body: any;
    status: (code: number) => any;
    json: (data: any) => any;
  } = {
    statusCode: 200,
    body: null,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(data: any) {
      this.body = data;
      return this;
    },
  };
  vi.spyOn(res, "status");
  vi.spyOn(res, "json");
  return res;
}

function computeOtpHash(code: string): string {
  return crypto.createHmac("sha256", TEST_SECRET).update(code).digest("hex");
}

describe("Forgot Password & OTP Recovery", () => {
  let oldPasswordHash: string;
  let newPasswordHash: string;

  beforeEach(async () => {
    vi.clearAllMocks();
    process.env.JWT_SECRET = TEST_SECRET;
    process.env.NODE_ENV = "test";
    delete process.env.DEV_OTP_ENABLED;

    sendPasswordResetOtpMock.mockResolvedValue(undefined);
    sendLoginOtpMock.mockResolvedValue(undefined);
    lookupIpLocationMock.mockResolvedValue({ city: "Austin", state: "TX", country: "United States" });

    oldPasswordHash = await bcrypt.hash(OLD_PASSWORD, 12);
    newPasswordHash = await bcrypt.hash(NEW_PASSWORD, 12);

    prismaMock.loginRecord.count.mockResolvedValue(0);
    prismaMock.loginRecord.findFirst.mockResolvedValue(null);
    prismaMock.loginRecord.create.mockResolvedValue({ id: "record-1" });
    prismaMock.loginChallenge.update.mockResolvedValue({ id: "challenge-1" });
    prismaMock.loginChallenge.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.loginChallenge.delete.mockResolvedValue({ id: "challenge-1" });
    prismaMock.session.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.securityNotification.findFirst.mockResolvedValue(null);
    prismaMock.securityNotification.create.mockResolvedValue({ id: "notif-1" });
    prismaMock.$transaction.mockImplementation(async (callback: (tx: any) => Promise<any>) => {
      return callback(prismaMock);
    });
  });

  // Requirement 1: Valid OTP request
  describe("1. Valid OTP Request", () => {
    it("generates and dispatches a 6-digit OTP for an existing registered user", async () => {
      prismaMock.user.findUnique.mockResolvedValue({
        id: "user-1",
        name: "Test User",
        email: "registered@example.test",
        passwordHash: oldPasswordHash,
      });
      prismaMock.loginChallenge.create.mockResolvedValue({
        id: "challenge-1",
        userId: "user-1",
      });

      const result = await requestPasswordReset(
        { email: "registered@example.test" },
        { ipAddress: "192.0.2.1", userAgent: "Mozilla/5.0" }
      );

      expect(result.sent).toBe(true);
      expect(result.message).toBe("If an account with that email exists, a verification code has been sent.");
      expect(result.email).toBe("registered@example.test");
      expect(result.resendCooldown).toBe(60);

      // Verifies OTP was passed to email delivery
      expect(sendPasswordResetOtpMock).toHaveBeenCalledWith(
        "registered@example.test",
        "Test User",
        expect.stringMatching(/^\d{6}$/)
      );

      // Verifies isolated reset challenge was stored
      expect(prismaMock.loginChallenge.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            userId: "user-1",
            deviceHash: expect.stringMatching(/^RESET_PASSWORD:/),
            codeHash: computeOtpHash((sendPasswordResetOtpMock.mock.calls[0] as [string, string, string])[2]),
            expiresAt: expect.any(Date),
          }),
        })
      );
      expect(result).not.toHaveProperty("code");
    });

    it("returns the exact same success message without calling email delivery for nonexistent users (anti-enumeration)", async () => {
      prismaMock.user.findUnique.mockResolvedValue(null);

      const result = await requestPasswordReset(
        { email: "nonexistent@example.test" },
        { ipAddress: "192.0.2.1" }
      );

      expect(result.sent).toBe(true);
      expect(result.message).toBe("If an account with that email exists, a verification code has been sent.");
      expect(sendPasswordResetOtpMock).not.toHaveBeenCalled();
      expect(prismaMock.loginChallenge.create).not.toHaveBeenCalled();
    });

    it("keeps account-level cooldown and request limits indistinguishable from unknown email addresses", async () => {
      prismaMock.user.findUnique.mockResolvedValue({ id: "user-1", name: "Test User", email: "registered@example.test" });
      prismaMock.loginRecord.count.mockResolvedValue(5);

      const limitedResult = await requestPasswordReset({ email: "registered@example.test" });
      prismaMock.user.findUnique.mockResolvedValue(null);
      const unknownResult = await requestPasswordReset({ email: "unknown@example.test" });

      expect(limitedResult.message).toBe(unknownResult.message);
      expect(limitedResult.resendCooldown).toBe(unknownResult.resendCooldown);
      expect(sendPasswordResetOtpMock).not.toHaveBeenCalled();
    });

    it("returns HTTP 200 via the forgotPassword controller endpoint", async () => {
      prismaMock.user.findUnique.mockResolvedValue({
        id: "user-1",
        name: "Test User",
        email: "registered@example.test",
        passwordHash: oldPasswordHash,
      });
      prismaMock.loginChallenge.create.mockResolvedValue({ id: "challenge-1", userId: "user-1" });

      const req = {
        body: { email: "registered@example.test" },
        ip: "192.0.2.1",
        get: vi.fn(),
      } as unknown as Request;
      const res = makeResponse();

      await forgotPassword(req, res as unknown as Response);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.body).toMatchObject({
        success: true,
        message: "If an account with that email exists, a verification code has been sent.",
        data: { email: "registered@example.test", resendCooldown: 60 },
      });
    });
  });

  // Requirement 2: Invalid email format
  describe("2. Invalid Email Format", () => {
    it("rejects invalid email formats with a validation error", async () => {
      await expect(
        requestPasswordReset({ email: "invalid-email-address" })
      ).rejects.toThrow();

      const req = {
        body: { email: "invalid-email-address" },
        ip: "192.0.2.1",
        get: vi.fn(),
      } as unknown as Request;
      const res = makeResponse();

      await forgotPassword(req, res as unknown as Response);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.body).toMatchObject({
        success: false,
        message: "Please provide a valid email address.",
      });
    });
  });

  // Requirement 3: OTP delivery failure
  describe("3. OTP Delivery Failure", () => {
    it("cleans up the pending challenge and returns the same generic response when email delivery fails", async () => {
      prismaMock.user.findUnique.mockResolvedValue({
        id: "user-1",
        name: "Test User",
        email: "registered@example.test",
        passwordHash: oldPasswordHash,
      });
      prismaMock.loginChallenge.create.mockResolvedValue({
        id: "challenge-failing",
        userId: "user-1",
      });

      const deliveryError = new OtpEmailDeliveryError("OTP_DELIVERY_FAILED", 503);
      sendPasswordResetOtpMock.mockRejectedValueOnce(deliveryError);

      const serviceResult = await requestPasswordReset(
        { email: "registered@example.test" },
        { ipAddress: "192.0.2.1" },
      );
      expect(serviceResult.message).toBe("If an account with that email exists, a verification code has been sent.");

      // Pending challenge is deleted so an orphaned code is never left behind
      expect(prismaMock.loginChallenge.delete).toHaveBeenCalledWith({
        where: { id: "challenge-failing" },
      });

      // The public response does not disclose account existence or provider failure.
      sendPasswordResetOtpMock.mockRejectedValueOnce(deliveryError);
      const req = {
        body: { email: "registered@example.test" },
        ip: "192.0.2.1",
        get: vi.fn(),
      } as unknown as Request;
      const res = makeResponse();

      await forgotPassword(req, res as unknown as Response);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.body).toMatchObject({
        success: true,
        message: "If an account with that email exists, a verification code has been sent.",
      });
    });
  });

  // Requirement 4: Incorrect OTP
  describe("4. Incorrect OTP", () => {
    it("rejects incorrect OTP, increments challenge attempts, and returns HTTP 400", async () => {
      const validCode = "123456";
      const wrongCode = "654321";

      prismaMock.user.findUnique.mockResolvedValue({ id: "user-1" });
      prismaMock.loginChallenge.findFirst.mockResolvedValue({
        id: "challenge-1",
        userId: "user-1",
        codeHash: computeOtpHash(validCode),
        expiresAt: new Date(Date.now() + 10 * 60_000),
        verifiedAt: null,
        attempts: 1,
      });

      // Service call with wrong code
      await expect(
        verifyPasswordResetOtp({ email: "registered@example.test", code: wrongCode })
      ).rejects.toThrow("OTP_INVALID");

      expect(prismaMock.loginChallenge.updateMany).toHaveBeenCalledWith({
        where: expect.objectContaining({
          id: "challenge-1",
          verifiedAt: null,
          attempts: { lt: 5 },
        }),
        data: { attempts: { increment: 1 } },
      });

      // Controller call returns HTTP 400
      const req = {
        body: { email: "registered@example.test", code: wrongCode },
        ip: "192.0.2.1",
        get: vi.fn(),
      } as unknown as Request;
      const res = makeResponse();

      await verifyResetOtp(req, res as unknown as Response);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.body).toMatchObject({
        success: false,
        message: "The verification code is invalid or expired. Check it and try again, or request a new code.",
      });
    });
  });

  // Requirement 5: Expired OTP
  describe("5. Expired OTP", () => {
    it("rejects expired OTP challenge with HTTP 400", async () => {
      prismaMock.user.findUnique.mockResolvedValue({ id: "user-1" });
      prismaMock.loginChallenge.findFirst.mockResolvedValue({
        id: "challenge-expired",
        userId: "user-1",
        codeHash: computeOtpHash("123456"),
        expiresAt: new Date(Date.now() - 5_000), // in the past
        verifiedAt: null,
        attempts: 0,
      });

      await expect(
        verifyPasswordResetOtp({ email: "registered@example.test", code: "123456" })
      ).rejects.toThrow("OTP_EXPIRED");

      const req = {
        body: { email: "registered@example.test", code: "123456" },
        ip: "192.0.2.1",
        get: vi.fn(),
      } as unknown as Request;
      const res = makeResponse();

      await verifyResetOtp(req, res as unknown as Response);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.body).toMatchObject({
        success: false,
        message: "The verification code is invalid or expired. Check it and try again, or request a new code.",
      });
    });
  });

  // Requirement 6: Reused OTP
  describe("6. Reused OTP", () => {
    it("rejects verification if the OTP challenge was already verified", async () => {
      prismaMock.user.findUnique.mockResolvedValue({ id: "user-1" });
      prismaMock.loginChallenge.findFirst.mockResolvedValue({
        id: "challenge-reused",
        userId: "user-1",
        codeHash: computeOtpHash("123456"),
        expiresAt: new Date(Date.now() + 5 * 60_000),
        verifiedAt: new Date(Date.now() - 60_000), // already verified
        attempts: 0,
      });

      await expect(
        verifyPasswordResetOtp({ email: "registered@example.test", code: "123456" })
      ).rejects.toThrow("OTP_REUSED");

      const req = {
        body: { email: "registered@example.test", code: "123456" },
        ip: "192.0.2.1",
        get: vi.fn(),
      } as unknown as Request;
      const res = makeResponse();

      await verifyResetOtp(req, res as unknown as Response);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.body).toMatchObject({
        success: false,
        message: "The verification code is invalid or expired. Check it and try again, or request a new code.",
      });
    });

    it("rejects reset session reuse if the challenge has already been consumed", async () => {
      prismaMock.user.findUnique.mockResolvedValue({ id: "user-1" });
      prismaMock.loginChallenge.findFirst.mockResolvedValue({
        id: "challenge-1",
        userId: "user-1",
        codeHash: computeOtpHash("123456"),
        expiresAt: new Date(Date.now() + 5 * 60_000),
        verifiedAt: null,
        attempts: 0,
      });

      // Verify OTP to get a reset token
      const verifyResult = await verifyPasswordResetOtp({
        email: "registered@example.test",
        code: "123456",
      });
      const { resetToken } = verifyResult;

      // Simulate challenge already consumed by previous reset
      prismaMock.loginChallenge.findUnique.mockResolvedValue({
        id: "challenge-1",
        userId: "user-1",
        verifiedAt: new Date(),
        attempts: 5, // consumed marker
      });

      await expect(
        resetPasswordWithToken({
          resetToken,
          newPassword: NEW_PASSWORD,
          confirmPassword: NEW_PASSWORD,
        })
      ).rejects.toThrow("OTP_REUSED");

      const req = {
        body: { resetToken, newPassword: NEW_PASSWORD, confirmPassword: NEW_PASSWORD },
        ip: "192.0.2.1",
        get: vi.fn(),
      } as unknown as Request;
      const res = makeResponse();

      await resetPassword(req, res as unknown as Response);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.body).toMatchObject({
        success: false,
        message: "This reset code has already been used. Please request a new code.",
      });
    });

  it("allows only one concurrent password reset redemption", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: "user-1",
      name: "Test User",
      email: "registered@example.test",
      passwordHash: oldPasswordHash,
    });
    prismaMock.loginChallenge.findFirst.mockResolvedValue({
      id: "challenge-concurrent",
      userId: "user-1",
      codeHash: computeOtpHash("123456"),
      expiresAt: new Date(Date.now() + 10 * 60_000),
      verifiedAt: null,
      attempts: 0,
    });

    const { resetToken } = await verifyPasswordResetOtp({
      email: "registered@example.test",
      code: "123456",
    });
    prismaMock.loginChallenge.findUnique.mockResolvedValue({
      id: "challenge-concurrent",
      userId: "user-1",
      deviceHash: "RESET_PASSWORD:device-hash",
      codeHash: computeOtpHash("123456"),
      expiresAt: new Date(Date.now() + 15 * 60_000),
      verifiedAt: new Date(),
      attempts: 0,
    });

    let redemptionClaims = 0;
    prismaMock.loginChallenge.updateMany.mockImplementation(async ({ data }: any) => ({
      count: data?.attempts === 5 ? (redemptionClaims++ === 0 ? 1 : 0) : 1,
    }));

    const resetInput = {
      resetToken,
      newPassword: NEW_PASSWORD,
      confirmPassword: NEW_PASSWORD,
    };
    const results = await Promise.allSettled([
      resetPasswordWithToken(resetInput),
      resetPasswordWithToken(resetInput),
    ]);

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((result) => result.status === "rejected");
    expect(rejected).toMatchObject({
      status: "rejected",
      reason: expect.objectContaining({ message: "OTP_REUSED" }),
    });
    expect(prismaMock.user.update).toHaveBeenCalledTimes(1);
    });
  });

  // Requirement 7: Too many OTP attempts
  describe("7. Too Many OTP Attempts", () => {
    it("rejects verification when max attempts (5) has been reached", async () => {
      prismaMock.user.findUnique.mockResolvedValue({ id: "user-1" });
      prismaMock.loginChallenge.findFirst.mockResolvedValue({
        id: "challenge-exhausted",
        userId: "user-1",
        codeHash: computeOtpHash("123456"),
        expiresAt: new Date(Date.now() + 5 * 60_000),
        verifiedAt: null,
        attempts: 5, // reached maximum
      });

      await expect(
        verifyPasswordResetOtp({ email: "registered@example.test", code: "123456" })
      ).rejects.toThrow("OTP_TOO_MANY_ATTEMPTS");

      const req = {
        body: { email: "registered@example.test", code: "123456" },
        ip: "192.0.2.1",
        get: vi.fn(),
      } as unknown as Request;
      const res = makeResponse();

      await verifyResetOtp(req, res as unknown as Response);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.body).toMatchObject({
        success: false,
        message: "The verification code is invalid or expired. Check it and try again, or request a new code.",
      });
    });

    it("triggers OTP_TOO_MANY_ATTEMPTS on the 5th failed code attempt", async () => {
      prismaMock.user.findUnique.mockResolvedValue({ id: "user-1" });
      prismaMock.loginChallenge.findFirst.mockResolvedValue({
        id: "challenge-4-attempts",
        userId: "user-1",
        codeHash: computeOtpHash("123456"),
        expiresAt: new Date(Date.now() + 5 * 60_000),
        verifiedAt: null,
        attempts: 4, // 4th attempt previously; now 5th
      });

      await expect(
        verifyPasswordResetOtp({ email: "registered@example.test", code: "999999" })
      ).rejects.toThrow("OTP_TOO_MANY_ATTEMPTS");
    });
  });

  // Requirement 8: Successful password reset
  describe("8. Successful Password Reset", () => {
    it("completes full recovery flow: verifies OTP, hashes new password, revokes sessions, and marks challenge consumed", async () => {
      prismaMock.user.findUnique.mockResolvedValue({
        id: "user-1",
        name: "Test User",
        email: "registered@example.test",
        passwordHash: oldPasswordHash,
      });

      prismaMock.loginChallenge.findFirst.mockResolvedValue({
        id: "challenge-success",
        userId: "user-1",
        codeHash: computeOtpHash("123456"),
        expiresAt: new Date(Date.now() + 5 * 60_000),
        verifiedAt: null,
        attempts: 0,
      });

      // Step 2: Verify OTP
      const verifyResult = await verifyPasswordResetOtp({
        email: "registered@example.test",
        code: "123456",
      });
      expect(verifyResult.verified).toBe(true);
      expect(typeof verifyResult.resetToken).toBe("string");

      // Setup mock challenge for token redemption
      prismaMock.loginChallenge.findUnique.mockResolvedValue({
        id: "challenge-success",
        userId: "user-1",
        deviceHash: "RESET_PASSWORD:device-hash",
        expiresAt: new Date(Date.now() + 15 * 60_000),
        verifiedAt: new Date(),
        attempts: 0,
      });

      // Step 3: Reset password with token
      const resetResult = await resetPasswordWithToken({
        resetToken: verifyResult.resetToken,
        newPassword: NEW_PASSWORD,
        confirmPassword: NEW_PASSWORD,
      });
      expect(resetResult.success).toBe(true);

      // Verifies atomic transaction updated password, invalidated sessions, and consumed challenge
      expect(prismaMock.user.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "user-1" },
          data: expect.objectContaining({
            passwordHash: expect.any(String),
          }),
        })
      );
      expect(prismaMock.session.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { userId: "user-1", revokedAt: null },
          data: { revokedAt: expect.any(Date) },
        })
      );
      expect(prismaMock.loginChallenge.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            id: "challenge-success",
            userId: "user-1",
            attempts: { equals: 0, lt: 5 },
          }),
          data: { attempts: 5, expiresAt: expect.any(Date) },
        })
      );

      // Verifies security alert was created
      expect(prismaMock.securityNotification.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            userId: "user-1",
            type: "PASSWORD_CHANGED",
          }),
        })
      );
    });

    it("rejects password reset if new password is identical to current password", async () => {
      prismaMock.user.findUnique.mockResolvedValue({
        id: "user-1",
        name: "Test User",
        email: "registered@example.test",
        passwordHash: oldPasswordHash,
      });
      prismaMock.loginChallenge.findFirst.mockResolvedValue({
        id: "challenge-same",
        userId: "user-1",
        codeHash: computeOtpHash("123456"),
        expiresAt: new Date(Date.now() + 5 * 60_000),
        verifiedAt: null,
        attempts: 0,
      });

      const { resetToken } = await verifyPasswordResetOtp({
        email: "registered@example.test",
        code: "123456",
      });

      prismaMock.loginChallenge.findUnique.mockResolvedValue({
        id: "challenge-same",
        userId: "user-1",
        verifiedAt: new Date(),
        attempts: 0,
      });

      await expect(
        resetPasswordWithToken({
          resetToken,
          newPassword: OLD_PASSWORD, // Same as current
          confirmPassword: OLD_PASSWORD,
        })
      ).rejects.toThrow("CANNOT_REUSE_CURRENT_PASSWORD");
    });
  });

  // Requirement 9 & 10: Login with new password succeeds, login with old password fails
  describe("9 & 10. Post-Reset Authentication", () => {
    it("allows user to log in with the new password and rejects the old password", async () => {
      // User account has been updated with new password hash
      const user = {
        id: "user-1",
        name: "Test User",
        email: "registered@example.test",
        passwordHash: newPasswordHash, // Updated hash
        plan: "FREE",
        theme: "AUTO",
      };

      prismaMock.user.findUnique.mockResolvedValue(user);
      prismaMock.trustedDevice.findFirst.mockResolvedValue({ id: "device-1" });
      prismaMock.loginRecord.findFirst.mockImplementation(async ({ where }: any) => {
        if (where?.event === "OTP_SENT") return null;
        return { id: "loc-record-1" };
      });
      prismaMock.session.create.mockResolvedValue({ id: "new-session-id" });

      // Requirement 9: Login with new password succeeds
      const loginSuccess = await loginUser(
        { email: "registered@example.test", password: NEW_PASSWORD },
        { ipAddress: "192.0.2.1" }
      );
      expect(loginSuccess).toBeDefined();
      expect(loginSuccess).toHaveProperty("token");

      // Requirement 10: Login with old password fails with INVALID_CREDENTIALS
      await expect(
        loginUser(
          { email: "registered@example.test", password: OLD_PASSWORD },
          { ipAddress: "192.0.2.1" }
        )
      ).rejects.toThrow("INVALID_CREDENTIALS");
    });
  });
});
