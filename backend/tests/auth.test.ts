import crypto from "node:crypto";
import express from "express";
import jwt from "jsonwebtoken";
import bcrypt from "bcryptjs";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    user: {
      findUnique: vi.fn(),
      create: vi.fn(),
      deleteMany: vi.fn(),
    },
    loginRecord: {
      count: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
    },
    trustedDevice: {
      findFirst: vi.fn(),
      upsert: vi.fn(),
      update: vi.fn(),
    },
    loginChallenge: {
      create: vi.fn(),
      delete: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    session: {
      create: vi.fn(),
      findUnique: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      deleteMany: vi.fn(),
    },
  },
}));

const { sendLoginOtpMock } = vi.hoisted(() => ({ sendLoginOtpMock: vi.fn() }));
const { lookupIpLocationMock } = vi.hoisted(() => ({ lookupIpLocationMock: vi.fn() }));

vi.mock("../src/config/prisma.js", () => ({ default: prismaMock }));
vi.mock("../src/services/email.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/services/email.service.js")>()),
  sendLoginOtp: sendLoginOtpMock,
}));
vi.mock("../src/services/geolocation.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/services/geolocation.service.js")>()),
  lookupIpLocation: lookupIpLocationMock,
}));

import {
  getLoginTheme,
  loginUser as loginUserService,
  registerUser as registerUserService,
  verifyLoginOtp as verifyLoginOtpService,
  type LoginMetadata,
} from "../src/services/auth.service.js";
import { resolveTrustProxySetting } from "../src/app.js";
import {
  classifyProxyDiagnosticIp,
  CLOUDFLARE_PROXY_CIDRS,
  getEquivalentIpRepresentations,
  isCloudflareProxyIp,
  isPrivateOrLocalIp,
  normalizeIpAddress,
} from "../src/services/geolocation.service.js";
import { requireAuth } from "../src/middleware/auth.js";
import {
  authRateLimiter,
  forgotPasswordRateLimiter,
  passwordResetVerifyRateLimiter,
  resolveRateLimitIp,
} from "../src/middleware/rateLimiter.js";
import authRoutes from "../src/routes/auth.routes.js";
import { OtpEmailDeliveryError } from "../src/services/email.service.js";

const TEST_SECRET = "test-secret-for-authentication-tests-only-32";
const TEST_PASSWORD = "correct horse battery staple";
const TEST_CLIENT_IP = "203.0.113.200";

function withTestClientIp(metadata: LoginMetadata = {}): LoginMetadata {
  return { ipAddress: TEST_CLIENT_IP, ...metadata };
}

function loginUser(input: unknown, metadata?: LoginMetadata) {
  return loginUserService(input, withTestClientIp(metadata));
}

function registerUser(input: unknown, metadata?: LoginMetadata) {
  return registerUserService(input, withTestClientIp(metadata));
}

function verifyLoginOtp(input: unknown, metadata?: LoginMetadata) {
  return verifyLoginOtpService(input, withTestClientIp(metadata));
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.JWT_SECRET = TEST_SECRET;
  process.env.NODE_ENV = "test";
  delete process.env.DEV_OTP_ENABLED;
  delete process.env.DEV_OTP_RECIPIENT;
  sendLoginOtpMock.mockResolvedValue(undefined);
  lookupIpLocationMock.mockResolvedValue({});
  prismaMock.loginRecord.count.mockResolvedValue(0);
  prismaMock.loginRecord.findFirst.mockResolvedValue(null);
  prismaMock.loginRecord.create.mockResolvedValue({});
  prismaMock.trustedDevice.findFirst.mockResolvedValue(null);
  prismaMock.trustedDevice.upsert.mockResolvedValue({});
  prismaMock.trustedDevice.update.mockResolvedValue({});
  prismaMock.loginChallenge.updateMany.mockResolvedValue({ count: 1 });
  prismaMock.loginChallenge.update.mockResolvedValue({});
  prismaMock.session.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    id: "mock-session-id",
    userId: data.userId ?? "user-1",
    ipAddress: data.ipAddress ?? null,
    userAgent: data.userAgent ?? null,
    browser: data.browser ?? null,
    operatingSystem: data.operatingSystem ?? null,
    deviceType: data.deviceType ?? null,
    createdAt: new Date(),
    lastSeenAt: new Date(),
    expiresAt: new Date(Date.now() + 3600_000),
    revokedAt: null,
  }));
  prismaMock.session.findUnique.mockResolvedValue({
    id: "mock-session-id",
    userId: "user-1",
    revokedAt: null,
    expiresAt: new Date(Date.now() + 3600_000),
    lastSeenAt: new Date(),
  });
});

describe("authentication", () => {
  it("preserves manual theme choices and uses a stable legacy fallback for AUTO", () => {
    expect(getLoginTheme("LIGHT")).toBe("LIGHT");
    expect(getLoginTheme("DARK")).toBe("DARK");
    expect(getLoginTheme("AUTO")).toBe("DARK");
  });

  it("keeps new-device OTP verification required and sends to the registered email", async () => {
    const user = {
      id: "local-user", name: "Local Learner", email: "local@example.test",
      passwordHash: await bcrypt.hash(TEST_PASSWORD, 12), plan: "FREE", theme: "AUTO",
    };
    prismaMock.user.findUnique.mockResolvedValue(user);
    prismaMock.loginChallenge.create.mockResolvedValue({ id: "local-challenge" });
    process.env.NODE_ENV = "production";
    process.env.DEV_OTP_ENABLED = "true";

    const result = await loginUser({ email: user.email, password: TEST_PASSWORD });

    expect(result).toMatchObject({ verificationRequired: true, challengeId: "local-challenge" });
    expect(result).not.toHaveProperty("token");
    expect(result).not.toHaveProperty("code");
    expect(JSON.stringify(result)).not.toMatch(/otp|\b\d{6}\b/iu);
    expect(sendLoginOtpMock).toHaveBeenCalledWith(user.email, user.name, expect.stringMatching(/^\d{6}$/u));
  });

  it("requires OTP on a trusted device when the sign-in location is new", async () => {
    const user = {
      id: "location-user", name: "Location Learner", email: "location@example.test",
      passwordHash: await bcrypt.hash(TEST_PASSWORD, 12), plan: "FREE", theme: "AUTO",
    };
    prismaMock.user.findUnique.mockResolvedValue(user);
    prismaMock.trustedDevice.findFirst.mockResolvedValue({ id: "trusted-device-1" });
    prismaMock.loginChallenge.create.mockResolvedValue({ id: "location-challenge" });
    lookupIpLocationMock.mockResolvedValue({ city: "Paris", state: "Ile-de-France", country: "France" });

    const result = await loginUser(
      { email: user.email, password: TEST_PASSWORD },
      { ipAddress: "203.0.113.10", userAgent: "Chrome/131.0.0.0" },
    );

    expect(result).toMatchObject({ verificationRequired: true, challengeId: "location-challenge" });
    expect(prismaMock.trustedDevice.update).not.toHaveBeenCalled();
    expect(sendLoginOtpMock).toHaveBeenCalledWith(user.email, user.name, expect.stringMatching(/^\d{6}$/u));
    expect(prismaMock.loginRecord.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        userId: user.id, successful: true, city: "Paris", region: "Ile-de-France", country: "France",
      }),
    }));
  });

  it("returns an OTP challenge without returning the code from the login API", async () => {
    const user = {
      id: "http-user", name: "HTTP Learner", email: "http@example.test",
      passwordHash: await bcrypt.hash(TEST_PASSWORD, 12), plan: "FREE", theme: "AUTO",
    };
    prismaMock.user.findUnique.mockResolvedValue(user);
    prismaMock.loginChallenge.create.mockResolvedValue({ id: "http-challenge" });
    sendLoginOtpMock.mockImplementation(async (_email: string, _name: string, code: string) => {
      expect(code).toMatch(/^\d{6}$/u);
    });
    const app = express();
    app.use(express.json());
    app.use("/auth", authRoutes);

    const response = await request(app).post("/auth/login").send({ email: user.email, password: TEST_PASSWORD });

    expect(response.status).toBe(202);
    expect(response.body.data).toMatchObject({ verificationRequired: true, challengeId: "http-challenge" });
    expect(JSON.stringify(response.body)).not.toMatch(/\b\d{6}\b/u);
    expect(response.body.data).not.toHaveProperty("token");
    expect(sendLoginOtpMock).toHaveBeenCalledWith(user.email, user.name, expect.stringMatching(/^\d{6}$/u));
  });

  it("returns the authenticated user's current email and role from the profile endpoint", async () => {
    const profile = {
      id: "profile-admin",
      name: "Profile Admin",
      username: "profile_admin",
      email: "profile-admin@example.test",
      plan: "FREE",
      role: "ADMIN",
    };
    prismaMock.user.findUnique.mockResolvedValue(profile);
    prismaMock.session.findUnique.mockResolvedValue({
      id: "mock-session-id",
      userId: profile.id,
      revokedAt: null,
      expiresAt: new Date(Date.now() + 3600_000),
      lastSeenAt: new Date(),
    });
    const token = jwt.sign({ sub: profile.id, sid: "mock-session-id" }, TEST_SECRET);
    const app = express();
    app.use(express.json());
    app.use("/auth", authRoutes);

    const response = await request(app)
      .get("/auth/me")
      .set("Authorization", `Bearer ${token}`);

    expect(response.status).toBe(200);
    expect(response.body.data.user).toEqual(profile);
    expect(prismaMock.user.findUnique).toHaveBeenCalledWith({
      where: { id: profile.id },
      select: { id: true, name: true, username: true, email: true, plan: true, role: true },
    });
  });

  it("requires authentication before returning the current profile", async () => {
    const app = express();
    app.use("/auth", authRoutes);

    const response = await request(app).get("/auth/me");

    expect(response.status).toBe(401);
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled();
  });

  it("keeps OTP verification mandatory in production when DEV_OTP_ENABLED is true", async () => {
    const user = {
      id: "production-user", name: "Production Learner", email: "production@example.test",
      passwordHash: await bcrypt.hash(TEST_PASSWORD, 12), plan: "FREE", theme: "AUTO",
    };
    process.env.NODE_ENV = "production";
    process.env.DEV_OTP_ENABLED = "true";
    prismaMock.user.findUnique.mockResolvedValue(user);
    prismaMock.loginChallenge.create.mockResolvedValue({ id: "production-challenge" });
    sendLoginOtpMock.mockResolvedValue({ deliveredTo: user.email });

    const result = await loginUser({ email: user.email, password: TEST_PASSWORD });

    expect(result).toMatchObject({ verificationRequired: true, challengeId: "production-challenge" });
    expect(result).not.toHaveProperty("token");
    expect(JSON.stringify(result)).not.toMatch(/\b\d{6}\b/u);
    expect(result).not.toHaveProperty("code");
    expect(sendLoginOtpMock).toHaveBeenCalledWith(user.email, user.name, expect.stringMatching(/^\d{6}$/u));
  });

  it("returns a sanitized SMTP authentication error without exposing SMTP details or the OTP", async () => {
    const user = {
      id: "smtp-auth-user", name: "SMTP Learner", email: "smtp-auth@example.test",
      passwordHash: await bcrypt.hash(TEST_PASSWORD, 12), plan: "FREE", theme: "AUTO",
    };
    prismaMock.user.findUnique.mockResolvedValue(user);
    prismaMock.loginChallenge.create.mockResolvedValue({ id: "smtp-auth-challenge" });
    prismaMock.loginChallenge.delete.mockResolvedValue({});
    sendLoginOtpMock.mockRejectedValue(new OtpEmailDeliveryError("OTP_SMTP_AUTH_FAILED"));
    const app = express();
    app.use(express.json());
    app.use("/auth", authRoutes);

    const response = await request(app).post("/auth/login").send({ email: user.email, password: TEST_PASSWORD });

    expect(response.status).toBe(503);
    expect(response.body.message).toContain("could not authenticate");
    expect(JSON.stringify(response.body)).not.toMatch(/EAUTH|mock-app-password|\b\d{6}\b/u);
    expect(response.body).not.toHaveProperty("data.token");
  });

  it("returns 503 when OTP delivery is unavailable instead of issuing a login token", async () => {
    const user = {
      id: "delivery-user", name: "Delivery Learner", email: "delivery@example.test",
      passwordHash: await bcrypt.hash(TEST_PASSWORD, 12), plan: "FREE", theme: "AUTO",
    };
    prismaMock.user.findUnique.mockResolvedValue(user);
    prismaMock.loginChallenge.create.mockResolvedValue({ id: "delivery-challenge" });
    prismaMock.loginChallenge.delete.mockResolvedValue({});
    sendLoginOtpMock.mockRejectedValue(new OtpEmailDeliveryError("OTP_EMAIL_NOT_CONFIGURED"));
    const app = express();
    app.use(express.json());
    app.use("/auth", authRoutes);

    const response = await request(app).post("/auth/login").send({ email: user.email, password: TEST_PASSWORD });

    expect(response.status).toBe(503);
    expect(response.body).not.toHaveProperty("data.token");
  });

  it("rejects an incorrect password before sending an OTP", async () => {
    const user = {
      id: "password-user", name: "Password Learner", email: "password@example.test",
      passwordHash: await bcrypt.hash(TEST_PASSWORD, 12), plan: "FREE", theme: "AUTO",
    };
    prismaMock.user.findUnique.mockResolvedValue(user);

    await expect(loginUser({ email: user.email, password: "wrong password" }))
      .rejects.toThrow("INVALID_CREDENTIALS");
    expect(sendLoginOtpMock).not.toHaveBeenCalled();
    expect(prismaMock.loginRecord.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ userId: user.id, event: "INVALID_PASSWORD", successful: false }),
    }));
  });

  it("enforces a per-account OTP resend cooldown", async () => {
    const user = {
      id: "cooldown-user", name: "Cooldown Learner", email: "cooldown@example.test",
      passwordHash: await bcrypt.hash(TEST_PASSWORD, 12), plan: "FREE", theme: "AUTO",
    };
    prismaMock.user.findUnique.mockResolvedValue(user);
    prismaMock.loginRecord.findFirst.mockResolvedValue({ id: "recent-otp" });

    await expect(loginUser({ email: user.email, password: TEST_PASSWORD })).rejects.toThrow("OTP_COOLDOWN");
    expect(sendLoginOtpMock).not.toHaveBeenCalled();
    expect(prismaMock.loginChallenge.create).not.toHaveBeenCalled();
  });

  it("invalidates pending challenges when a replacement OTP is issued", async () => {
    const user = {
      id: "supersede-user", name: "New Code Learner", email: "new-code@example.test",
      passwordHash: await bcrypt.hash(TEST_PASSWORD, 12), plan: "FREE", theme: "AUTO",
    };
    prismaMock.user.findUnique.mockResolvedValue(user);
    prismaMock.loginChallenge.create.mockResolvedValue({ id: "replacement-challenge" });

    const result = await loginUser({ email: user.email, password: TEST_PASSWORD });

    expect(result).toMatchObject({ verificationRequired: true, challengeId: "replacement-challenge" });
    expect(prismaMock.loginChallenge.updateMany).toHaveBeenCalledWith({
      where: { userId: user.id, id: { not: "replacement-challenge" }, verifiedAt: null, expiresAt: { gt: expect.any(Date) }, attempts: { lt: 5 } },
      data: { attempts: 5 },
    });
  });

  it("rejects expired, exhausted, and replayed OTP challenges", async () => {
    const user = {
      id: "otp-safety-user", name: "OTP Learner", email: "otp-safety@example.test",
      passwordHash: await bcrypt.hash(TEST_PASSWORD, 12), plan: "FREE", theme: "LIGHT",
    };
    prismaMock.user.findUnique.mockResolvedValue(user);
    prismaMock.loginChallenge.create.mockResolvedValue({ id: "single-use-challenge" });
    const login = await loginUser({ email: user.email, password: TEST_PASSWORD });
    if (!login.verificationRequired) throw new Error("Expected a verification challenge.");
    const code = sendLoginOtpMock.mock.calls[0][2] as string;
    const challengeData = prismaMock.loginChallenge.create.mock.calls[0][0].data as Record<string, unknown>;
    const challenge = {
      ...challengeData, id: "single-use-challenge", attempts: 0, verifiedAt: null,
      expiresAt: new Date(Date.now() + 60_000), user,
    };
    prismaMock.loginChallenge.findUnique.mockResolvedValue(challenge);
    prismaMock.loginChallenge.updateMany
      .mockResolvedValueOnce({ count: 1 }) // verifyLoginOtp #1: mark verified
      .mockResolvedValueOnce({ count: 0 }); // verifyLoginOtp #2: replay rejected

    const verified = await verifyLoginOtp({ challengeId: login.challengeId, code, trustDevice: false });
    expect(verified.themePreference).toBe("LIGHT");
    expect(verified.theme).toBe("LIGHT");
    expect(verified.user.role).toBe("USER");
    expect(jwt.verify(verified.token, TEST_SECRET)).toMatchObject({ sub: user.id });
    await expect(verifyLoginOtp({ challengeId: login.challengeId, code, trustDevice: false })).rejects.toThrow("OTP_CHALLENGE_INVALID");

    prismaMock.loginChallenge.findUnique.mockResolvedValueOnce({ ...challenge, expiresAt: new Date(Date.now() - 1) });
    await expect(verifyLoginOtp({ challengeId: login.challengeId, code, trustDevice: false })).rejects.toThrow("OTP_CHALLENGE_INVALID");
    prismaMock.loginChallenge.findUnique.mockResolvedValueOnce({ ...challenge, attempts: 5 });
    await expect(verifyLoginOtp({ challengeId: login.challengeId, code, trustDevice: false })).rejects.toThrow("OTP_CHALLENGE_INVALID");
  });

  it("sends registration OTP to the entered address and requires verification", async () => {
    process.env.NODE_ENV = "development";
    process.env.DEV_OTP_ENABLED = "true";
    let storedUser: Record<string, unknown> | null = null;
    let storedChallenge: Record<string, unknown> | null = null;
    prismaMock.user.findUnique.mockImplementation(async ({ where }: { where: { email: string } }) =>
      storedUser && storedUser.email === where.email ? storedUser : null,
    );
    prismaMock.user.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
      storedUser = {
        id: "user-1", name: data.name, email: data.email,
        passwordHash: data.passwordHash, plan: "FREE", theme: "AUTO", createdAt: new Date(),
      };
      return storedUser;
    });
    prismaMock.loginChallenge.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
      storedChallenge = { id: "challenge-1", ...data };
      return storedChallenge;
    });
    prismaMock.loginChallenge.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
      storedChallenge && storedChallenge.id === where.id
        ? { ...storedChallenge, user: storedUser }
        : null,
    );

    const result = await registerUser({
      name: "Test Learner",
      email: "Learner@example.test",
      password: TEST_PASSWORD,
    });

    expect(storedUser?.email).toBe("learner@example.test");
    expect(storedUser?.passwordHash).not.toBe(TEST_PASSWORD);
    await expect(
      bcrypt.compare(TEST_PASSWORD, storedUser?.passwordHash as string),
    ).resolves.toBe(true);
    expect(result).toMatchObject({ verificationRequired: true, challengeId: "challenge-1" });
    expect(result).not.toHaveProperty("token");
    expect(prismaMock.user.deleteMany).not.toHaveBeenCalled();
    expect(sendLoginOtpMock).toHaveBeenCalledWith("learner@example.test", "Test Learner", expect.any(String));

    const validCode = sendLoginOtpMock.mock.calls[0][2] as string;
    const invalidCode = validCode === "000000" ? "000001" : "000000";
    await expect(verifyLoginOtp({
      challengeId: "challenge-1", code: invalidCode, trustDevice: false,
    })).rejects.toThrow("OTP_INVALID");

    const verified = await verifyLoginOtp({
      challengeId: "challenge-1",
      code: validCode,
      trustDevice: true,
    });
    expect(jwt.verify(verified.token, TEST_SECRET)).toMatchObject({
      sub: "user-1",
    });
    expect(prismaMock.trustedDevice.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { userId_deviceHash: { userId: "user-1", deviceHash: expect.any(String) } },
      create: expect.objectContaining({ userId: "user-1", deviceHash: expect.any(String) }),
    }));
  });

  it("removes only the new account after OTP delivery fails so the same email can retry", async () => {
    const users = new Map<string, Record<string, unknown>>();
    let nextUserId = 0;
    let nextChallengeId = 0;
    const deliveryError = new OtpEmailDeliveryError("OTP_RECIPIENT_REJECTED", 403);
    prismaMock.user.findUnique.mockImplementation(async ({ where }: { where: { email: string } }) =>
      users.get(where.email) ?? null,
    );
    prismaMock.user.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
      const user = {
        id: `user-${++nextUserId}`, name: data.name, email: data.email,
        passwordHash: data.passwordHash, plan: "FREE", theme: "AUTO", createdAt: new Date(),
      };
      users.set(String(user.email), user);
      return user;
    });
    prismaMock.user.deleteMany.mockImplementation(async ({ where }: { where: { id: string } }) => {
      const user = [...users.values()].find((candidate) => candidate.id === where.id);
      if (user) users.delete(String(user.email));
      return { count: user ? 1 : 0 };
    });
    prismaMock.loginChallenge.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
      id: `challenge-${++nextChallengeId}`, ...data,
    }));
    prismaMock.loginChallenge.delete.mockResolvedValue({});
    sendLoginOtpMock.mockRejectedValueOnce(deliveryError).mockResolvedValueOnce(undefined);

    const input = { name: "Retry Learner", email: "retry@example.test", password: TEST_PASSWORD };
    await expect(registerUser(input)).rejects.toBe(deliveryError);
    expect([...users.values()]).toHaveLength(0);
    expect(prismaMock.user.deleteMany).toHaveBeenCalledWith({ where: { id: "user-1" } });

    const retryResult = await registerUser(input);
    expect(retryResult).toMatchObject({ verificationRequired: true, challengeId: "challenge-2" });
    expect([...users.values()]).toHaveLength(1);
    expect([...users.values()][0].id).toBe("user-2");
  });

  it("returns a useful sanitized recipient error and removes the pending registration", async () => {
    const user = {
      id: "resend-user", name: "Resend Learner", username: "resend_learner", email: "resend@example.test",
      passwordHash: await bcrypt.hash(TEST_PASSWORD, 12), plan: "FREE", theme: "AUTO", createdAt: new Date(),
    };
    prismaMock.user.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(user);
    prismaMock.user.create.mockResolvedValue(user);
    prismaMock.user.deleteMany.mockResolvedValue({ count: 1 });
    prismaMock.loginChallenge.create.mockResolvedValue({ id: "resend-challenge" });
    prismaMock.loginChallenge.delete.mockResolvedValue({});
    sendLoginOtpMock.mockRejectedValue(new OtpEmailDeliveryError("OTP_RECIPIENT_REJECTED", 403));
    const app = express();
    app.use(express.json());
    app.use("/auth", authRoutes);

    const response = await request(app).post("/auth/register").send({
      name: user.name, email: user.email, password: TEST_PASSWORD,
    });

    expect(response.status).toBe(502);
    expect(response.body.message).toContain("rejected this recipient");
    expect(response.body.message).toContain("will not redirect OTPs");
    expect(JSON.stringify(response.body)).not.toMatch(/\b\d{6}\b/u);
    expect(prismaMock.user.deleteMany).toHaveBeenCalledWith({ where: { id: user.id } });
  });

  it("allows only a password-matched existing unverified account to retry OTP delivery", async () => {
    const user = {
      id: "unverified-user", name: "Retry Learner", username: "retry_learner", email: "retry-existing@example.test",
      passwordHash: await bcrypt.hash(TEST_PASSWORD, 12), plan: "FREE", theme: "AUTO", createdAt: new Date(),
    };
    prismaMock.user.findUnique.mockResolvedValue(user);
    prismaMock.loginRecord.findFirst.mockResolvedValue(null);
    prismaMock.loginChallenge.create.mockResolvedValue({ id: "retry-existing-challenge" });
    const deliveryError = new OtpEmailDeliveryError("OTP_RECIPIENT_REJECTED", 403);
    sendLoginOtpMock.mockRejectedValueOnce(deliveryError).mockResolvedValueOnce({ deliveredTo: user.email });

    await expect(registerUser({
      name: user.name, email: user.email, password: "incorrect password",
    })).rejects.toThrow("EMAIL_ALREADY_REGISTERED");
    expect(sendLoginOtpMock).not.toHaveBeenCalled();

    await expect(registerUser({
      name: user.name, email: user.email, password: TEST_PASSWORD,
    })).rejects.toBe(deliveryError);
    expect(prismaMock.user.deleteMany).not.toHaveBeenCalled();

    const result = await registerUser({
      name: user.name, email: user.email, password: TEST_PASSWORD,
    });

    expect(result).toMatchObject({ verificationRequired: true, challengeId: "retry-existing-challenge" });
    expect(result).not.toHaveProperty("token");
    expect(prismaMock.user.create).not.toHaveBeenCalled();
    expect(prismaMock.user.deleteMany).not.toHaveBeenCalled();
    expect(sendLoginOtpMock).toHaveBeenCalledTimes(2);
  });

  it("does not allow registration retry to replace an already verified account", async () => {
    const user = {
      id: "verified-user", name: "Verified Learner", email: "verified@example.test",
      passwordHash: await bcrypt.hash(TEST_PASSWORD, 12), plan: "FREE", theme: "AUTO",
    };
    prismaMock.user.findUnique.mockResolvedValue(user);
    prismaMock.loginRecord.findFirst.mockResolvedValue({ id: "verified-login" });

    await expect(registerUser({
      name: user.name, email: user.email, password: TEST_PASSWORD,
    })).rejects.toThrow("EMAIL_ALREADY_REGISTERED");

    expect(sendLoginOtpMock).not.toHaveBeenCalled();
    expect(prismaMock.user.create).not.toHaveBeenCalled();
  });

  it("preserves the OTP delivery error if registration cleanup fails", async () => {
    const user = {
      id: "user-cleanup-failure", name: "Cleanup Learner", email: "cleanup@example.test",
      passwordHash: await bcrypt.hash(TEST_PASSWORD, 12), plan: "FREE", theme: "AUTO", createdAt: new Date(),
    };
    const deliveryError = new Error("email provider unavailable");
    prismaMock.user.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(user);
    prismaMock.user.create.mockResolvedValue(user);
    prismaMock.loginChallenge.create.mockResolvedValue({ id: "challenge-cleanup-failure" });
    prismaMock.loginChallenge.delete.mockResolvedValue({});
    prismaMock.user.deleteMany.mockRejectedValue(new Error("database cleanup unavailable"));
    sendLoginOtpMock.mockRejectedValueOnce(deliveryError);

    await expect(registerUser({
      name: user.name, email: user.email, password: TEST_PASSWORD,
    })).rejects.toBe(deliveryError);
    expect(prismaMock.user.deleteMany).toHaveBeenCalledWith({ where: { id: user.id } });
  });

  it("rejects duplicate registration and invalid credentials", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ id: "existing-user" });
    await expect(
      registerUser({
        name: "Test Learner",
        email: "learner@example.test",
        password: TEST_PASSWORD,
      }),
    ).rejects.toThrow("EMAIL_ALREADY_REGISTERED");

    prismaMock.user.findUnique.mockResolvedValue(null);
    await expect(
      loginUser({ email: "missing@example.test", password: TEST_PASSWORD }),
    ).rejects.toThrow("INVALID_CREDENTIALS");
  });

  it("rejects unauthorized requests and accepts a valid signed token", async () => {
    const app = express();
    app.get("/protected", requireAuth, (req, res) => {
      res.json({ userId: req.userId });
    });

    const unauthenticated = await request(app).get("/protected");
    expect(unauthenticated.status).toBe(401);

    const invalid = await request(app)
      .get("/protected")
      .set("Authorization", "Bearer invalid-token");
    expect(invalid.status).toBe(401);

    const token = jwt.sign({ sub: "user-1", sid: "mock-session-id" }, TEST_SECRET);
    const authenticated = await request(app)
      .get("/protected")
      .set("Authorization", `Bearer ${token}`);
    expect(authenticated.status).toBe(200);
    expect(authenticated.body.userId).toBe("user-1");
  });

  it("includes the database user role in verifyLoginOtp and trusted-device loginUser responses", async () => {
    const adminUser = {
      id: "admin-role-user",
      name: "Admin User",
      username: "admin_role",
      email: "admin-role@example.test",
      passwordHash: await bcrypt.hash(TEST_PASSWORD, 12),
      plan: "PRO",
      theme: "DARK",
      role: "ADMIN",
    };
    prismaMock.user.findUnique.mockResolvedValue(adminUser);
    prismaMock.loginChallenge.create.mockResolvedValue({ id: "admin-role-challenge" });

    const otpLogin = await loginUser({ email: adminUser.email, password: TEST_PASSWORD });
    if (!otpLogin.verificationRequired) throw new Error("Expected a verification challenge.");
    const otpCode = sendLoginOtpMock.mock.calls[0][2] as string;
    const challengeData = prismaMock.loginChallenge.create.mock.calls[0][0].data as Record<string, unknown>;
    prismaMock.loginChallenge.findUnique.mockResolvedValueOnce({
      ...challengeData,
      id: "admin-role-challenge",
      attempts: 0,
      verifiedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
      user: adminUser,
    });
    prismaMock.loginChallenge.updateMany.mockResolvedValueOnce({ count: 1 });

    const verified = await verifyLoginOtp({ challengeId: otpLogin.challengeId, code: otpCode, trustDevice: true });
    expect(verified.user.role).toBe("ADMIN");

    prismaMock.trustedDevice.findFirst.mockResolvedValueOnce({
      id: "td-1",
      userId: adminUser.id,
      tokenHash: "hash",
      trustedUntil: new Date(Date.now() + 60_000),
      revokedAt: null,
    });
    prismaMock.loginRecord.findFirst.mockResolvedValueOnce(null);
    const trustedLogin = await loginUser(
      { email: adminUser.email, password: TEST_PASSWORD },
      { deviceToken: "trusted-device-token" },
    );
    expect(trustedLogin.verificationRequired).toBe(false);
    if (!trustedLogin.verificationRequired) {
      expect(trustedLogin.user.role).toBe("ADMIN");
    }
  });

  describe("IP normalization, OTP context binding, and proxy behavior", () => {
    it("normalizes IPv4, IPv4-mapped IPv6, and RFC 5952 IPv6 addresses consistently", () => {
      expect(normalizeIpAddress("::ffff:203.0.113.10")).toBe("203.0.113.10");
      expect(normalizeIpAddress(" ::FFFF:203.0.113.10 ")).toBe("203.0.113.10");
      expect(normalizeIpAddress("0:0:0:0:0:ffff:203.0.113.10")).toBe("203.0.113.10");
      expect(normalizeIpAddress("::ffff:cb00:710a")).toBe("203.0.113.10");
      expect(normalizeIpAddress("203.0.113.10:54321")).toBe("203.0.113.10");
      expect(normalizeIpAddress("[::ffff:203.0.113.10]:443")).toBe("203.0.113.10");
      expect(normalizeIpAddress("2001:0DB8:0000:0000:0000:0000:0000:0001")).toBe("2001:db8::1");
      expect(normalizeIpAddress("::ffff:127.0.0.1")).toBe("127.0.0.1");
      expect(normalizeIpAddress("unknown")).toBeNull();
      expect(normalizeIpAddress("   ")).toBeNull();
      expect(isPrivateOrLocalIp("::FFFF:127.0.0.1")).toBe(true);
      expect(isPrivateOrLocalIp("0:0:0:0:0:ffff:10.0.0.5")).toBe(true);
    });

    it("rejects OTP requests and registration when the client IP is missing", async () => {
      const user = {
        id: "missing-ip-user",
        name: "Missing IP Learner",
        username: "missing_ip",
        email: "missing-ip@example.test",
        passwordHash: await bcrypt.hash(TEST_PASSWORD, 12),
        plan: "FREE",
        theme: "AUTO",
      };
      prismaMock.user.findUnique.mockResolvedValue(user);

      await expect(loginUserService(
        { email: user.email, password: TEST_PASSWORD },
        { userAgent: "Chrome/131.0.0.0" },
      )).rejects.toThrow("CLIENT_IP_UNAVAILABLE");
      await expect(registerUserService({
        name: "Missing IP Learner",
        email: "new-missing-ip@example.test",
        password: TEST_PASSWORD,
      }, { userAgent: "Chrome/131.0.0.0" })).rejects.toThrow("CLIENT_IP_UNAVAILABLE");

      expect(prismaMock.loginChallenge.create).not.toHaveBeenCalled();
      expect(prismaMock.user.create).not.toHaveBeenCalled();
      expect(sendLoginOtpMock).not.toHaveBeenCalled();
    });

    it("rejects OTP requests when the client IP is malformed", async () => {
      const user = {
        id: "malformed-ip-user",
        name: "Malformed IP Learner",
        username: "malformed_ip",
        email: "malformed-ip@example.test",
        passwordHash: await bcrypt.hash(TEST_PASSWORD, 12),
        plan: "FREE",
        theme: "AUTO",
      };
      prismaMock.user.findUnique.mockResolvedValue(user);

      await expect(loginUserService(
        { email: user.email, password: TEST_PASSWORD },
        { ipAddress: "not-an-ip", userAgent: "Chrome/131.0.0.0" },
      )).rejects.toThrow("CLIENT_IP_UNAVAILABLE");

      expect(prismaMock.loginChallenge.create).not.toHaveBeenCalled();
      expect(sendLoginOtpMock).not.toHaveBeenCalled();
    });

    it("rejects OTP verification without a valid client IP, including two different malformed IPs for the same User-Agent", async () => {
      const input = { challengeId: "no-ip-challenge", code: "123456", trustDevice: false };
      const userAgent = "Chrome/131.0.0.0";
      const challenge = {
        id: "no-ip-challenge",
        userId: "no-ip-user",
        ipAddress: "203.0.113.10",
        deviceHash: "unused-device-hash",
        attempts: 0,
        verifiedAt: null,
        expiresAt: new Date(Date.now() + 60_000),
        user: { id: "no-ip-user" },
      };
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      prismaMock.loginChallenge.findUnique.mockResolvedValue(challenge);
      const invalidMetadata: LoginMetadata[] = [
        { userAgent },
        { ipAddress: "not-an-ip", userAgent },
        { ipAddress: "also-not-an-ip", userAgent },
      ];

      for (const metadata of invalidMetadata) {
        await expect(verifyLoginOtpService(input, metadata)).rejects.toThrow("CLIENT_IP_UNAVAILABLE");
      }

      expect(prismaMock.loginChallenge.findUnique).toHaveBeenCalledTimes(invalidMetadata.length);
      expect(prismaMock.loginChallenge.updateMany).not.toHaveBeenCalled();
      expect(prismaMock.loginRecord.create).toHaveBeenCalledTimes(invalidMetadata.length);
      expect(JSON.stringify(warnSpy.mock.calls)).not.toContain("not-an-ip");
      expect(JSON.stringify(warnSpy.mock.calls)).not.toContain("also-not-an-ip");
      expect(JSON.stringify(warnSpy.mock.calls)).not.toContain(userAgent);
      warnSpy.mockRestore();
    });

    it("rejects malformed legacy challenge IPs without logging address or User-Agent values", async () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const userAgent = "Chrome/131.0.0.0";
      const code = "123456";
      const malformedIp = "not-an-ip";
      const challengeId = "malformed-legacy-ip-challenge";
      const malformedChallenge = {
        id: challengeId,
        userId: "legacy-ip-user",
        codeHash: crypto.createHmac("sha256", TEST_SECRET).update(code).digest("hex"),
        deviceHash: crypto.createHash("sha256").update(`${userAgent}|${malformedIp}`).digest("hex"),
        ipAddress: malformedIp,
        browser: "Chrome 131.0.0.0",
        operatingSystem: "Unknown",
        deviceType: "Desktop",
        deviceModel: null,
        attempts: 0,
        verifiedAt: null,
        expiresAt: new Date(Date.now() + 60_000),
        user: { id: "legacy-ip-user" },
      };

      for (const metadata of [{ userAgent }, { ipAddress: "also-not-an-ip", userAgent }]) {
        prismaMock.loginChallenge.findUnique.mockResolvedValueOnce(malformedChallenge);
        await expect(verifyLoginOtpService(
          { challengeId, code, trustDevice: false },
          metadata,
        )).rejects.toThrow("CLIENT_IP_UNAVAILABLE");
      }

      prismaMock.loginChallenge.findUnique.mockResolvedValueOnce(malformedChallenge);
      await expect(verifyLoginOtpService(
        { challengeId, code, trustDevice: false },
        { ipAddress: "203.0.113.10", userAgent },
      )).rejects.toThrow("OTP_DEVICE_MISMATCH");

      expect(prismaMock.loginChallenge.updateMany).not.toHaveBeenCalled();
      expect(prismaMock.loginRecord.create).toHaveBeenCalledTimes(3);
      expect(prismaMock.loginRecord.create).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ userId: "legacy-ip-user", event: "OTP_DEVICE_MISMATCH", successful: false }),
      }));
      expect(JSON.stringify(warnSpy.mock.calls)).not.toContain(malformedIp);
      expect(JSON.stringify(warnSpy.mock.calls)).not.toContain("203.0.113.10");
      expect(JSON.stringify(warnSpy.mock.calls)).not.toContain(userAgent);
      expect(JSON.stringify(warnSpy.mock.calls)).not.toContain(code);
      warnSpy.mockRestore();
    });

    it("accepts OTP verification across equivalent IPv4-mapped IPv6 and canonical IPv6 representations with same User-Agent", async () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const user = {
        id: "ip-norm-user",
        name: "IP Norm Learner",
        username: "ip_norm",
        email: "ip-norm@example.test",
        passwordHash: await bcrypt.hash(TEST_PASSWORD, 12),
        plan: "FREE",
        theme: "DARK",
        role: "USER",
      };
      prismaMock.user.findUnique.mockResolvedValue(user);
      const userAgent = "Mozilla/5.0 Chrome/131.0.0.0";

      // Case 1: Login via ::ffff:203.0.113.10, verify via 203.0.113.10
      prismaMock.loginChallenge.create.mockResolvedValueOnce({ id: "norm-challenge-1" });
      const login1 = await loginUser(
        { email: user.email, password: TEST_PASSWORD },
        { ipAddress: "::ffff:203.0.113.10", userAgent },
      );
      if (!login1.verificationRequired) throw new Error("Expected OTP challenge");
      const code1 = sendLoginOtpMock.mock.calls[0][2] as string;
      const challengeData1 = prismaMock.loginChallenge.create.mock.calls[0][0].data as Record<string, unknown>;
      expect(challengeData1.ipAddress).toBe("203.0.113.10");

      prismaMock.loginChallenge.findUnique.mockResolvedValueOnce({
        ...challengeData1,
        id: "norm-challenge-1",
        attempts: 0,
        verifiedAt: null,
        expiresAt: new Date(Date.now() + 60_000),
        user,
      });
      prismaMock.loginChallenge.updateMany.mockResolvedValueOnce({ count: 1 });

      const verified1 = await verifyLoginOtp(
        { challengeId: login1.challengeId, code: code1, trustDevice: true },
        { ipAddress: "203.0.113.10", userAgent },
      );
      expect(verified1.token).toBeTruthy();

      // Case 2: Legacy in-flight challenge created with unnormalized ::ffff:203.0.113.10 deviceHash
      const legacyHash = crypto.createHash("sha256").update(`${userAgent}|::ffff:203.0.113.10`).digest("hex");
      const legacyCode = "654321";
      const legacyCodeHash = crypto.createHmac("sha256", TEST_SECRET).update(legacyCode).digest("hex");
      prismaMock.loginChallenge.findUnique.mockResolvedValueOnce({
        id: "norm-challenge-legacy",
        userId: user.id,
        codeHash: legacyCodeHash,
        deviceHash: legacyHash,
        ipAddress: "::ffff:203.0.113.10",
        browser: "Chrome 131.0.0.0",
        operatingSystem: "Unknown",
        deviceType: "Desktop",
        deviceModel: null,
        attempts: 0,
        verifiedAt: null,
        expiresAt: new Date(Date.now() + 60_000),
        user,
      });
      prismaMock.loginChallenge.updateMany.mockResolvedValueOnce({ count: 1 });

      const verifiedLegacy = await verifyLoginOtp(
        { challengeId: "norm-challenge-legacy", code: legacyCode, trustDevice: false },
        { ipAddress: "203.0.113.10", userAgent },
      );
      expect(verifiedLegacy.token).toBeTruthy();

      // Case 3: Login via expanded uppercase IPv6, verify via RFC 5952 compressed IPv6
      prismaMock.loginChallenge.create.mockResolvedValueOnce({ id: "norm-challenge-v6" });
      const loginV6 = await loginUser(
        { email: user.email, password: TEST_PASSWORD },
        { ipAddress: "2001:0DB8:0000:0000:0000:0000:0000:0001", userAgent },
      );
      if (!loginV6.verificationRequired) throw new Error("Expected OTP challenge");
      const codeV6 = sendLoginOtpMock.mock.calls[1][2] as string;
      const challengeDataV6 = prismaMock.loginChallenge.create.mock.calls[1][0].data as Record<string, unknown>;
      expect(challengeDataV6.ipAddress).toBe("2001:db8::1");

      prismaMock.loginChallenge.findUnique.mockResolvedValueOnce({
        ...challengeDataV6,
        id: "norm-challenge-v6",
        attempts: 0,
        verifiedAt: null,
        expiresAt: new Date(Date.now() + 60_000),
        user,
      });
      prismaMock.loginChallenge.updateMany.mockResolvedValueOnce({ count: 1 });

      const verifiedV6 = await verifyLoginOtp(
        { challengeId: loginV6.challengeId, code: codeV6, trustDevice: false },
        { ipAddress: "2001:db8::1", userAgent },
      );
      expect(verifiedV6.token).toBeTruthy();
      expect(warnSpy).not.toHaveBeenCalled();
      warnSpy.mockRestore();
    });

    it("rejects different User-Agent and unrelated or neighboring network IPs with 409 OTP_DEVICE_MISMATCH and audit logs", async () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const user = {
        id: "mismatch-user",
        name: "Mismatch Learner",
        username: "mismatch_user",
        email: "mismatch@example.test",
        passwordHash: await bcrypt.hash(TEST_PASSWORD, 12),
        plan: "FREE",
        theme: "AUTO",
        role: "USER",
      };
      prismaMock.user.findUnique.mockResolvedValue(user);
      prismaMock.loginChallenge.create.mockResolvedValue({ id: "mismatch-challenge" });

      const app = express();
      app.set("trust proxy", 1);
      app.use(express.json());
      app.use("/auth", authRoutes);

      const loginRes = await request(app)
        .post("/auth/login")
        .set("X-Forwarded-For", "203.0.113.10")
        .set("User-Agent", "Chrome/131.0.0.0")
        .send({ email: user.email, password: TEST_PASSWORD });
      expect(loginRes.status).toBe(202);
      const code = sendLoginOtpMock.mock.calls[0][2] as string;
      const challengeData = prismaMock.loginChallenge.create.mock.calls[0][0].data as Record<string, unknown>;
      const storedChallenge = {
        ...challengeData,
        id: "mismatch-challenge",
        attempts: 0,
        verifiedAt: null,
        expiresAt: new Date(Date.now() + 60_000),
        user,
      };

      // Same IP, different User-Agent -> 409
      prismaMock.loginChallenge.findUnique.mockResolvedValueOnce(storedChallenge);
      const diffUaRes = await request(app)
        .post("/auth/verify-otp")
        .set("X-Forwarded-For", "203.0.113.10")
        .set("User-Agent", "Firefox/133.0")
        .send({ challengeId: "mismatch-challenge", code, trustDevice: false });
      expect(diffUaRes.status).toBe(409);
      expect(diffUaRes.body.message).toBe("Verify from the same browser and network that requested the code.");

      // Same User-Agent, unrelated network IP -> 409
      prismaMock.loginChallenge.findUnique.mockResolvedValueOnce(storedChallenge);
      const diffNetRes = await request(app)
        .post("/auth/verify-otp")
        .set("X-Forwarded-For", "198.51.100.77")
        .set("User-Agent", "Chrome/131.0.0.0")
        .send({ challengeId: "mismatch-challenge", code, trustDevice: false });
      expect(diffNetRes.status).toBe(409);

      // Same User-Agent, neighboring /24 IP (must NOT broaden subnets automatically) -> 409
      prismaMock.loginChallenge.findUnique.mockResolvedValueOnce(storedChallenge);
      const neighborIpRes = await request(app)
        .post("/auth/verify-otp")
        .set("X-Forwarded-For", "203.0.113.42")
        .set("User-Agent", "Chrome/131.0.0.0")
        .send({ challengeId: "mismatch-challenge", code, trustDevice: false });
      expect(neighborIpRes.status).toBe(409);

      // Audit logs created without exposing IPs/OTPs/tokens in console warnings
      expect(prismaMock.loginRecord.create).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ userId: user.id, event: "OTP_DEVICE_MISMATCH", successful: false }),
      }));
      expect(warnSpy).toHaveBeenCalled();
      expect(JSON.stringify(warnSpy.mock.calls)).not.toContain("203.0.113.10");
      expect(JSON.stringify(warnSpy.mock.calls)).not.toContain(code);

      // Same browser and same network (IPv4-mapped form) -> 200
      prismaMock.loginChallenge.findUnique.mockResolvedValueOnce(storedChallenge);
      prismaMock.loginChallenge.updateMany.mockResolvedValueOnce({ count: 1 });
      const successRes = await request(app)
        .post("/auth/verify-otp")
        .set("X-Forwarded-For", "::ffff:203.0.113.10")
        .set("User-Agent", "Chrome/131.0.0.0")
        .send({ challengeId: "mismatch-challenge", code, trustDevice: true });
      expect(successRes.status).toBe(200);
      expect(successRes.body.data.token).toBeTruthy();
      warnSpy.mockRestore();
    });

    it("enforces OTP challenge expiration, invalid codes, and max 5 attempts via HTTP", async () => {
      const user = {
        id: "bounds-user",
        name: "Bounds Learner",
        username: "bounds_user",
        email: "bounds@example.test",
        passwordHash: await bcrypt.hash(TEST_PASSWORD, 12),
        plan: "FREE",
        theme: "AUTO",
        role: "USER",
      };
      prismaMock.user.findUnique.mockResolvedValue(user);
      prismaMock.loginChallenge.create.mockResolvedValue({ id: "bounds-challenge" });

      const app = express();
      app.set("trust proxy", 1);
      app.use(express.json());
      app.use("/auth", authRoutes);

      await request(app)
        .post("/auth/login")
        .set("X-Forwarded-For", "203.0.113.20")
        .set("User-Agent", "Chrome/131.0.0.0")
        .send({ email: user.email, password: TEST_PASSWORD });
      const code = sendLoginOtpMock.mock.calls[0][2] as string;
      const challengeData = prismaMock.loginChallenge.create.mock.calls[0][0].data as Record<string, unknown>;
      const wrongCode = code === "000000" ? "000001" : "000000";

      // Wrong code -> 400 + attempt increment
      prismaMock.loginChallenge.findUnique.mockResolvedValueOnce({
        ...challengeData,
        id: "bounds-challenge",
        attempts: 0,
        verifiedAt: null,
        expiresAt: new Date(Date.now() + 60_000),
        user,
      });
      const wrongRes = await request(app)
        .post("/auth/verify-otp")
        .set("X-Forwarded-For", "203.0.113.20")
        .set("User-Agent", "Chrome/131.0.0.0")
        .send({ challengeId: "bounds-challenge", code: wrongCode, trustDevice: false });
      expect(wrongRes.status).toBe(400);
      expect(prismaMock.loginChallenge.update).toHaveBeenCalledWith({
        where: { id: "bounds-challenge" },
        data: { attempts: { increment: 1 } },
      });

      // Expired challenge -> 410
      prismaMock.loginChallenge.findUnique.mockResolvedValueOnce({
        ...challengeData,
        id: "bounds-challenge",
        attempts: 0,
        verifiedAt: null,
        expiresAt: new Date(Date.now() - 1000),
        user,
      });
      const expiredRes = await request(app)
        .post("/auth/verify-otp")
        .set("X-Forwarded-For", "203.0.113.20")
        .set("User-Agent", "Chrome/131.0.0.0")
        .send({ challengeId: "bounds-challenge", code, trustDevice: false });
      expect(expiredRes.status).toBe(410);

      // Maximum attempts reached (attempts === 5) -> 410
      prismaMock.loginChallenge.findUnique.mockResolvedValueOnce({
        ...challengeData,
        id: "bounds-challenge",
        attempts: 5,
        verifiedAt: null,
        expiresAt: new Date(Date.now() + 60_000),
        user,
      });
      const maxedRes = await request(app)
        .post("/auth/verify-otp")
        .set("X-Forwarded-For", "203.0.113.20")
        .set("User-Agent", "Chrome/131.0.0.0")
        .send({ challengeId: "bounds-challenge", code, trustDevice: false });
      expect(maxedRes.status).toBe(410);
    });

    it("keeps pre-existing ::ffff: trusted-device records compatible across IPv4 and IPv4-mapped logins", async () => {
      const userAgent = "Mozilla/5.0 Chrome/131.0.0.0";
      const legacyHash = crypto.createHash("sha256").update(`${userAgent}|::ffff:203.0.113.50`).digest("hex");
      const user = {
        id: "legacy-td-user",
        name: "Trusted Legacy",
        username: "trusted_legacy",
        email: "trusted-legacy@example.test",
        passwordHash: await bcrypt.hash(TEST_PASSWORD, 12),
        plan: "PRO",
        theme: "LIGHT",
        role: "USER",
      };
      prismaMock.user.findUnique.mockResolvedValue(user);
      prismaMock.trustedDevice.findFirst.mockResolvedValueOnce({
        id: "td-legacy-1",
        userId: user.id,
        deviceHash: legacyHash,
        ipAddress: "::ffff:203.0.113.50",
        trustedUntil: new Date(Date.now() + 60_000),
      });

      const result = await loginUser(
        { email: user.email, password: TEST_PASSWORD },
        { ipAddress: "203.0.113.50", userAgent },
      );

      expect(result.verificationRequired).toBe(false);
      expect(prismaMock.trustedDevice.findFirst).toHaveBeenCalledWith({
        where: expect.objectContaining({
          userId: user.id,
          deviceHash: { in: expect.arrayContaining([legacyHash]) },
          ipAddress: { in: ["203.0.113.50", "::ffff:203.0.113.50"] },
        }),
      });
      expect(prismaMock.trustedDevice.update).toHaveBeenCalledWith({
        where: { id: "td-legacy-1" },
        data: { lastSeenAt: expect.any(Date) },
      });
    });

    it("resolves TRUST_PROXY safely and ignores spoofed forwarded headers beyond trusted hops", async () => {
      expect(resolveTrustProxySetting(undefined)).toBe(false);
      expect(resolveTrustProxySetting("   ")).toBe(false);
      expect(resolveTrustProxySetting("false")).toBe(false);
      expect(resolveTrustProxySetting("0")).toBe(false);
      expect(resolveTrustProxySetting("1")).toBe(1);
      expect(resolveTrustProxySetting("2")).toBe(2);
      expect(resolveTrustProxySetting("true")).toBe(true);
      expect(resolveTrustProxySetting("loopback, linklocal")).toBe("loopback, linklocal");

      // With trust proxy disabled, both X-Forwarded-For and CF-Connecting-IP are ignored
      const untrustedApp = express();
      untrustedApp.set("trust proxy", resolveTrustProxySetting(undefined));
      untrustedApp.get("/ip", (req, res) => {
        res.json({ ip: normalizeIpAddress(req.ip) });
      });
      const untrustedRes = await request(untrustedApp)
        .get("/ip")
        .set("X-Forwarded-For", "198.51.100.200")
        .set("CF-Connecting-IP", "192.0.2.99");
      expect(untrustedRes.body.ip).toBe("127.0.0.1");

      // With trust proxy = 1, only the 1 rightmost X-Forwarded-For hop is trusted (spoofed leftmost & CF-Connecting-IP ignored)
      const singleHopApp = express();
      singleHopApp.set("trust proxy", resolveTrustProxySetting("1"));
      singleHopApp.get("/ip", (req, res) => {
        res.json({ ip: normalizeIpAddress(req.ip) });
      });
      const singleHopRes = await request(singleHopApp)
        .get("/ip")
        .set("X-Forwarded-For", "198.51.100.200, 203.0.113.77")
        .set("CF-Connecting-IP", "192.0.2.99");
      expect(singleHopRes.body.ip).toBe("203.0.113.77");
    });

    it("rejects malformed non-IP strings and IPv6 zone identifiers in normalization and OTP verification", async () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

      const rejectedInputs = [
        "not-an-ip",
        "999.999.999.999",
        "[203.0.113.10]:443",
        "[not-an-ip]:443",
        "localhost",
        "203.0.113.10/24",
        "203.0.113.10, 198.51.100.1",
        "203.0.113.10\n198.51.100.1",
        "2001:db8::1%eth0",
        "::ffff:203.0.113.10%spoof",
        "[2001:db8::1%eth0]:443",
        "fe80::1%eth0",
      ];
      for (const value of rejectedInputs) {
        expect(normalizeIpAddress(value)).toBeNull();
        expect(getEquivalentIpRepresentations(value)).toEqual([]);
        expect(isPrivateOrLocalIp(value)).toBe(true);
      }

      // Valid IPv6 addresses without zone identifiers remain normalized as before
      expect(normalizeIpAddress("[2001:0DB8::1]:443")).toBe("2001:db8::1");
      expect(getEquivalentIpRepresentations("203.0.113.10")).toEqual(["203.0.113.10", "::ffff:203.0.113.10"]);

      const user = {
        id: "zone-malformed-user",
        name: "Hardened Learner",
        username: "hardened_learner",
        email: "hardened@example.test",
        passwordHash: await bcrypt.hash(TEST_PASSWORD, 12),
        plan: "FREE",
        theme: "DARK",
        role: "USER",
      };
      prismaMock.user.findUnique.mockResolvedValue(user);
      const userAgent = "Mozilla/5.0 Chrome/131.0.0.0";

      // Zone-suffixed IPv4-mapped IPv6 or malformed IP cannot verify a valid IPv4 OTP challenge
      prismaMock.loginChallenge.create.mockResolvedValueOnce({ id: "hardened-challenge-v4" });
      const loginV4 = await loginUser(
        { email: user.email, password: TEST_PASSWORD },
        { ipAddress: "203.0.113.10", userAgent },
      );
      if (!loginV4.verificationRequired) throw new Error("Expected OTP challenge");
      const codeV4 = sendLoginOtpMock.mock.calls[0][2] as string;
      const challengeV4 = prismaMock.loginChallenge.create.mock.calls[0][0].data as Record<string, unknown>;

      for (const badIp of ["::ffff:203.0.113.10%spoof", "203.0.113.10%eth0", "not-an-ip"]) {
        prismaMock.loginChallenge.findUnique.mockResolvedValueOnce({
          ...challengeV4,
          id: "hardened-challenge-v4",
          attempts: 0,
          verifiedAt: null,
          expiresAt: new Date(Date.now() + 60_000),
          user,
        });
        await expect(verifyLoginOtp(
          { challengeId: "hardened-challenge-v4", code: codeV4, trustDevice: false },
          { ipAddress: badIp, userAgent },
        )).rejects.toThrow("CLIENT_IP_UNAVAILABLE");
      }

      // Zone-suffixed public IPv6 cannot verify an un-zoned IPv6 OTP challenge
      prismaMock.loginChallenge.create.mockResolvedValueOnce({ id: "hardened-challenge-v6" });
      const loginV6 = await loginUser(
        { email: user.email, password: TEST_PASSWORD },
        { ipAddress: "2001:db8::1", userAgent },
      );
      if (!loginV6.verificationRequired) throw new Error("Expected OTP challenge");
      const codeV6 = sendLoginOtpMock.mock.calls[1][2] as string;
      const challengeV6 = prismaMock.loginChallenge.create.mock.calls[1][0].data as Record<string, unknown>;

      prismaMock.loginChallenge.findUnique.mockResolvedValueOnce({
        ...challengeV6,
        id: "hardened-challenge-v6",
        attempts: 0,
        verifiedAt: null,
        expiresAt: new Date(Date.now() + 60_000),
        user,
      });
      await expect(verifyLoginOtp(
        { challengeId: "hardened-challenge-v6", code: codeV6, trustDevice: false },
        { ipAddress: "2001:db8::1%eth0", userAgent },
      )).rejects.toThrow("CLIENT_IP_UNAVAILABLE");

      // A legacy malformed challenge IP must not spuriously match a missing/malformed request via null === null
      const malformedLegacyCode = "123456";
      const malformedLegacyCodeHash = crypto.createHmac("sha256", TEST_SECRET).update(malformedLegacyCode).digest("hex");
      prismaMock.loginChallenge.findUnique.mockResolvedValueOnce({
        id: "malformed-legacy-challenge",
        userId: user.id,
        codeHash: malformedLegacyCodeHash,
        deviceHash: crypto.createHash("sha256").update(`${userAgent}|not-an-ip`).digest("hex"),
        ipAddress: "not-an-ip",
        browser: "Chrome 131.0.0.0",
        operatingSystem: "Unknown",
        deviceType: "Desktop",
        deviceModel: null,
        attempts: 0,
        verifiedAt: null,
        expiresAt: new Date(Date.now() + 60_000),
        user,
      });
      await expect(verifyLoginOtp(
        { challengeId: "malformed-legacy-challenge", code: malformedLegacyCode, trustDevice: false },
        { ipAddress: undefined, userAgent },
      )).rejects.toThrow("CLIENT_IP_UNAVAILABLE");

      warnSpy.mockRestore();
    });

    it("resolves verified Cloudflare + internal proxy CIDRs across rotating proxy hops while rejecting spoofed headers", async () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

      expect(isCloudflareProxyIp("172.70.11.10")).toBe(true);
      expect(isCloudflareProxyIp("::ffff:162.158.78.20")).toBe(true);
      expect(isCloudflareProxyIp("2400:cb00:1::5")).toBe(true);
      expect(isCloudflareProxyIp("2a06:98c0:3600::103")).toBe(true);
      expect(isCloudflareProxyIp("203.0.113.55")).toBe(false);
      expect(isCloudflareProxyIp("104.28.1.10")).toBe(false);

      expect(classifyProxyDiagnosticIp("127.0.0.1")).toBe("loopback");
      expect(classifyProxyDiagnosticIp("10.10.1.4")).toBe("private");
      expect(classifyProxyDiagnosticIp("100.64.12.8")).toBe("cgnat");
      expect(classifyProxyDiagnosticIp("172.70.11.10")).toBe("cloudflare");
      expect(classifyProxyDiagnosticIp("203.0.113.55")).toBe("public");
      expect(classifyProxyDiagnosticIp("not-an-ip")).toBe("invalid");
      expect(classifyProxyDiagnosticIp("")).toBe("missing");

      const expandedTrustProxy = resolveTrustProxySetting("loopback, linklocal, uniquelocal, cloudflare");
      expect(typeof expandedTrustProxy).toBe("string");
      for (const cidr of CLOUDFLARE_PROXY_CIDRS) {
        expect(String(expandedTrustProxy)).toContain(cidr);
      }

      const user = {
        id: "proxy-cidr-user",
        name: "Proxy CIDR Learner",
        username: "proxy_cidr",
        email: "proxy-cidr@example.test",
        passwordHash: await bcrypt.hash(TEST_PASSWORD, 12),
        plan: "PRO",
        theme: "DARK",
        role: "USER",
      };
      prismaMock.user.findUnique.mockResolvedValue(user);
      prismaMock.loginChallenge.create.mockResolvedValue({ id: "proxy-cidr-challenge" });

      const app = express();
      app.set("trust proxy", expandedTrustProxy);
      app.use(express.json());
      app.use("/auth", authRoutes);

      // Login traverses client (203.0.113.55) -> Render internal proxy (10.10.1.4) -> Cloudflare edge 1 (172.70.11.10) -> local socket
      const loginRes = await request(app)
        .post("/auth/login")
        .set("X-Forwarded-For", "203.0.113.55, 10.10.1.4, 172.70.11.10")
        .set("User-Agent", "Mozilla/5.0 Chrome/131.0.0.0")
        .send({ email: user.email, password: TEST_PASSWORD });
      expect(loginRes.status).toBe(202);

      const code = sendLoginOtpMock.mock.calls[0][2] as string;
      const challengeData = prismaMock.loginChallenge.create.mock.calls[0][0].data as Record<string, unknown>;
      expect(challengeData.ipAddress).toBe("203.0.113.55");
      const storedChallenge = {
        ...challengeData,
        id: "proxy-cidr-challenge",
        attempts: 0,
        verifiedAt: null,
        expiresAt: new Date(Date.now() + 60_000),
        user,
      };

      // Spoofed XFF with fake Cloudflare IP injected left of a different attacker IP (198.51.100.99) -> stops at 198.51.100.99 -> 409
      prismaMock.loginChallenge.findUnique.mockResolvedValueOnce(storedChallenge);
      const spoofedRes = await request(app)
        .post("/auth/verify-otp")
        .set("X-Forwarded-For", "203.0.113.55, 172.70.99.99, 198.51.100.99, 162.158.78.20")
        .set("CF-Connecting-IP", "203.0.113.55")
        .set("User-Agent", "Mozilla/5.0 Chrome/131.0.0.0")
        .send({ challengeId: "proxy-cidr-challenge", code, trustDevice: false });
      expect(spoofedRes.status).toBe(409);

      // Shorter 1-hop chain with spoofed left IP -> stops at 198.51.100.99 (cannot spoof 203.0.113.55) -> 409
      prismaMock.loginChallenge.findUnique.mockResolvedValueOnce(storedChallenge);
      const shortChainSpoofRes = await request(app)
        .post("/auth/verify-otp")
        .set("X-Forwarded-For", "203.0.113.55, 198.51.100.99")
        .set("User-Agent", "Mozilla/5.0 Chrome/131.0.0.0")
        .send({ challengeId: "proxy-cidr-challenge", code, trustDevice: false });
      expect(shortChainSpoofRes.status).toBe(409);

      // Same client (IPv4-mapped) through DIFFERENT Cloudflare edge IPv6 & internal proxy -> resolves 203.0.113.55 -> 200
      prismaMock.loginChallenge.findUnique.mockResolvedValueOnce(storedChallenge);
      prismaMock.loginChallenge.updateMany.mockResolvedValueOnce({ count: 1 });
      const verifyRes = await request(app)
        .post("/auth/verify-otp")
        .set("X-Forwarded-For", "::ffff:203.0.113.55, 10.10.2.9, 2400:cb00:1::5")
        .set("User-Agent", "Mozilla/5.0 Chrome/131.0.0.0")
        .send({ challengeId: "proxy-cidr-challenge", code, trustDevice: true });
      expect(verifyRes.status).toBe(200);
      expect(verifyRes.body.data.token).toBeTruthy();

      // Trusted device established on 203.0.113.55 succeeds across a third rotating Cloudflare edge hop
      const storedTrustedDevice = prismaMock.trustedDevice.upsert.mock.calls[0][0].create as Record<string, unknown>;
      prismaMock.trustedDevice.findFirst.mockResolvedValueOnce({
        id: "td-proxy-cidr-1",
        ...storedTrustedDevice,
      });
      const trustedLoginRes = await request(app)
        .post("/auth/login")
        .set("X-Forwarded-For", "203.0.113.55, 2606:4700::9")
        .set("User-Agent", "Mozilla/5.0 Chrome/131.0.0.0")
        .send({ email: user.email, password: TEST_PASSWORD });
      expect(trustedLoginRes.status).toBe(200);
      expect(trustedLoginRes.body.data.verificationRequired).toBe(false);
      expect(trustedLoginRes.body.data.token).toBeTruthy();

      // Malformed X-Forwarded-For client IP under trusted proxy returns 503 CLIENT_IP_UNAVAILABLE
      const malformedHttpRes = await request(app)
        .post("/auth/login")
        .set("X-Forwarded-For", "not-an-ip, 172.70.11.10")
        .set("User-Agent", "Mozilla/5.0 Chrome/131.0.0.0")
        .send({ email: user.email, password: TEST_PASSWORD });
      expect(malformedHttpRes.status).toBe(503);
      warnSpy.mockRestore();
    });

    it("logs privacy-safe proxy diagnostics on OTP mismatch without exposing IPs, User-Agent, OTPs, or tokens", async () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const user = {
        id: "diag-user",
        name: "Diagnostic Learner",
        username: "diag_user",
        email: "diag@example.test",
        passwordHash: await bcrypt.hash(TEST_PASSWORD, 12),
        plan: "FREE",
        theme: "DARK",
        role: "USER",
      };
      prismaMock.user.findUnique.mockResolvedValue(user);
      prismaMock.loginChallenge.create.mockResolvedValue({ id: "diag-challenge" });

      // Simulate Render with TRUST_PROXY=1 receiving Cloudflare -> Render chain (causes proxy hop IP to rotate)
      const app = express();
      app.set("trust proxy", resolveTrustProxySetting("1"));
      app.use(express.json());
      app.use("/auth", authRoutes);

      const secretUa = "SecretBrowserAgent/99.1 (DiagnosticTest)";
      const loginRes = await request(app)
        .post("/auth/login")
        .set("X-Forwarded-For", "203.0.113.88, 172.70.11.10")
        .set("CF-Connecting-IP", "203.0.113.88")
        .set("User-Agent", secretUa)
        .send({ email: user.email, password: TEST_PASSWORD });
      expect(loginRes.status).toBe(202);
      const code = sendLoginOtpMock.mock.calls[0][2] as string;
      const challengeData = prismaMock.loginChallenge.create.mock.calls[0][0].data as Record<string, unknown>;

      prismaMock.loginChallenge.findUnique.mockResolvedValueOnce({
        ...challengeData,
        id: "diag-challenge",
        attempts: 0,
        verifiedAt: null,
        expiresAt: new Date(Date.now() + 60_000),
        user,
      });

      const verifyRes = await request(app)
        .post("/auth/verify-otp")
        .set("X-Forwarded-For", "203.0.113.88, 162.158.78.20")
        .set("CF-Connecting-IP", "203.0.113.88")
        .set("User-Agent", secretUa)
        .send({ challengeId: "diag-challenge", code, trustDevice: false });
      expect(verifyRes.status).toBe(409);

      const proxyDiagCall = warnSpy.mock.calls.find(
        (call) => call[0] === "[auth] OTP proxy context diagnostics",
      );
      expect(proxyDiagCall).toBeTruthy();
      expect(proxyDiagCall?.[1]).toMatchObject({
        event: "OTP_DEVICE_MISMATCH",
        challengeId: "diag-challenge",
        trustProxyMode: "hops:1",
        xffCount: 2,
        resolvedIpClass: "cloudflare",
        cfHeaderPresent: true,
        cfHeaderClass: "public",
        cfMatchesResolvedIp: false,
        userAgentPresent: true,
      });
      expect(proxyDiagCall?.[1]?.xffRightmost).toEqual([
        expect.objectContaining({ indexFromRight: 0, class: "cloudflare", matchesResolvedIp: true, matchesCfHeader: false }),
        expect.objectContaining({ indexFromRight: 1, class: "public", matchesResolvedIp: false, matchesCfHeader: true }),
      ]);

      const serializedWarns = JSON.stringify(warnSpy.mock.calls);
      expect(serializedWarns).not.toContain("203.0.113.88");
      expect(serializedWarns).not.toContain("162.158.78.20");
      expect(serializedWarns).not.toContain("172.70.11.10");
      expect(serializedWarns).not.toContain("SecretBrowserAgent");
      expect(serializedWarns).not.toContain(code);
      expect(serializedWarns).not.toContain("diag@example.test");
      warnSpy.mockRestore();
    });

    it("keys rate limiting on normalized verified client IPs without sharing buckets across Cloudflare proxies", async () => {
      const app = express();
      app.set("trust proxy", resolveTrustProxySetting("loopback, linklocal, uniquelocal, cloudflare"));
      app.get("/limited", authRateLimiter, (req, res) => {
        res.status(200).json({ keyIp: resolveRateLimitIp(req) });
      });

      // Two distinct clients behind the SAME Cloudflare proxy IP get separate buckets (no shared-proxy false 429)
      for (let i = 0; i < 8; i += 1) {
        const resA = await request(app)
          .get("/limited")
          .set("X-Forwarded-For", "203.0.113.61, 172.70.11.10");
        expect(resA.status).toBe(200);
        expect(resA.body.keyIp).toBe("203.0.113.61");

        const resB = await request(app)
          .get("/limited")
          .set("X-Forwarded-For", "203.0.113.62, 172.70.11.10");
        expect(resB.status).toBe(200);
        expect(resB.body.keyIp).toBe("203.0.113.62");
      }

      // Same client alternating IPv4 and ::ffff: IPv4 across rotating Cloudflare proxies shares one canonical bucket and enforces limit 12
      for (let i = 0; i < 12; i += 1) {
        const xff = i % 2 === 0
          ? "203.0.113.63, 172.70.11.10"
          : "::ffff:203.0.113.63, 162.158.78.20";
        const okRes = await request(app).get("/limited").set("X-Forwarded-For", xff);
        expect(okRes.status).toBe(200);
        expect(okRes.body.keyIp).toBe("203.0.113.63");
      }
      const blockedRes = await request(app)
        .get("/limited")
        .set("X-Forwarded-For", "203.0.113.63, 108.162.192.15")
        .set("CF-Connecting-IP", "198.51.100.250");
      expect(blockedRes.status).toBe(429);

      // Rotating spoofed left-hand X-Forwarded-For entries behind Cloudflare + real client still counts against the real client IP
      for (let i = 0; i < 12; i += 1) {
        const res = await request(app)
          .get("/limited")
          .set("X-Forwarded-For", `198.51.100.${i + 1}, 203.0.113.64, 172.70.11.10`);
        expect(res.status).toBe(200);
        expect(res.body.keyIp).toBe("203.0.113.64");
      }
      const rotatingSpoofBlocked = await request(app)
        .get("/limited")
        .set("X-Forwarded-For", "198.51.100.250, 203.0.113.64, 162.158.78.20");
      expect(rotatingSpoofBlocked.status).toBe(429);
    });

    it("fails closed with 503 instead of pooling missing/malformed IPs into a shared rate-limit bucket", async () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const app = express();
      app.set("trust proxy", resolveTrustProxySetting("loopback, linklocal, uniquelocal, cloudflare"));
      app.post("/auth/forgot-password", forgotPasswordRateLimiter, (_req, res) => {
        res.status(200).json({ success: true });
      });
      app.post("/auth/verify-reset-otp", passwordResetVerifyRateLimiter, (_req, res) => {
        res.status(200).json({ success: true });
      });
      app.post("/auth/login-limited", authRateLimiter, (_req, res) => {
        res.status(200).json({ success: true });
      });

      // Exceeding previous limits (5/10/12) with malformed XFF must consistently fail closed with 503, never 200 or shared-bucket 429
      for (let i = 0; i < 15; i += 1) {
        const fpRes = await request(app)
          .post("/auth/forgot-password")
          .set("X-Forwarded-For", "not-an-ip, 172.70.11.10");
        expect(fpRes.status).toBe(503);

        const vrRes = await request(app)
          .post("/auth/verify-reset-otp")
          .set("X-Forwarded-For", "fe80::1%eth0, 172.70.11.10");
        expect(vrRes.status).toBe(503);

        const loginRes = await request(app)
          .post("/auth/login-limited")
          .set("X-Forwarded-For", "unknown, 172.70.11.10");
        expect(loginRes.status).toBe(503);
      }

      const missingIpReq = { headers: {}, socket: {}, get: () => undefined } as unknown as express.Request;
      expect(resolveRateLimitIp(missingIpReq)).toBeNull();
      warnSpy.mockRestore();
    });

    it("enforces CIDR boundaries, full IPv6 ULA/link-local ranges, non-loopback socket peer trust, and opt-in issue diagnostics", async () => {
      // Exact IPv4/IPv6 CIDR boundary & edge validation
      expect(isCloudflareProxyIp("172.63.255.255")).toBe(false);
      expect(isCloudflareProxyIp("172.64.0.0")).toBe(true);
      expect(isCloudflareProxyIp("172.71.255.255")).toBe(true);
      expect(isCloudflareProxyIp("172.72.0.0")).toBe(false);
      expect(isCloudflareProxyIp("0:0:0:0:0:ffff:ac46:0b0a")).toBe(true);
      expect(isCloudflareProxyIp("2a06:98bf:ffff:ffff:ffff:ffff:ffff:ffff")).toBe(false);
      expect(isCloudflareProxyIp("2a06:98c0::")).toBe(true);
      expect(isCloudflareProxyIp("2a06:98c7:ffff:ffff:ffff:ffff:ffff:ffff")).toBe(true);
      expect(isCloudflareProxyIp("2a06:98c8::")).toBe(false);
      expect(isCloudflareProxyIp("2400:cb00:1::5%eth0")).toBe(false);
      expect(isCloudflareProxyIp("172.64.0.0/13")).toBe(false);
      expect(isCloudflareProxyIp("0172.70.11.10")).toBe(false);

      // Full fc00::/7 ULA and fe80::/10 link-local recognition
      expect(isPrivateOrLocalIp("fd12:3456:789a::1")).toBe(true);
      expect(isPrivateOrLocalIp("fc01::1")).toBe(true);
      expect(isPrivateOrLocalIp("fe90::1")).toBe(true);
      expect(classifyProxyDiagnosticIp("fd12:3456:789a::1")).toBe("private");
      expect(classifyProxyDiagnosticIp("fe90::1")).toBe("private");

      // Invalid TRUST_PROXY CIDR tokens fail fast at Express compilation
      const invalidApp = express();
      expect(() => invalidApp.set("trust proxy", resolveTrustProxySetting("cloudflare, not-a-cidr"))).toThrow();

      // Exercise Express req.ip getter across realistic non-loopback socket.remoteAddress peers
      const app = express();
      app.set("trust proxy", resolveTrustProxySetting("loopback, linklocal, uniquelocal, cloudflare"));
      const ipGetter = Object.getOwnPropertyDescriptor(express.request, "ip")?.get;
      expect(ipGetter).toBeTypeOf("function");

      const resolvePeerIp = (socketPeer: string, xff?: string, cfConnectingIp?: string) => {
        const fakeReq = {
          app,
          headers: {
            ...(xff ? { "x-forwarded-for": xff } : {}),
            ...(cfConnectingIp ? { "cf-connecting-ip": cfConnectingIp } : {}),
          },
          socket: { remoteAddress: socketPeer },
        };
        return normalizeIpAddress(ipGetter!.call(fakeReq));
      };

      expect(resolvePeerIp("10.10.1.4", "203.0.113.55, 172.70.11.10", "198.51.100.1")).toBe("203.0.113.55");
      expect(resolvePeerIp("::ffff:10.10.1.4", "203.0.113.55, 2400:cb00:1::5", "198.51.100.1")).toBe("203.0.113.55");
      // Untrusted socket peers (CGNAT 100.64.0.0/10 or external IP) stop traversal at hop 0 and ignore spoofed headers
      expect(resolvePeerIp("100.64.12.8", "203.0.113.55, 172.70.11.10", "203.0.113.55")).toBe("100.64.12.8");
      expect(resolvePeerIp("198.51.100.99", "203.0.113.55, 10.10.1.4, 172.70.11.10", "203.0.113.55")).toBe("198.51.100.99");

      // Normal OTP challenge issuance does not emit diagnostic warn logs unless AUTH_PROXY_DIAGNOSTICS=true
      const prevDiag = process.env.AUTH_PROXY_DIAGNOSTICS;
      delete process.env.AUTH_PROXY_DIAGNOSTICS;
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const user = {
        id: "diag-opt-in-user",
        name: "Diag OptIn",
        username: "diag_opt_in",
        email: "diag-optin@example.test",
        passwordHash: await bcrypt.hash(TEST_PASSWORD, 12),
        plan: "FREE",
        theme: "DARK",
        role: "USER",
      };
      prismaMock.user.findUnique.mockResolvedValue(user);
      prismaMock.loginChallenge.create.mockResolvedValue({ id: "diag-optin-challenge" });
      app.use(express.json());
      app.use("/auth", authRoutes);

      const defaultRes = await request(app)
        .post("/auth/login")
        .set("X-Forwarded-For", "203.0.113.71, 172.70.11.10")
        .set("User-Agent", "Mozilla/5.0 Chrome/131.0.0.0")
        .send({ email: user.email, password: TEST_PASSWORD });
      expect(defaultRes.status).toBe(202);
      expect(warnSpy.mock.calls.some((call) => call[0] === "[auth] OTP proxy context diagnostics")).toBe(false);

      process.env.AUTH_PROXY_DIAGNOSTICS = "true";
      const enabledRes = await request(app)
        .post("/auth/login")
        .set("X-Forwarded-For", "203.0.113.72, 172.70.11.10")
        .set("User-Agent", "Mozilla/5.0 Chrome/131.0.0.0")
        .send({ email: user.email, password: TEST_PASSWORD });
      expect(enabledRes.status).toBe(202);
      const issuedLog = warnSpy.mock.calls.find(
        (call) => call[0] === "[auth] OTP proxy context diagnostics" && call[1]?.event === "OTP_CHALLENGE_ISSUED",
      );
      expect(issuedLog).toBeTruthy();
      if (prevDiag === undefined) delete process.env.AUTH_PROXY_DIAGNOSTICS;
      else process.env.AUTH_PROXY_DIAGNOSTICS = prevDiag;
      warnSpy.mockRestore();
    });
  });
});
