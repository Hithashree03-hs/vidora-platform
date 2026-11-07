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
  },
}));

const { sendLoginOtpMock } = vi.hoisted(() => ({ sendLoginOtpMock: vi.fn() }));

vi.mock("../src/config/prisma.js", () => ({ default: prismaMock }));
vi.mock("../src/services/email.service.js", () => ({ sendLoginOtp: sendLoginOtpMock }));

import { getLoginTheme, loginUser, registerUser, verifyLoginOtp } from "../src/services/auth.service.js";
import { requireAuth } from "../src/middleware/auth.js";
import authRoutes from "../src/routes/auth.routes.js";

const TEST_SECRET = "test-secret-for-authentication-tests-only-32";
const TEST_PASSWORD = "correct horse battery staple";

beforeEach(() => {
  vi.clearAllMocks();
  process.env.JWT_SECRET = TEST_SECRET;
  process.env.NODE_ENV = "test";
  sendLoginOtpMock.mockResolvedValue(undefined);
  prismaMock.loginRecord.count.mockResolvedValue(0);
  prismaMock.loginRecord.findFirst.mockResolvedValue(null);
  prismaMock.loginRecord.create.mockResolvedValue({});
  prismaMock.trustedDevice.findFirst.mockResolvedValue(null);
  prismaMock.trustedDevice.upsert.mockResolvedValue({});
  prismaMock.trustedDevice.update.mockResolvedValue({});
  prismaMock.loginChallenge.updateMany.mockResolvedValue({ count: 1 });
  prismaMock.loginChallenge.update.mockResolvedValue({});
});

describe("authentication", () => {
  it("preserves manual theme choices and uses a stable legacy fallback for AUTO", () => {
    expect(getLoginTheme("LIGHT")).toBe("LIGHT");
    expect(getLoginTheme("DARK")).toBe("DARK");
    expect(getLoginTheme("AUTO")).toBe("DARK");
  });

  it("keeps password and OTP verification required without returning the code", async () => {
    const user = {
      id: "local-user", name: "Local Learner", email: "local@example.test",
      passwordHash: await bcrypt.hash(TEST_PASSWORD, 12), plan: "FREE", theme: "AUTO",
    };
    prismaMock.user.findUnique.mockResolvedValue(user);
    prismaMock.loginChallenge.create.mockResolvedValue({ id: "local-challenge" });

    const result = await loginUser({ email: user.email, password: TEST_PASSWORD });

    expect(result).toMatchObject({ verificationRequired: true, challengeId: "local-challenge" });
    expect(result).not.toHaveProperty("token");
    expect(result).not.toHaveProperty("code");
    expect(JSON.stringify(result)).not.toMatch(/otp|\b\d{6}\b/iu);
    expect(sendLoginOtpMock).toHaveBeenCalledWith(user.email, user.name, expect.stringMatching(/^\d{6}$/u));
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
  });

  it("returns 503 when OTP delivery is unavailable instead of issuing a login token", async () => {
    const user = {
      id: "delivery-user", name: "Delivery Learner", email: "delivery@example.test",
      passwordHash: await bcrypt.hash(TEST_PASSWORD, 12), plan: "FREE", theme: "AUTO",
    };
    prismaMock.user.findUnique.mockResolvedValue(user);
    prismaMock.loginChallenge.create.mockResolvedValue({ id: "delivery-challenge" });
    prismaMock.loginChallenge.delete.mockResolvedValue({});
    sendLoginOtpMock.mockRejectedValue(new Error("OTP_EMAIL_NOT_CONFIGURED"));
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
      passwordHash: await bcrypt.hash(TEST_PASSWORD, 12), plan: "FREE", theme: "AUTO",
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
    expect(jwt.verify(verified.token, TEST_SECRET)).toMatchObject({ sub: user.id });
    await expect(verifyLoginOtp({ challengeId: login.challengeId, code, trustDevice: false })).rejects.toThrow("OTP_CHALLENGE_INVALID");

    prismaMock.loginChallenge.findUnique.mockResolvedValueOnce({ ...challenge, expiresAt: new Date(Date.now() - 1) });
    await expect(verifyLoginOtp({ challengeId: login.challengeId, code, trustDevice: false })).rejects.toThrow("OTP_CHALLENGE_INVALID");
    prismaMock.loginChallenge.findUnique.mockResolvedValueOnce({ ...challenge, attempts: 5 });
    await expect(verifyLoginOtp({ challengeId: login.challengeId, code, trustDevice: false })).rejects.toThrow("OTP_CHALLENGE_INVALID");
  });

  it("hashes the registration password and requires OTP before returning a token", async () => {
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
    const deliveryError = new Error("OTP_EMAIL_NOT_CONFIGURED");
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

    const token = jwt.sign({ sub: "user-1" }, TEST_SECRET);
    const authenticated = await request(app)
      .get("/protected")
      .set("Authorization", `Bearer ${token}`);
    expect(authenticated.status).toBe(200);
    expect(authenticated.body.userId).toBe("user-1");
  });
});
