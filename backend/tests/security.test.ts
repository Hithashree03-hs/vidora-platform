import express from "express";
import jwt from "jsonwebtoken";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    loginRecord: { findMany: vi.fn() },
    trustedDevice: { findMany: vi.fn(), deleteMany: vi.fn() },
    user: { findUnique: vi.fn(), update: vi.fn() },
    session: { findUnique: vi.fn(), update: vi.fn() },
  },
}));

vi.mock("../src/config/prisma.js", () => ({ default: prismaMock }));

import securityRoutes from "../src/routes/security.routes.js";

const secret = "test-secret-for-account-security-routes-32";

function app() {
  const instance = express();
  instance.use(express.json());
  instance.use("/security", securityRoutes);
  return instance;
}

function bearer(userId: string) {
  return `Bearer ${jwt.sign({ sub: userId, sid: `session-${userId}` }, secret, { expiresIn: "10m" })}`;
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.JWT_SECRET = secret;
  prismaMock.loginRecord.findMany.mockResolvedValue([]);
  prismaMock.trustedDevice.findMany.mockResolvedValue([]);
  prismaMock.trustedDevice.deleteMany.mockResolvedValue({ count: 0 });
  prismaMock.user.findUnique.mockResolvedValue(null);
  prismaMock.user.update.mockResolvedValue({ theme: "AUTO", preferredLanguage: "en", name: "Learner", avatarUrl: null, location: null });
  prismaMock.session.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) => ({
    id: where.id,
    userId: where.id.replace(/^session-/, ""),
    expiresAt: new Date(Date.now() + 3600_000),
    revokedAt: null,
    lastSeenAt: new Date(),
  }));
});

describe("account security ownership", () => {
  it("requires authentication and scopes history and device queries to the token owner", async () => {
    const server = app();
    const denied = await request(server).get("/security/account");
    expect(denied.status).toBe(401);

    const response = await request(server).get("/security/account").set("Authorization", bearer("user-a"));
    expect(response.status).toBe(200);
    expect(prismaMock.loginRecord.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: "user-a" } }));
    expect(prismaMock.trustedDevice.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: "user-a" } }));
  });

  it("cannot revoke another user's trusted device", async () => {
    const response = await request(app())
      .delete("/security/devices/device-owned-by-user-b")
      .set("Authorization", bearer("user-a"));

    expect(response.status).toBe(404);
    expect(prismaMock.trustedDevice.deleteMany).toHaveBeenCalledWith({
      where: { id: "device-owned-by-user-b", userId: "user-a" },
    });
  });

  it("keeps the current authenticated session active after trusted-device revocation", async () => {
    prismaMock.trustedDevice.deleteMany.mockResolvedValueOnce({ count: 1 });
    const server = app();
    const currentSessionToken = bearer("user-a");

    const revoke = await request(server)
      .delete("/security/devices/device-a")
      .set("Authorization", currentSessionToken);
    const stillAuthenticated = await request(server)
      .get("/security/account")
      .set("Authorization", currentSessionToken);

    expect(revoke.status).toBe(200);
    expect(stillAuthenticated.status).toBe(200);
    expect(prismaMock.session.findUnique).toHaveBeenCalledTimes(2);
    expect(prismaMock.session.update).not.toHaveBeenCalled();
  });

  it("validates and scopes theme updates to the authenticated user", async () => {
    const server = app();
    const invalid = await request(server).patch("/security/theme").set("Authorization", bearer("user-a")).send({ theme: "sepia" });
    expect(invalid.status).toBe(400);

    const valid = await request(server).patch("/security/theme").set("Authorization", bearer("user-a")).send({ theme: "AUTO" });
    expect(valid.status).toBe(200);
    expect(prismaMock.user.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "user-a" }, data: { theme: "AUTO" } }));
  });

  it("lets an authenticated user enable or stop location sharing beside their comments", async () => {
    const server = app();
    prismaMock.user.update
      .mockResolvedValueOnce({ location: "Paris, France" })
      .mockResolvedValueOnce({ location: null });

    const denied = await request(server).patch("/security/profile/location").send({ location: "Paris, France" });
    expect(denied.status).toBe(401);

    const shared = await request(server)
      .patch("/security/profile/location")
      .set("Authorization", bearer("user-a"))
      .send({ location: "Paris, France" });
    expect(shared.status).toBe(200);
    expect(shared.body.data.location).toBe("Paris, France");
    expect(prismaMock.user.update).toHaveBeenLastCalledWith({
      where: { id: "user-a" },
      data: { location: "Paris, France" },
      select: { location: true },
    });

    const stopped = await request(server)
      .patch("/security/profile/location")
      .set("Authorization", bearer("user-a"))
      .send({ location: "" });
    expect(stopped.status).toBe(200);
    expect(stopped.body.data.location).toBeNull();
    expect(prismaMock.user.update).toHaveBeenLastCalledWith({
      where: { id: "user-a" },
      data: { location: null },
      select: { location: true },
    });

    const tooLong = await request(server)
      .patch("/security/profile/location")
      .set("Authorization", bearer("user-a"))
      .send({ location: "x".repeat(121) });
    expect(tooLong.status).toBe(400);
    expect(prismaMock.user.update).toHaveBeenCalledTimes(2);
  });

  it("persists Automatic, Light, and Dark preferences and reloads the saved value", async () => {
    let savedTheme = "AUTO";
    prismaMock.user.update.mockImplementation(async ({ data }: { data: { theme: string } }) => {
      savedTheme = data.theme;
      return { theme: savedTheme };
    });
    prismaMock.user.findUnique.mockImplementation(async () => ({
      theme: savedTheme,
      preferredLanguage: "en",
      name: "Learner",
      username: "learner",
      avatarUrl: null,
      location: null,
    }));
    const server = app();

    for (const theme of ["AUTO", "LIGHT", "DARK"] as const) {
      const update = await request(server).patch("/security/theme")
        .set("Authorization", bearer("user-a"))
        .send({ theme });
      expect(update.status).toBe(200);
      expect(update.body.data.preference).toBe(theme);
      expect(prismaMock.user.update).toHaveBeenLastCalledWith({
        where: { id: "user-a" },
        data: { theme },
        select: { theme: true },
      });

      const reload = await request(server).get("/security/account")
        .set("Authorization", bearer("user-a"));
      expect(reload.status).toBe(200);
      expect(reload.body.data.preferences.theme).toBe(theme);
    }
  });

  it("validates preferredLanguage with strict BCP 47 checks", async () => {
    const server = app();

    for (const invalidTag of ["und", "en-a", "de-1901-1901", "x"]) {
      const res = await request(server).patch("/security/language")
        .set("Authorization", bearer("user-a"))
        .send({ preferredLanguage: invalidTag });
      expect(res.status).toBe(400);
      expect(prismaMock.user.update).not.toHaveBeenCalled();
    }

    for (const validTag of ["en", "fr-CA", "zh-Hans"]) {
      prismaMock.user.update.mockResolvedValueOnce({ preferredLanguage: validTag });
      const res = await request(server).patch("/security/language")
        .set("Authorization", bearer("user-a"))
        .send({ preferredLanguage: validTag });
      expect(res.status).toBe(200);
    }
  });
});
