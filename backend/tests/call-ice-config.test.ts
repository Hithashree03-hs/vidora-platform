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
const originalCloudflareTurnTokenId = process.env.CLOUDFLARE_TURN_TOKEN_ID;
const originalCloudflareTurnApiToken = process.env.CLOUDFLARE_TURN_API_TOKEN;
const originalMeteredDomain = process.env.METERED_TURN_DOMAIN;
const originalMeteredCredentialApiKey = process.env.METERED_TURN_CREDENTIAL_API_KEY;
const originalMeteredQueryKeyApproval = process.env.METERED_TURN_QUERY_KEY_APPROVED;
const originalMeteredLegacySecret = process.env.METERED_TURN_SECRET_KEY;
const testJwtSecret = "call-ice-config-test-secret-that-is-long-enough";
const app = express();
app.use(express.json(), callRoutes);

beforeEach(() => {
  vi.clearAllMocks();
  process.env.JWT_SECRET = testJwtSecret;
  delete process.env.TURN_URLS;
  delete process.env.TURN_SHARED_SECRET;
  delete process.env.CLOUDFLARE_TURN_TOKEN_ID;
  delete process.env.CLOUDFLARE_TURN_API_TOKEN;
  delete process.env.METERED_TURN_DOMAIN;
  delete process.env.METERED_TURN_CREDENTIAL_API_KEY;
  delete process.env.METERED_TURN_QUERY_KEY_APPROVED;
  delete process.env.METERED_TURN_SECRET_KEY;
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
  if (originalCloudflareTurnTokenId === undefined) delete process.env.CLOUDFLARE_TURN_TOKEN_ID;
  else process.env.CLOUDFLARE_TURN_TOKEN_ID = originalCloudflareTurnTokenId;
  if (originalCloudflareTurnApiToken === undefined) delete process.env.CLOUDFLARE_TURN_API_TOKEN;
  else process.env.CLOUDFLARE_TURN_API_TOKEN = originalCloudflareTurnApiToken;
  if (originalMeteredDomain === undefined) delete process.env.METERED_TURN_DOMAIN;
  else process.env.METERED_TURN_DOMAIN = originalMeteredDomain;
  if (originalMeteredCredentialApiKey === undefined) delete process.env.METERED_TURN_CREDENTIAL_API_KEY;
  else process.env.METERED_TURN_CREDENTIAL_API_KEY = originalMeteredCredentialApiKey;
  if (originalMeteredQueryKeyApproval === undefined) delete process.env.METERED_TURN_QUERY_KEY_APPROVED;
  else process.env.METERED_TURN_QUERY_KEY_APPROVED = originalMeteredQueryKeyApproval;
  if (originalMeteredLegacySecret === undefined) delete process.env.METERED_TURN_SECRET_KEY;
  else process.env.METERED_TURN_SECRET_KEY = originalMeteredLegacySecret;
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
    expect(memberResponse.headers["cache-control"]).toBe("no-store");
    expect(memberResponse.body.data.iceServers).toEqual([{ urls: "stun:stun.l.google.com:19302" }]);

    const previousApiPublicUrl = process.env.API_PUBLIC_URL;
    try {
      process.env.API_PUBLIC_URL = "https://api.example.test";
      const tokenResponse = await request(app)
        .get(`/${room.id}/token`)
        .set("Authorization", `Bearer ${tokenFor("ice-host")}`)
        .expect(200);
      expect(tokenResponse.headers["cache-control"]).toBe("no-store");
    } finally {
      if (previousApiPublicUrl === undefined) delete process.env.API_PUBLIC_URL;
      else process.env.API_PUBLIC_URL = previousApiPublicUrl;
    }
  });

  it("creates ONE_TO_ONE meetings with a hard max of 2 participants and hides details from outsiders", async () => {
    const createRes = await request(app)
      .post("/")
      .set("Authorization", `Bearer ${tokenFor("ice-host")}`)
      .send({ title: "1:1 Check", type: "ONE_TO_ONE" })
      .expect(201);

    expect(createRes.body.data.type).toBe("ONE_TO_ONE");
    expect(createRes.body.data.maxParticipants).toBe(2);

    const roomId = createRes.body.data.id;
    await request(app)
      .get(`/${roomId}`)
      .set("Authorization", `Bearer ${tokenFor("outsider")}`)
      .expect(403);

    await request(app)
      .post(`/${roomId}/join`)
      .set("Authorization", `Bearer ${tokenFor("peer-2")}`)
      .expect(200);

    await request(app)
      .post(`/${roomId}/join`)
      .set("Authorization", `Bearer ${tokenFor("peer-3")}`)
      .expect(409);
  });
});
