import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import jwt from "jsonwebtoken";
import request from "supertest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    user: { findUnique: vi.fn() },
    session: { findUnique: vi.fn(), update: vi.fn() },
  },
}));
vi.mock("../src/config/prisma.js", () => ({ default: prismaMock }));

import callRoutes from "../src/routes/call.routes.js";
import { createMeeting } from "../src/services/call.service.js";

const originalJwtSecret = process.env.JWT_SECRET;
const originalCallStunUrl = process.env.CALL_STUN_URL;
const originalTurnUrls = process.env.TURN_URLS;
const originalTurnSharedSecret = process.env.TURN_SHARED_SECRET;
const testJwtSecret = "call-ice-config-test-secret-that-is-long-enough";
const app = express();
app.use(express.json(), callRoutes);

beforeEach(() => {
  vi.clearAllMocks();
  process.env.JWT_SECRET = testJwtSecret;
  delete process.env.TURN_URLS;
  delete process.env.TURN_SHARED_SECRET;
  prismaMock.user.findUnique.mockResolvedValue({ name: "Call participant" });
  prismaMock.session.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) => ({
    id: where.id,
    userId: where.id.replace(/^session-for-/, ""),
    expiresAt: new Date(Date.now() + 3600_000),
    revokedAt: null,
    lastSeenAt: new Date(),
  }));
});

afterEach(() => {
  if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = originalJwtSecret;
  if (originalCallStunUrl === undefined) delete process.env.CALL_STUN_URL;
  else process.env.CALL_STUN_URL = originalCallStunUrl;
  if (originalTurnUrls === undefined) delete process.env.TURN_URLS;
  else process.env.TURN_URLS = originalTurnUrls;
  if (originalTurnSharedSecret === undefined) delete process.env.TURN_SHARED_SECRET;
  else process.env.TURN_SHARED_SECRET = originalTurnSharedSecret;
});

function tokenFor(userId: string) {
  return jwt.sign({ sid: `session-for-${userId}` }, testJwtSecret, { subject: userId, expiresIn: "5m" });
}

describe("call ICE configuration endpoint", () => {
  it("requires authentication and active room membership", async () => {
    const room = await createMeeting("ice-host", "ICE endpoint access");

    await request(app).get(`/${room.id}/ice-config`).expect(401);
    await request(app).get(`/${room.id}/ice-config`).set("Authorization", `Bearer ${tokenFor("outsider")}`).expect(403);

    const memberResponse = await request(app)
      .get(`/${room.id}/ice-config`)
      .set("Authorization", `Bearer ${tokenFor("ice-host")}`)
      .expect(200);
    expect(memberResponse.body.data.iceServers).toEqual([{ urls: "stun:stun.l.google.com:19302" }]);
  });
});
