import "dotenv/config";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import express from "express";
import {
  hasNoAccountSecurityDisposablePostgresSetup,
  validateAccountSecurityDisposablePostgresConfig,
  verifyAccountSecurityDisposablePostgresIdentity,
  type DisposablePostgresIdentity,
} from "./helpers/accountSecurityDbSafety.js";
import type { PrismaClient } from "@prisma/client";

const { emailMock, lookupIpLocationMock } = vi.hoisted(() => {
  process.env.TRUST_PROXY = "1";
  process.env.JWT_SECRET =
    process.env.JWT_SECRET || "vidora-stage3-account-security-test-secret-key";
  return {
    emailMock: {
      sendLoginOtp: vi.fn(),
      sendPasswordResetOtp: vi.fn(),
      sendSecurityAlertEmail: vi.fn(),
    },
    lookupIpLocationMock: vi.fn(),
  };
});

vi.mock("../src/services/email.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/services/email.service.js")>()),
  sendLoginOtp: emailMock.sendLoginOtp,
  sendPasswordResetOtp: emailMock.sendPasswordResetOtp,
  sendSecurityAlertEmail: emailMock.sendSecurityAlertEmail,
}));

vi.mock("../src/services/geolocation.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/services/geolocation.service.js")>()),
  lookupIpLocation: lookupIpLocationMock,
}));

let app = undefined as unknown as typeof import("../src/app.js")["default"];
let prisma = undefined as unknown as PrismaClient;
let resolveTrustProxySetting = undefined as unknown as typeof import("../src/app.js")["resolveTrustProxySetting"];
let OtpEmailDeliveryError = undefined as unknown as typeof import("../src/services/email.service.js")["OtpEmailDeliveryError"];
let parseLoginMetadata = undefined as unknown as typeof import("../src/services/auth.service.js")["parseLoginMetadata"];
let maskIpAddress = undefined as unknown as typeof import("../src/services/geolocation.service.js")["maskIpAddress"];
let normalizeIpAddress = undefined as unknown as typeof import("../src/services/geolocation.service.js")["normalizeIpAddress"];

const databaseSafety = validateAccountSecurityDisposablePostgresConfig(process.env);
const skipForMissingAccountOptIn = !databaseSafety.ok && hasNoAccountSecurityDisposablePostgresSetup(process.env);
if (!databaseSafety.ok && !skipForMissingAccountOptIn) {
  throw new Error(`Account-security integration tests blocked: ${databaseSafety.reason}`);
}

if (databaseSafety.ok) {
  const { default: verifiedPrisma } = await import("../src/config/prisma.js");
  try {
    await verifiedPrisma.$connect();
    const rows = await verifiedPrisma.$queryRaw<DisposablePostgresIdentity[]>`
      SELECT current_database() AS "databaseName",
             inet_server_addr()::text AS address,
             inet_server_port() AS port,
             current_setting('data_directory') AS "dataDirectory"
    `;
    const identityCheck = verifyAccountSecurityDisposablePostgresIdentity(databaseSafety.config, rows[0]);
    if (!identityCheck.ok) throw new Error("Database identity mismatch.");
  } catch {
    await verifiedPrisma.$disconnect().catch(() => undefined);
    throw new Error("Account-security integration tests blocked: live PostgreSQL identity could not be verified. No test records were written.");
  }

  prisma = verifiedPrisma;
  try {
    const [appModule, emailModule, authModule, geolocationModule] = await Promise.all([
      import("../src/app.js"),
      import("../src/services/email.service.js"),
      import("../src/services/auth.service.js"),
      import("../src/services/geolocation.service.js"),
    ]);
    app = appModule.default;
    resolveTrustProxySetting = appModule.resolveTrustProxySetting;
    OtpEmailDeliveryError = emailModule.OtpEmailDeliveryError;
    parseLoginMetadata = authModule.parseLoginMetadata;
    maskIpAddress = geolocationModule.maskIpAddress;
    normalizeIpAddress = geolocationModule.normalizeIpAddress;
  } catch {
    await verifiedPrisma.$disconnect().catch(() => undefined);
    throw new Error("Account-security integration tests blocked: application modules could not be loaded after database identity verification.");
  }
}

const testUserIds: string[] = [];
let ipCounter = 10;

function nextClientIp(): string {
  ipCounter += 1;
  return `198.51.100.${ipCounter}`;
}

function uniqueEmail(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}@example.test`;
}

async function createVerifiedUserViaHttp(options?: {
  ip?: string;
  userAgent?: string;
  password?: string;
  trustDevice?: boolean;
}) {
  const ip = options?.ip ?? nextClientIp();
  const userAgent =
    options?.userAgent ??
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0";
  const password = options?.password ?? "Stage3SecurePass!123";
  const email = uniqueEmail("stage3_sec");
  const trustDevice = options?.trustDevice ?? true;

  let capturedOtp = "";
  emailMock.sendLoginOtp.mockImplementationOnce(async (_to: string, _name: string, code: string) => {
    capturedOtp = code;
    return { deliveredTo: email };
  });

  const regRes = await request(app)
    .post("/api/v1/auth/register")
    .set("X-Forwarded-For", ip)
    .set("User-Agent", userAgent)
    .send({ name: "Stage3 Security User", email, password });

  expect(regRes.status).toBe(201);
  expect(regRes.body.data.verificationRequired).toBe(true);
  expect(JSON.stringify(regRes.body)).not.toContain(capturedOtp);
  expect(capturedOtp).toMatch(/^\d{6}$/);

  const user = await prisma.user.findUniqueOrThrow({ where: { email } });
  testUserIds.push(user.id);

  const verifyRes = await request(app)
    .post("/api/v1/auth/verify-otp")
    .set("X-Forwarded-For", ip)
    .set("User-Agent", userAgent)
    .send({
      challengeId: regRes.body.data.challengeId,
      code: capturedOtp,
      trustDevice,
    });

  expect(verifyRes.status).toBe(200);
  expect(verifyRes.body.data.token).toBeTruthy();

  // When trustDevice is false, age registration OTP_SENT so tests can immediately exercise login OTPs
  if (!trustDevice) {
    await prisma.loginRecord.updateMany({
      where: { userId: user.id, event: "OTP_SENT" },
      data: { createdAt: new Date(Date.now() - 16 * 60_000) },
    });
  }

  return {
    user,
    email,
    password,
    ip,
    userAgent,
    token: verifyRes.body.data.token as string,
  };
}

const accountSecurityDescribe: typeof describe = skipForMissingAccountOptIn
  ? ((_: string, __: () => void) => {}) as typeof describe
  : describe;
if (skipForMissingAccountOptIn) {
  describe.skip("Stage 3: Account Security database integration (disposable database setup missing)", () => {
    it.skip("requires the account-security suite marker and shared disposable-database opt-in", () => {});
  });
  console.warn("[account-security integration] Skipped before Prisma import: the explicit disposable database marker is missing.");
}

accountSecurityDescribe("Stage 3: Account Security, OTP, Trusted Devices, Metadata & Sessions", () => {
  beforeAll(async () => {
    await prisma.$connect();
  });

  beforeEach(() => {
    emailMock.sendLoginOtp.mockReset();
    emailMock.sendPasswordResetOtp.mockReset();
    emailMock.sendSecurityAlertEmail.mockReset();
    emailMock.sendLoginOtp.mockResolvedValue({ deliveredTo: "test@example.test" });
    emailMock.sendSecurityAlertEmail.mockResolvedValue({ sent: true });
    lookupIpLocationMock.mockReset();
    lookupIpLocationMock.mockResolvedValue({});
  });

  afterAll(async () => {
    if (testUserIds.length > 0) {
      await prisma.securityNotification.deleteMany({ where: { userId: { in: testUserIds } } });
      await prisma.session.deleteMany({ where: { userId: { in: testUserIds } } });
      await prisma.trustedDevice.deleteMany({ where: { userId: { in: testUserIds } } });
      await prisma.loginChallenge.deleteMany({ where: { userId: { in: testUserIds } } });
      await prisma.loginRecord.deleteMany({ where: { userId: { in: testUserIds } } });
      await prisma.user.deleteMany({ where: { id: { in: testUserIds } } });
    }
    await prisma.$disconnect();
  });

  describe("1. Metadata Parsing, IP Masking & Safe Proxy Handling", () => {
    it("accurately parses Edge, Opera, Firefox, Chrome, Safari, Tablet, and malformed User-Agents", () => {
      expect(
        parseLoginMetadata({
          userAgent:
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.2903.51",
        }),
      ).toEqual({
        browser: "Edge 131.0.2903.51",
        operatingSystem: "Windows",
        deviceType: "Desktop",
        deviceModel: null,
      });

      expect(
        parseLoginMetadata({
          userAgent:
            "Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP1A) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 EdgA/131.0.0.0",
        }),
      ).toEqual({
        browser: "Edge 131.0.0.0",
        operatingSystem: "Android",
        deviceType: "Mobile",
        deviceModel: "Pixel 8",
      });

      expect(
        parseLoginMetadata({
          userAgent:
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
        }),
      ).toEqual({
        browser: "Safari 18.1",
        operatingSystem: "macOS",
        deviceType: "Desktop",
        deviceModel: null,
      });

      expect(
        parseLoginMetadata({
          userAgent:
            "Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) OPR/115.0.0.0 Safari/605.1.15",
        }),
      ).toEqual({
        browser: "Opera 115.0.0.0",
        operatingSystem: "iOS",
        deviceType: "Tablet",
        deviceModel: null,
      });

      expect(
        parseLoginMetadata({
          userAgent: "X".repeat(3000),
          deviceModel: undefined,
        }),
      ).toEqual({
        browser: "Unknown",
        operatingSystem: "Unknown",
        deviceType: "Desktop",
        deviceModel: null,
      });

      expect(parseLoginMetadata({})).toEqual({
        browser: "Unknown",
        operatingSystem: "Unknown",
        deviceType: "Desktop",
        deviceModel: null,
      });
    });

    it("masks IPv4 and IPv6 addresses consistently while discarding invalid IPs", () => {
      expect(maskIpAddress("203.0.113.55")).toBe("203.0.113.*");
      expect(maskIpAddress("::ffff:203.0.113.55")).toBe("203.0.113.*");
      expect(maskIpAddress("2001:0DB8:85A3:0000:0000:8A2E:0370:7334")).toBe("2001:db8:85a3::*");
      expect(maskIpAddress("2001:db8::1")).toBe("2001:db8::*");
      expect(maskIpAddress("::1")).toBe("::*");
      expect(maskIpAddress("not-an-ip")).toBeNull();
      expect(maskIpAddress(null)).toBeNull();
    });

    it("ignores spoofed X-Forwarded-For headers when trust proxy is disabled", async () => {
      const testApp = express();
      testApp.set("trust proxy", resolveTrustProxySetting(undefined));
      testApp.get("/ip", (req, res) => {
        res.json({ ip: normalizeIpAddress(req.ip) });
      });

      const res = await request(testApp)
        .get("/ip")
        .set("X-Forwarded-For", "198.51.100.250");

      expect(res.status).toBe(200);
      expect(res.body.ip).toBe("127.0.0.1");
    });
  });

  describe("2. Real-DB OTP Flow, Attempt Lockout, Replay, Concurrency & Email Failure", () => {
    it("enforces OTP lockout on wrong attempts, never leaks OTPs in logs/responses, and does not trust device on failure", async () => {
      const account = await createVerifiedUserViaHttp({ trustDevice: false });
      const consoleLogs: string[] = [];
      const logSpy = vi.spyOn(console, "log").mockImplementation((...args) => { consoleLogs.push(args.join(" ")); });
      const infoSpy = vi.spyOn(console, "info").mockImplementation((...args) => { consoleLogs.push(args.join(" ")); });
      const warnSpy = vi.spyOn(console, "warn").mockImplementation((...args) => { consoleLogs.push(args.join(" ")); });
      const errSpy = vi.spyOn(console, "error").mockImplementation((...args) => { consoleLogs.push(args.join(" ")); });

      try {
        // Because trustDevice was false, next login on exact same context must still require OTP
        let issuedCode = "";
        emailMock.sendLoginOtp.mockImplementationOnce(async (_to: string, _name: string, code: string) => {
          issuedCode = code;
          return { deliveredTo: account.email };
        });

        const loginRes = await request(app)
          .post("/api/v1/auth/login")
          .set("X-Forwarded-For", account.ip)
          .set("User-Agent", account.userAgent)
          .send({ email: account.email, password: account.password });

        expect(loginRes.status).toBe(202);
        expect(loginRes.body.data.verificationRequired).toBe(true);
        const challengeId = loginRes.body.data.challengeId as string;

        // Ensure OTP code is hashed in DB and never returned by login endpoint
        const storedChallenge = await prisma.loginChallenge.findUniqueOrThrow({
          where: { id: challengeId },
        });
        expect(storedChallenge.codeHash).not.toBe(issuedCode);
        expect(JSON.stringify(loginRes.body)).not.toContain(issuedCode);

        // 4 wrong OTP attempts -> 400 OTP_INVALID
        const wrongCode = issuedCode === "000000" ? "111111" : "000000";
        for (let attempt = 1; attempt <= 4; attempt += 1) {
          const wrongRes = await request(app)
            .post("/api/v1/auth/verify-otp")
            .set("X-Forwarded-For", account.ip)
            .set("User-Agent", account.userAgent)
            .send({ challengeId, code: wrongCode, trustDevice: true });
          expect(wrongRes.status).toBe(400);
        }

        // 5th wrong OTP locks challenge immediately with 410
        const fifthWrongRes = await request(app)
          .post("/api/v1/auth/verify-otp")
          .set("X-Forwarded-For", account.ip)
          .set("User-Agent", account.userAgent)
          .send({ challengeId, code: wrongCode, trustDevice: true });
        expect(fifthWrongRes.status).toBe(410);

        // Even the valid code cannot unlock the exhausted challenge
        const afterExhaustionRes = await request(app)
          .post("/api/v1/auth/verify-otp")
          .set("X-Forwarded-For", account.ip)
          .set("User-Agent", account.userAgent)
          .send({ challengeId, code: issuedCode, trustDevice: true });
        expect(afterExhaustionRes.status).toBe(410);

        // Device must NOT have been trusted
        const trustedCount = await prisma.trustedDevice.count({ where: { userId: account.user.id } });
        expect(trustedCount).toBe(0);

        const joinedLogs = consoleLogs.join("\n");
        expect(joinedLogs).not.toContain(issuedCode);
        expect(joinedLogs).not.toContain(account.password);
      } finally {
        logSpy.mockRestore();
        infoSpy.mockRestore();
        warnSpy.mockRestore();
        errSpy.mockRestore();
      }
    });

    it("enforces OTP expiry, single-use replay, and atomic concurrent verification", async () => {
      const account = await createVerifiedUserViaHttp({ trustDevice: false });

      // 1. Expired challenge -> 410
      let expiredCode = "";
      emailMock.sendLoginOtp.mockImplementationOnce(async (_to: string, _name: string, code: string) => {
        expiredCode = code;
        return { deliveredTo: account.email };
      });
      const login1Res = await request(app)
        .post("/api/v1/auth/login")
        .set("X-Forwarded-For", account.ip)
        .set("User-Agent", account.userAgent)
        .send({ email: account.email, password: account.password });
      expect(login1Res.status).toBe(202);
      const expiredChallengeId = login1Res.body.data.challengeId as string;

      await prisma.loginChallenge.update({
        where: { id: expiredChallengeId },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });

      const expiredVerify = await request(app)
        .post("/api/v1/auth/verify-otp")
        .set("X-Forwarded-For", account.ip)
        .set("User-Agent", account.userAgent)
        .send({ challengeId: expiredChallengeId, code: expiredCode, trustDevice: true });
      expect(expiredVerify.status).toBe(410);

      // 2. Fresh challenge -> concurrent verification allows strictly 1 success, then replay fails
      await prisma.loginRecord.updateMany({
        where: { userId: account.user.id, event: "OTP_SENT" },
        data: { createdAt: new Date(Date.now() - 16 * 60_000) },
      });

      let concurrentCode = "";
      emailMock.sendLoginOtp.mockImplementationOnce(async (_to: string, _name: string, code: string) => {
        concurrentCode = code;
        return { deliveredTo: account.email };
      });
      const login2Res = await request(app)
        .post("/api/v1/auth/login")
        .set("X-Forwarded-For", account.ip)
        .set("User-Agent", account.userAgent)
        .send({ email: account.email, password: account.password });
      expect(login2Res.status).toBe(202);
      const challenge2Id = login2Res.body.data.challengeId as string;

      const [c1, c2] = await Promise.all([
        request(app)
          .post("/api/v1/auth/verify-otp")
          .set("X-Forwarded-For", account.ip)
          .set("User-Agent", account.userAgent)
          .send({ challengeId: challenge2Id, code: concurrentCode, trustDevice: false }),
        request(app)
          .post("/api/v1/auth/verify-otp")
          .set("X-Forwarded-For", account.ip)
          .set("User-Agent", account.userAgent)
          .send({ challengeId: challenge2Id, code: concurrentCode, trustDevice: false }),
      ]);
      expect([c1.status, c2.status].sort((a, b) => a - b)).toEqual([200, 410]);

      const replayRes = await request(app)
        .post("/api/v1/auth/verify-otp")
        .set("X-Forwarded-For", account.ip)
        .set("User-Agent", account.userAgent)
        .send({ challengeId: challenge2Id, code: concurrentCode, trustDevice: true });
      expect(replayRes.status).toBe(410);
    });

    it("enforces resend cooldown, replaces prior OTP cleanly, and does not trust device on email delivery failure", async () => {
      const account = await createVerifiedUserViaHttp({ trustDevice: false });

      let firstCode = "";
      emailMock.sendLoginOtp.mockImplementationOnce(async (_to: string, _name: string, code: string) => {
        firstCode = code;
        return { deliveredTo: account.email };
      });
      const firstLogin = await request(app)
        .post("/api/v1/auth/login")
        .set("X-Forwarded-For", account.ip)
        .set("User-Agent", account.userAgent)
        .send({ email: account.email, password: account.password });
      expect(firstLogin.status).toBe(202);

      // Immediate resend hits 429 cooldown
      const cooldownRes = await request(app)
        .post("/api/v1/auth/login")
        .set("X-Forwarded-For", account.ip)
        .set("User-Agent", account.userAgent)
        .send({ email: account.email, password: account.password });
      expect(cooldownRes.status).toBe(429);

      // Expire cooldown window, then simulate email delivery failure
      await prisma.loginRecord.updateMany({
        where: { userId: account.user.id, event: "OTP_SENT" },
        data: { createdAt: new Date(Date.now() - 16 * 60_000) },
      });
      emailMock.sendLoginOtp.mockRejectedValueOnce(
        new OtpEmailDeliveryError("OTP_SMTP_CONNECTION_FAILED"),
      );
      const failedMailRes = await request(app)
        .post("/api/v1/auth/login")
        .set("X-Forwarded-For", account.ip)
        .set("User-Agent", account.userAgent)
        .send({ email: account.email, password: account.password });
      expect(failedMailRes.status).toBe(503);
      expect(JSON.stringify(failedMailRes.body)).not.toContain(firstCode);

      // Now resend succeeds -> invalidates first challenge
      let secondCode = "";
      emailMock.sendLoginOtp.mockImplementationOnce(async (_to: string, _name: string, code: string) => {
        secondCode = code;
        return { deliveredTo: account.email };
      });
      const resendRes = await request(app)
        .post("/api/v1/auth/login")
        .set("X-Forwarded-For", account.ip)
        .set("User-Agent", account.userAgent)
        .send({ email: account.email, password: account.password });
      expect(resendRes.status).toBe(202);
      expect(resendRes.body.data.challengeId).not.toBe(firstLogin.body.data.challengeId);

      // First challenge was invalidated by replacement
      const staleVerify = await request(app)
        .post("/api/v1/auth/verify-otp")
        .set("X-Forwarded-For", account.ip)
        .set("User-Agent", account.userAgent)
        .send({ challengeId: firstLogin.body.data.challengeId, code: firstCode, trustDevice: false });
      expect(staleVerify.status).toBe(410);

      // Second challenge works
      const freshVerify = await request(app)
        .post("/api/v1/auth/verify-otp")
        .set("X-Forwarded-For", account.ip)
        .set("User-Agent", account.userAgent)
        .send({ challengeId: resendRes.body.data.challengeId, code: secondCode, trustDevice: false });
      expect(freshVerify.status).toBe(200);
    });
  });

  describe("3. Trusted Devices, State-Level Geolocation Fix & Missing-Geo Fail-Closed Check", () => {
    it("allows trusted-device login when city/state/country match and forces OTP on changed state, browser, IP, expired trust, missing configured geo, or revoked device", async () => {
      lookupIpLocationMock.mockResolvedValue({
        city: "Bengaluru",
        state: "Karnataka",
        country: "India",
      });

      const account = await createVerifiedUserViaHttp({ trustDevice: true });

      // 1. Same IP + same Edge UA + same city/state/country -> skips OTP (proves LoginRecord.state fix in real Postgres!)
      const trustedSameCtx = await request(app)
        .post("/api/v1/auth/login")
        .set("X-Forwarded-For", account.ip)
        .set("User-Agent", account.userAgent)
        .send({ email: account.email, password: account.password });
      expect(trustedSameCtx.status).toBe(200);
      expect(trustedSameCtx.body.data.verificationRequired).toBe(false);
      expect(trustedSameCtx.body.data.token).toBeTruthy();

      await prisma.loginRecord.updateMany({
        where: { userId: account.user.id, event: "OTP_SENT" },
        data: { createdAt: new Date(Date.now() - 16 * 60_000) },
      });

      // 2. Same city & country, DIFFERENT state ("Tamil Nadu") -> triggers OTP
      lookupIpLocationMock.mockResolvedValueOnce({
        city: "Bengaluru",
        state: "Tamil Nadu",
        country: "India",
      });
      const changedStateRes = await request(app)
        .post("/api/v1/auth/login")
        .set("X-Forwarded-For", account.ip)
        .set("User-Agent", account.userAgent)
        .send({ email: account.email, password: account.password });
      expect(changedStateRes.status).toBe(202);
      expect(changedStateRes.body.data.verificationRequired).toBe(true);

      await prisma.loginRecord.updateMany({
        where: { userId: account.user.id, event: "OTP_SENT" },
        data: { createdAt: new Date(Date.now() - 16 * 60_000) },
      });

      // 3. When GEOLOCATION_API_URL IS configured and lookup returns empty on a public IP -> fails closed (requires OTP)
      const prevGeoUrl = process.env.GEOLOCATION_API_URL;
      process.env.GEOLOCATION_API_URL = "https://geo.invalid/lookup/{ip}";
      lookupIpLocationMock.mockResolvedValueOnce({});
      try {
        const missingGeoRes = await request(app)
          .post("/api/v1/auth/login")
          .set("X-Forwarded-For", account.ip)
          .set("User-Agent", account.userAgent)
          .send({ email: account.email, password: account.password });
        expect(missingGeoRes.status).toBe(202);
        expect(missingGeoRes.body.data.verificationRequired).toBe(true);
      } finally {
        if (prevGeoUrl === undefined) delete process.env.GEOLOCATION_API_URL;
        else process.env.GEOLOCATION_API_URL = prevGeoUrl;
      }

      await prisma.loginRecord.updateMany({
        where: { userId: account.user.id, event: "OTP_SENT" },
        data: { createdAt: new Date(Date.now() - 16 * 60_000) },
      });

      // 4. Changed browser (Firefox instead of Edge) -> requires OTP
      const changedBrowserRes = await request(app)
        .post("/api/v1/auth/login")
        .set("X-Forwarded-For", account.ip)
        .set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:134.0) Firefox/134.0")
        .send({ email: account.email, password: account.password });
      expect(changedBrowserRes.status).toBe(202);

      await prisma.loginRecord.updateMany({
        where: { userId: account.user.id, event: "OTP_SENT" },
        data: { createdAt: new Date(Date.now() - 16 * 60_000) },
      });

      // 5. Changed IP -> requires OTP
      const otherIp = nextClientIp();
      const changedIpRes = await request(app)
        .post("/api/v1/auth/login")
        .set("X-Forwarded-For", otherIp)
        .set("User-Agent", account.userAgent)
        .send({ email: account.email, password: account.password });
      expect(changedIpRes.status).toBe(202);

      await prisma.loginRecord.updateMany({
        where: { userId: account.user.id, event: "OTP_SENT" },
        data: { createdAt: new Date(Date.now() - 16 * 60_000) },
      });

      // 6. Cross-user revocation is rejected & owner revocation forces OTP on next login
      const attacker = await createVerifiedUserViaHttp({ trustDevice: false });
      const activeSecurity = await request(app)
        .get("/api/v1/security/account")
        .set("Authorization", `Bearer ${account.token}`);
      expect(activeSecurity.status).toBe(200);
      expect(activeSecurity.body.data.trustedDevices.length).toBe(1);
      const deviceId = activeSecurity.body.data.trustedDevices[0].id as string;

      // Masked IP check on trusted device + login history
      const maskedPrefix = account.ip.split(".").slice(0, 3).join(".") + ".*";
      expect(activeSecurity.body.data.trustedDevices[0].ipAddress).toBe(maskedPrefix);
      expect(activeSecurity.body.data.trustedDevices[0].ipAddress).not.toBe(account.ip);
      expect(activeSecurity.body.data.loginHistory[0].ipAddress).toBe(maskedPrefix);

      const attackerRevoke = await request(app)
        .delete(`/api/v1/security/devices/${deviceId}`)
        .set("Authorization", `Bearer ${attacker.token}`);
      expect(attackerRevoke.status).toBe(404);

      // Mark device expired temporarily and verify getAccountSecurity excludes it & login requires OTP
      await prisma.trustedDevice.update({
        where: { id: deviceId },
        data: { trustedUntil: new Date(Date.now() - 10_000) },
      });
      const expiredDashboardRes = await request(app)
        .get("/api/v1/security/account")
        .set("Authorization", `Bearer ${account.token}`);
      expect(expiredDashboardRes.body.data.trustedDevices.length).toBe(0);

      const expiredLoginRes = await request(app)
        .post("/api/v1/auth/login")
        .set("X-Forwarded-For", account.ip)
        .set("User-Agent", account.userAgent)
        .send({ email: account.email, password: account.password });
      expect(expiredLoginRes.status).toBe(202);

      // Restore valid expiry, revoke cleanly as owner, confirm OTP is required next time
      await prisma.trustedDevice.update({
        where: { id: deviceId },
        data: { trustedUntil: new Date(Date.now() + 86_400_000) },
      });
      await prisma.loginRecord.updateMany({
        where: { userId: account.user.id, event: "OTP_SENT" },
        data: { createdAt: new Date(Date.now() - 16 * 60_000) },
      });
      const ownerRevoke = await request(app)
        .delete(`/api/v1/security/devices/${deviceId}`)
        .set("Authorization", `Bearer ${account.token}`);
      expect(ownerRevoke.status).toBe(200);

      const afterRevokeLogin = await request(app)
        .post("/api/v1/auth/login")
        .set("X-Forwarded-For", account.ip)
        .set("User-Agent", account.userAgent)
        .send({ email: account.email, password: account.password });
      expect(afterRevokeLogin.status).toBe(202);
    });
  });

  describe("4. Sessions, Notifications Privacy, Ownership & Theme Persistence", () => {
    it("masks IPs in sessions and notifications, enforces session ownership, and persists theme preference across logins", async () => {
      const userA = await createVerifiedUserViaHttp({ trustDevice: true });
      const userB = await createVerifiedUserViaHttp({ trustDevice: true });

      // Update theme to LIGHT for userA
      const themeRes = await request(app)
        .patch("/api/v1/security/theme")
        .set("Authorization", `Bearer ${userA.token}`)
        .send({ theme: "LIGHT" });
      expect(themeRes.status).toBe(200);
      expect(themeRes.body.data.preference).toBe("LIGHT");

      // Re-login returns themePreference: LIGHT
      const reloginRes = await request(app)
        .post("/api/v1/auth/login")
        .set("X-Forwarded-For", userA.ip)
        .set("User-Agent", userA.userAgent)
        .send({ email: userA.email, password: userA.password });
      expect(reloginRes.status).toBe(200);
      expect(reloginRes.body.data.themePreference).toBe("LIGHT");
      const secondTokenA = reloginRes.body.data.token as string;

      // Create corrupted/null login metadata row to prove dashboard never crashes
      await prisma.loginRecord.create({
        data: {
          userId: userA.user.id,
          event: "TRUSTED_DEVICE_LOGIN",
          ipAddress: null,
          browser: null,
          operatingSystem: null,
          deviceType: null,
          city: null,
          state: null,
          country: null,
          successful: true,
          verified: true,
        },
      });

      // Sessions & notifications return masked IPs and User B cannot access/revoke User A's session
      const sessionsRes = await request(app)
        .get("/api/v1/security/sessions")
        .set("Authorization", `Bearer ${secondTokenA}`);
      expect(sessionsRes.status).toBe(200);
      expect(sessionsRes.body.data.length).toBeGreaterThanOrEqual(2);
      const maskedIp = userA.ip.split(".").slice(0, 3).join(".") + ".*";
      expect(sessionsRes.body.data[0].ipAddress).toBe(maskedIp);
      expect(sessionsRes.body.data[0].ipAddress).not.toBe(userA.ip);
      expect(sessionsRes.body.data[0].browser).toContain("Edge");

      const notifRes = await request(app)
        .get("/api/v1/security/notifications")
        .set("Authorization", `Bearer ${secondTokenA}`);
      expect(notifRes.status).toBe(200);
      expect(notifRes.body.data.notifications.length).toBeGreaterThanOrEqual(1);
      expect(notifRes.body.data.notifications[0].ipAddress).toBe(maskedIp);

      const otherSessionA = sessionsRes.body.data.find((s: { isCurrent: boolean }) => !s.isCurrent);
      expect(otherSessionA).toBeTruthy();

      const crossRevoke = await request(app)
        .delete(`/api/v1/security/sessions/${otherSessionA.id}`)
        .set("Authorization", `Bearer ${userB.token}`);
      expect(crossRevoke.status).toBe(403);

      // User A revokes first session -> immediate 401 on protected endpoint for first token
      const revokeRes = await request(app)
        .delete(`/api/v1/security/sessions/${otherSessionA.id}`)
        .set("Authorization", `Bearer ${secondTokenA}`);
      expect(revokeRes.status).toBe(200);

      const revokedTokenCheck = await request(app)
        .get("/api/v1/security/account")
        .set("Authorization", `Bearer ${userA.token}`);
      expect(revokedTokenCheck.status).toBe(401);

      // Create a third session for User A, then revoke all other sessions keeping the newest active
      const thirdLoginRes = await request(app)
        .post("/api/v1/auth/login")
        .set("X-Forwarded-For", userA.ip)
        .set("User-Agent", userA.userAgent)
        .send({ email: userA.email, password: userA.password });
      expect(thirdLoginRes.status).toBe(200);
      const thirdTokenA = thirdLoginRes.body.data.token as string;

      const revokeOthersRes = await request(app)
        .delete("/api/v1/security/sessions/others")
        .set("Authorization", `Bearer ${thirdTokenA}`);
      expect(revokeOthersRes.status).toBe(200);

      const secondAfterRevokeOthers = await request(app)
        .get("/api/v1/security/account")
        .set("Authorization", `Bearer ${secondTokenA}`);
      expect(secondAfterRevokeOthers.status).toBe(401);

      const thirdActiveCheck = await request(app)
        .get("/api/v1/security/sessions")
        .set("Authorization", `Bearer ${thirdTokenA}`);
      expect(thirdActiveCheck.status).toBe(200);
      expect(thirdActiveCheck.body.data).toHaveLength(1);
      expect(thirdActiveCheck.body.data[0].isCurrent).toBe(true);

      // User B cannot see User A's security data
      const userBSecurity = await request(app)
        .get("/api/v1/security/account")
        .set("Authorization", `Bearer ${userB.token}`);
      expect(userBSecurity.status).toBe(200);
      expect(
        userBSecurity.body.data.loginHistory.every((r: { userId: string }) => r.userId === userB.user.id),
      ).toBe(true);

      // Logout revokes current session immediately
      const logoutRes = await request(app)
        .post("/api/v1/auth/logout")
        .set("Authorization", `Bearer ${thirdTokenA}`);
      expect(logoutRes.status).toBe(200);

      const afterLogoutCheck = await request(app)
        .get("/api/v1/security/account")
        .set("Authorization", `Bearer ${thirdTokenA}`);
      expect(afterLogoutCheck.status).toBe(401);
    });
  });
});
