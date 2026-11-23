import express from "express";
import jwt from "jsonwebtoken";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock, transactionMock } = vi.hoisted(() => ({
  transactionMock: {
    $executeRaw: vi.fn(),
    $queryRaw: vi.fn(),
  },
  prismaMock: {
    user: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    lesson: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      update: vi.fn(),
    },
    course: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
    },
    session: {
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    $transaction: vi.fn(),
  },
}));

vi.mock("../src/config/prisma.js", () => ({ default: prismaMock }));

import videoRoutes from "../src/routes/video.routes.js";
import commentRoutes from "../src/routes/comment.routes.js";
import { registerUser } from "../src/services/auth.service.js";
import { saveUserProfile } from "../src/controllers/security.controller.js";
import type { AuthenticatedRequest } from "../src/middleware/auth.js";

const secret = "test-jwt-secret-for-admin-authorization-32";

function app() {
  const instance = express();
  instance.use(express.json());
  instance.use("/api/v1/videos", videoRoutes);
  instance.use("/api/v1/comments", commentRoutes);
  return instance;
}

function bearer(userId: string) {
  return `Bearer ${jwt.sign({ sub: userId, sid: `session-${userId}` }, secret, { expiresIn: "10m" })}`;
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.JWT_SECRET = secret;
  prismaMock.user.findUnique.mockResolvedValue(null);
  prismaMock.lesson.findUnique.mockResolvedValue(null);
  prismaMock.course.findUnique.mockResolvedValue(null);
  prismaMock.session.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) => ({
    id: where.id,
    userId: where.id.replace(/^session-/, ""),
    expiresAt: new Date(Date.now() + 3600_000),
    revokedAt: null,
    lastSeenAt: new Date(),
  }));
  prismaMock.$transaction.mockImplementation((callback: (transaction: typeof transactionMock) => unknown) =>
    callback(transactionMock));
  transactionMock.$executeRaw.mockResolvedValue(1);
  transactionMock.$queryRaw.mockResolvedValue([
    { id: "subtitle-en", language: "en", label: "English", url: "https://captions.example.test/python.vtt" },
  ]);
});

describe("Admin Authorization Middleware (requireAdmin)", () => {
  it("rejects unauthenticated requests with 401 across all video endpoints", async () => {
    const server = app();

    const res1 = await request(server).get("/api/v1/videos/lessons/les-1/status");
    expect(res1.status).toBe(401);
    expect(res1.body.message).toMatch(/Authentication required/i);

    const res2 = await request(server).post("/api/v1/videos/lessons/les-1/media").send({ videoUrl: "https://res.cloudinary.com/test/video.mp4" });
    expect(res2.status).toBe(401);

    const res3 = await request(server).delete("/api/v1/videos/lessons/les-1/media");
    expect(res3.status).toBe(401);

    const res4 = await request(server).get("/api/v1/videos/courses/crs-1/audit");
    expect(res4.status).toBe(401);

    const res5 = await request(server)
      .put("/api/v1/videos/lessons/les-1/subtitles")
      .send({ subtitles: [{ language: "en", label: "English", url: "https://captions.example.test/python.vtt" }] });
    expect(res5.status).toBe(401);
  });

  it("returns 403 when an authenticated user with USER role accesses protected endpoints", async () => {
    const server = app();
    prismaMock.user.findUnique.mockResolvedValue({ id: "user-1", role: "USER" });

    const resStatus = await request(server)
      .get("/api/v1/videos/lessons/les-1/status")
      .set("Authorization", bearer("user-1"));
    expect(resStatus.status).toBe(403);
    expect(resStatus.body.message).toMatch(/Administrator access required/i);

    const resAttach = await request(server)
      .post("/api/v1/videos/lessons/les-1/media")
      .set("Authorization", bearer("user-1"))
      .send({ videoUrl: "https://res.cloudinary.com/test/video.mp4" });
    expect(resAttach.status).toBe(403);

    const resDetach = await request(server)
      .delete("/api/v1/videos/lessons/les-1/media")
      .set("Authorization", bearer("user-1"));
    expect(resDetach.status).toBe(403);

    const resAudit = await request(server)
      .get("/api/v1/videos/courses/crs-1/audit")
      .set("Authorization", bearer("user-1"));
    expect(resAudit.status).toBe(403);

    const resSubtitles = await request(server)
      .put("/api/v1/videos/lessons/les-1/subtitles")
      .set("Authorization", bearer("user-1"))
      .send({ subtitles: [{ language: "en", label: "English", url: "https://captions.example.test/python.vtt" }] });
    expect(resSubtitles.status).toBe(403);
  });

  it("keeps comment moderation queues and actions ADMIN-only at the route boundary", async () => {
    const server = app();
    process.env.COMMENT_MODERATOR_EMAILS = "student@example.test";
    prismaMock.user.findUnique.mockResolvedValue({ id: "user-1", role: "USER", email: "student@example.test" });

    const pending = await request(server)
      .get("/api/v1/comments/moderation/pending")
      .set("Authorization", bearer("user-1"));
    const reports = await request(server)
      .get("/api/v1/comments/moderation/reports")
      .set("Authorization", bearer("user-1"));
    const review = await request(server)
      .patch("/api/v1/comments/comment-1/moderation")
      .set("Authorization", bearer("user-1"))
      .send({ status: "APPROVED" });

    expect(pending.status).toBe(403);
    expect(reports.status).toBe(403);
    expect(review.status).toBe(403);
    expect(pending.body.message).toMatch(/Administrator access required/i);
    expect(reports.body.message).toMatch(/Administrator access required/i);
    expect(review.body.message).toMatch(/Administrator access required/i);
  });

  it("allows an authenticated administrator to configure lesson subtitles", async () => {
    const server = app();
    prismaMock.user.findUnique.mockResolvedValue({ id: "admin-1", role: "ADMIN" });
    prismaMock.lesson.findUnique.mockResolvedValue({ id: "les-1" });

    const response = await request(server)
      .put("/api/v1/videos/lessons/les-1/subtitles")
      .set("Authorization", bearer("admin-1"))
      .send({ subtitles: [{ language: "en", label: "English", url: "https://captions.example.test/python.vtt" }] });

    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({
      lessonId: "les-1",
      subtitles: [{ id: "subtitle-en", language: "en", label: "English" }],
    });
    expect(transactionMock.$executeRaw).toHaveBeenCalledTimes(2);
  });

  it("returns 401 if the authenticated user account does not exist in the database", async () => {
    const server = app();
    prismaMock.user.findUnique.mockResolvedValue(null);

    const res = await request(server)
      .get("/api/v1/videos/lessons/les-1/status")
      .set("Authorization", bearer("ghost-user"));
    expect(res.status).toBe(401);
    expect(res.body.message).toMatch(/User account not found/i);
  });

  it("returns 500 if database lookup fails during admin verification", async () => {
    const server = app();
    prismaMock.user.findUnique.mockRejectedValue(new Error("Database connection lost"));

    const res = await request(server)
      .get("/api/v1/videos/lessons/les-1/status")
      .set("Authorization", bearer("user-1"));
    expect(res.status).toBe(500);
    expect(res.body.message).toMatch(/Unable to verify administrator permissions/i);
  });

  it("permits access when an authenticated user with ADMIN role calls the endpoints", async () => {
    const server = app();
    prismaMock.user.findUnique.mockResolvedValue({ id: "admin-1", role: "ADMIN" });
    prismaMock.lesson.findUnique.mockResolvedValue({
      id: "les-1",
      title: "Test Lesson",
      videoUrl: "https://res.cloudinary.com/xhrqpyre/video/upload/sample.mp4",
      youtubeVideoId: "2QQQtiFwXjU",
      durationSec: 120,
      course: { id: "crs-1", title: "Test Course" },
      downloads: [],
    });

    const res = await request(server)
      .get("/api/v1/videos/lessons/les-1/status")
      .set("Authorization", bearer("admin-1"));

    // Passes through auth & admin middleware; reaches controller handler (200)
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.lessonId).toBe("les-1");
  });
});

describe("Role Integrity: Registration & Profile Updates", () => {
  it("never allows public registration to assign an ADMIN role", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    prismaMock.user.create.mockImplementation((args) => {
      // Confirm that the data passed to prisma.user.create does NOT include role: 'ADMIN'
      return Promise.resolve({
        id: "new-user-1",
        name: args.data.name,
        username: args.data.username,
        email: args.data.email,
        role: "USER", // Prisma default
        plan: "FREE",
        createdAt: new Date(),
      });
    });

    // Attempt registration with malicious role payload
    await expect(
      registerUser({
        name: "Malicious Attempt",
        email: "hacker@example.test",
        password: "securepassword123",
        role: "ADMIN",
      } as any),
    ).rejects.toThrow(); // Zod schema rejects unrecognized keys or ignores them

    // Verify create was never called with role = ADMIN
    const createCalls = prismaMock.user.create.mock.calls;
    for (const call of createCalls) {
      expect(call[0].data.role).toBeUndefined();
    }
  });

  it("never allows profile updates to change a user's role", async () => {
    let updatedData: any = null;
    prismaMock.user.update.mockImplementation((args) => {
      updatedData = args.data;
      return Promise.resolve({
        id: "user-1",
        name: args.data.name,
        username: "learner_123",
        avatarUrl: null,
        location: null,
      });
    });

    const req: AuthenticatedRequest = {
      userId: "user-1",
      body: {
        name: "Updated Name",
        role: "ADMIN", // Malicious field injection
      },
    } as any;

    const res: any = {
      status: vi.fn().mockReturnThis(),
      json: vi.fn(),
    };

    await saveUserProfile(req, res);

    expect(res.json).toHaveBeenCalled();
    // Verify that role was not passed to prisma.user.update
    expect(updatedData).toEqual({
      name: "Updated Name",
      avatarUrl: null,
      location: null,
    });
    expect(updatedData.role).toBeUndefined();
  });
});
