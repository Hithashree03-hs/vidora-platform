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
import express from "express";

const databasePreparation = await prepareDisposablePostgresSuite({
  disposableMarker: "VIDORA_LOGIN_SECURITY_PHASE2_TEST_DB_DISPOSABLE",
  databaseNamePrefix: "vidora_login_security_phase2_it_",
  suiteLabel: "login-security-phase2",
  dataDirectoryLabel: "login-security-phase2-it",
});

if (databasePreparation.state === "skipped") {
  describe.skip(`Login security phase 2 (${databasePreparation.reason})`, () => {
    it.skip("requires an explicitly opted-in disposable PostgreSQL database", () => {});
  });
} else {
  const prisma = databasePreparation.prisma;
  const [{ default: app }, geolocationService, authService] = await Promise.all([
    import("../src/app.js"),
    import("../src/services/geolocation.service.js"),
    import("../src/services/auth.service.js"),
  ]);
  const { clearGeolocationCache, isPrivateOrLocalIp, lookupIpLocation } = geolocationService;
  const { loginUser, registerUser, verifyLoginOtp } = authService;

const testSuffix = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
const testUserIds: string[] = [];

let counter = 0;
function uniqueEmail(prefix: string) {
  counter += 1;
  return `${prefix}_${counter}_${testSuffix}@example.test`.slice(0, 50);
}

describe("Task 2 Phase 2: Login Security, Geolocation & Event Auditing", () => {
  beforeAll(async () => {
    // Ensure test environment is configured
    process.env.JWT_SECRET = "vidora_test_jwt_secret_min_32_characters_long_for_security";
  });

  afterAll(async () => {
    if (testUserIds.length > 0) {
      await prisma.loginRecord.deleteMany({ where: { userId: { in: testUserIds } } });
      await prisma.loginChallenge.deleteMany({ where: { userId: { in: testUserIds } } });
      await prisma.trustedDevice.deleteMany({ where: { userId: { in: testUserIds } } });
      await prisma.user.deleteMany({ where: { id: { in: testUserIds } } });
    }
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  // =========================================================================
  // 1. IP Geolocation Lookup & Privacy Handling
  // =========================================================================
  describe("1. Geolocation Service Unit Tests", () => {
    it("detects private, loopback, and local IPs correctly", () => {
      expect(isPrivateOrLocalIp("127.0.0.1")).toBe(true);
      expect(isPrivateOrLocalIp("::1")).toBe(true);
      expect(isPrivateOrLocalIp("localhost")).toBe(true);
      expect(isPrivateOrLocalIp("::ffff:127.0.0.1")).toBe(true);
      expect(isPrivateOrLocalIp("10.0.1.25")).toBe(true);
      expect(isPrivateOrLocalIp("192.168.1.100")).toBe(true);
      expect(isPrivateOrLocalIp("172.16.5.10")).toBe(true);
      expect(isPrivateOrLocalIp("172.31.255.254")).toBe(true);
      expect(isPrivateOrLocalIp("169.254.1.1")).toBe(true);
      expect(isPrivateOrLocalIp("fe80::1")).toBe(true);
      expect(isPrivateOrLocalIp("unknown")).toBe(true);
      expect(isPrivateOrLocalIp("not-an-ip-address")).toBe(true);
      expect(isPrivateOrLocalIp(null)).toBe(true);
      expect(isPrivateOrLocalIp(undefined)).toBe(true);

      // Public routable IPs must return false
      expect(isPrivateOrLocalIp("8.8.8.8")).toBe(false);
      expect(isPrivateOrLocalIp("103.21.244.2")).toBe(false);
      expect(isPrivateOrLocalIp("1.1.1.1")).toBe(false);
    });

    it("skips external HTTP requests for private or invalid IPs", async () => {
      const fetchSpy = vi.spyOn(globalThis, "fetch");

      const res1 = await lookupIpLocation("127.0.0.1");
      expect(res1).toEqual({});

      const res2 = await lookupIpLocation("192.168.0.1");
      expect(res2).toEqual({});

      const res3 = await lookupIpLocation("malformed-ip");
      expect(res3).toEqual({});

      // No external fetch should be called
      expect(fetchSpy).not.toHaveBeenCalled();
      fetchSpy.mockRestore();
    });

    it("performs successful geolocation lookup and caches subsequent queries for the same IP", async () => {
      clearGeolocationCache();
      const sampleIp = "103.21.244.2";

      const mockResponse = {
        city: "Bengaluru",
        state: "Karnataka",
        country: "India",
      };

      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
        ok: true,
        json: async () => mockResponse,
      } as Response);

      const location1 = await lookupIpLocation(sampleIp, {
        providerUrl: "https://example-geo.test/{ip}",
      });

      expect(location1.city).toBe("Bengaluru");
      expect(location1.state).toBe("Karnataka");
      expect(location1.country).toBe("India");
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      // Second call for the same IP should hit in-memory cache without calling fetch again
      const location2 = await lookupIpLocation(sampleIp, {
        providerUrl: "https://example-geo.test/{ip}",
      });
      expect(location2).toEqual(location1);
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      fetchSpy.mockRestore();
    });

    it("handles geolocation timeout or network failure without throwing", async () => {
      clearGeolocationCache();
      const sampleIp = "203.0.113.10";

      const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(
        new Error("Timeout or network drop")
      );

      const location = await lookupIpLocation(sampleIp, {
        providerUrl: "https://example-geo.test/{ip}",
      });

      expect(location).toEqual({});
      fetchSpy.mockRestore();
    });
  });

  // =========================================================================
  // 2. Geolocation Failure Never Prevents Login
  // =========================================================================
  describe("2. Geolocation Resilience on Authentication", () => {
    it("completes login even if geolocation provider returns an HTTP 500 error", async () => {
      clearGeolocationCache();

      // Configure a failing provider URL
      const savedUrl = process.env.GEOLOCATION_API_URL;
      process.env.GEOLOCATION_API_URL = "https://failing-provider.test/{ip}";

      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
        ok: false,
        status: 500,
        statusText: "Internal Server Error",
      } as Response);

      const email = uniqueEmail("failgeo");
      const user = await prisma.user.create({
        data: {
          name: "Geo Fail User",
          username: `u_${Math.random().toString(36).slice(2, 9)}`,
          email,
          passwordHash: "$2b$12$K8/g5.5c41jI7D6Fv6p4/e0Qj.lG977D7lOQ4e3b7rU0b7f6x5i0.", // test password hash
        },
      });
      testUserIds.push(user.id);

      // Simulate login with wrong password
      await expect(
        loginUser(
          { email, password: "wrong-password" },
          { ipAddress: "203.0.113.5", userAgent: "Mozilla/5.0 (Windows NT 10.0)" }
        )
      ).rejects.toThrow("INVALID_CREDENTIALS");

      // Verify that the INVALID_PASSWORD login record was still created despite geolocation failure
      const record = await prisma.loginRecord.findFirst({
        where: { userId: user.id, event: "INVALID_PASSWORD" },
      });
      expect(record).not.toBeNull();
      expect(record?.successful).toBe(false);
      expect(record?.ipAddress).toBe("203.0.113.5");
      expect(record?.city).toBeNull(); // Gracefully null, not crashed

      fetchSpy.mockRestore();
      process.env.GEOLOCATION_API_URL = savedUrl;
    });
  });

  // =========================================================================
  // 3. Login Event Type Auditing
  // =========================================================================
  describe("3. Login Record Accuracy & Event Types", () => {
    it("records INVALID_PASSWORD event when wrong password is submitted", async () => {
      const email = uniqueEmail("invpass");
      const user = await prisma.user.create({
        data: {
          name: "Invalid Pass User",
          username: `u_${Math.random().toString(36).slice(2, 9)}`,
          email,
          passwordHash: "$2b$12$K8/g5.5c41jI7D6Fv6p4/e0Qj.lG977D7lOQ4e3b7rU0b7f6x5i0.",
        },
      });
      testUserIds.push(user.id);

      await expect(
        loginUser({ email, password: "bad-password" }, { ipAddress: "127.0.0.1", userAgent: "Chrome/120.0" })
      ).rejects.toThrow("INVALID_CREDENTIALS");

      const record = await prisma.loginRecord.findFirst({
        where: { userId: user.id, event: "INVALID_PASSWORD" },
        orderBy: { createdAt: "desc" },
      });
      expect(record).not.toBeNull();
      expect(record?.event).toBe("INVALID_PASSWORD");
      expect(record?.successful).toBe(false);
      expect(record?.verified).toBe(false);
      expect(record?.browser).toContain("Chrome");
    });

    it("records OTP_SENT event and sets up login challenge", async () => {
      const email = uniqueEmail("otpsent");
      const password = "ValidPassword123!";
      const reg = await registerUser(
        { name: "OTP Sent User", email, password },
        { ipAddress: "192.168.1.1", userAgent: "Firefox/122.0" }
      );
      const user = await prisma.user.findUniqueOrThrow({ where: { email } });
      testUserIds.push(user.id);

      expect(reg.verificationRequired).toBe(true);

      const record = await prisma.loginRecord.findFirst({
        where: { userId: user.id, event: "OTP_SENT" },
        orderBy: { createdAt: "desc" },
      });
      expect(record).not.toBeNull();
      expect(record?.event).toBe("OTP_SENT");
      expect(record?.successful).toBe(false);
      expect(record?.verified).toBe(false);
    });

    it("records OTP_FAILED event when incorrect OTP is entered", async () => {
      const email = uniqueEmail("otpfail");
      const password = "ValidPassword123!";
      const reg = await registerUser(
        { name: "OTP Fail User", email, password },
        { ipAddress: "127.0.0.1", userAgent: "Safari/17.0" }
      );
      const user = await prisma.user.findUniqueOrThrow({ where: { email } });
      testUserIds.push(user.id);

      await expect(
        verifyLoginOtp(
          { challengeId: reg.challengeId, code: "000000", trustDevice: true },
          { ipAddress: "127.0.0.1", userAgent: "Safari/17.0" }
        )
      ).rejects.toThrow("OTP_INVALID");

      const record = await prisma.loginRecord.findFirst({
        where: { userId: user.id, event: "OTP_FAILED" },
        orderBy: { createdAt: "desc" },
      });
      expect(record).not.toBeNull();
      expect(record?.event).toBe("OTP_FAILED");
      expect(record?.successful).toBe(false);
    });

    it("records OTP_DEVICE_MISMATCH when verified from a different user agent/IP", async () => {
      const email = uniqueEmail("otpmismatch");
      const password = "ValidPassword123!";
      const reg = await registerUser(
        { name: "OTP Mismatch User", email, password },
        { ipAddress: "127.0.0.1", userAgent: "Chrome/120.0" }
      );
      const user = await prisma.user.findUniqueOrThrow({ where: { email } });
      testUserIds.push(user.id);

      await expect(
        verifyLoginOtp(
          { challengeId: reg.challengeId, code: "123456", trustDevice: true },
          { ipAddress: "10.0.0.99", userAgent: "Firefox/122.0 (Different Device)" }
        )
      ).rejects.toThrow("OTP_DEVICE_MISMATCH");

      const record = await prisma.loginRecord.findFirst({
        where: { userId: user.id, event: "OTP_DEVICE_MISMATCH" },
        orderBy: { createdAt: "desc" },
      });
      expect(record).not.toBeNull();
      expect(record?.event).toBe("OTP_DEVICE_MISMATCH");
    });
  });

  // =========================================================================
  // 4. Safe Proxy & IP Spoofing Prevention
  // =========================================================================
  describe("4. Proxy Configuration & X-Forwarded-For Protection", () => {
    it("does not trust arbitrary X-Forwarded-For headers when trust proxy is false", async () => {
      const testApp = express();
      testApp.set("trust proxy", false);
      testApp.get("/test-ip", (req, res) => {
        res.json({ ip: req.ip });
      });

      const res = await request(testApp)
        .get("/test-ip")
        .set("X-Forwarded-For", "203.0.113.195");

      // With trust proxy false, Express must ignore the spoofed header and use socket address (::ffff:127.0.0.1 or 127.0.0.1)
      expect(res.body.ip).not.toBe("203.0.113.195");
    });

    it("respects X-Forwarded-For when trust proxy is explicitly enabled", async () => {
      const testApp = express();
      testApp.set("trust proxy", true);
      testApp.get("/test-ip", (req, res) => {
        res.json({ ip: req.ip });
      });

      const res = await request(testApp)
        .get("/test-ip")
        .set("X-Forwarded-For", "203.0.113.195");

      expect(res.body.ip).toBe("203.0.113.195");
    });
  });
});
}
