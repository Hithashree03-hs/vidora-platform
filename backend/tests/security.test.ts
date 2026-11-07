import express from "express";
import jwt from "jsonwebtoken";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    loginRecord: { findMany: vi.fn() },
    trustedDevice: { findMany: vi.fn(), deleteMany: vi.fn() },
    user: { findUnique: vi.fn(), update: vi.fn() },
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
  return `Bearer ${jwt.sign({ sub: userId }, secret, { expiresIn: "10m" })}`;
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.JWT_SECRET = secret;
  prismaMock.loginRecord.findMany.mockResolvedValue([]);
  prismaMock.trustedDevice.findMany.mockResolvedValue([]);
  prismaMock.trustedDevice.deleteMany.mockResolvedValue({ count: 0 });
  prismaMock.user.findUnique.mockResolvedValue(null);
  prismaMock.user.update.mockResolvedValue({ theme: "AUTO", preferredLanguage: "en", name: "Learner", avatarUrl: null, location: null });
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

  it("validates and scopes theme updates to the authenticated user", async () => {
    const server = app();
    const invalid = await request(server).patch("/security/theme").set("Authorization", bearer("user-a")).send({ theme: "sepia" });
    expect(invalid.status).toBe(400);

    const valid = await request(server).patch("/security/theme").set("Authorization", bearer("user-a")).send({ theme: "AUTO" });
    expect(valid.status).toBe(200);
    expect(prismaMock.user.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "user-a" }, data: { theme: "AUTO" } }));
  });
});
