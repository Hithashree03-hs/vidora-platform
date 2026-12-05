import { randomUUID } from "node:crypto";
import { createHash } from "node:crypto";
import bcrypt from "bcryptjs";
import fs from "node:fs";
import path from "node:path";
import jwt from "jsonwebtoken";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const emailMocks = vi.hoisted(() => {
  const state = { latestOtp: "" };
  return {
    state,
    sendLoginOtp: vi.fn(async (email: string, _name: string, code: string) => {
      state.latestOtp = code;
      return { deliveredTo: email };
    }),
    sendSecurityAlertEmail: vi.fn(async () => ({ sent: false as const })),
  };
});

vi.mock("../src/services/email.service.js", () => ({
  sendLoginOtp: emailMocks.sendLoginOtp,
  sendSecurityAlertEmail: emailMocks.sendSecurityAlertEmail,
}));

import prisma from "../src/config/prisma.js";
import app from "../src/app.js";
import {
  createLessonComment,
  getCommentHistory,
  listCommentReports,
  moderateComment,
  reportLessonComment,
  reviewCommentReport,
} from "../src/services/comment.service.js";
import { listUserNotifications } from "../src/services/notification.service.js";
import {
  changeUserPassword,
  listUserSessions,
  loginUser,
  revokeTrustedDevice,
  verifyLoginOtp,
} from "../src/services/auth.service.js";
import {
  DownloadLimitError,
  getDayStart,
  getDownloadHistoryPage,
  getDownloadUsage,
  recordLessonDownload,
} from "../src/services/download.service.js";

const configuredSchema = (() => {
  try {
    return new URL(process.env.DATABASE_URL ?? "").searchParams.get("schema");
  } catch {
    return null;
  }
})();
const usesIsolatedQaSchema =
  process.env.VIDORA_ALLOW_DB_INTEGRATION_TESTS === "1" &&
  configuredSchema?.startsWith("vidora_qa_") === true;

describe.skipIf(!usesIsolatedQaSchema)("Release QA integrations (isolated database)", () => {
  const suffix = randomUUID().replace(/-/gu, "").slice(0, 18);
  const userIds: string[] = [];
  const lessons: Array<{ id: string; title: string }> = [];
  let courseId: string | null = null;
  let parentUserId = "";
  let replyUserId = "";
  let reporterUserId = "";
  let moderatorUserId = "";
  let mediaPath = "";
  let manifestPath = "";
  let originalManifest = "";
  let originalCwd = "";

  async function createUser(label: string, role: "USER" | "ADMIN" = "USER") {
    const user = await prisma.user.create({
      data: {
        name: `Vidora QA ${label}`,
        username: `qa_${label.toLowerCase()}_${suffix}`,
        email: `qa-${label.toLowerCase()}-${suffix}@example.test`,
        passwordHash: "release-qa-only-not-a-login-hash",
        role,
        plan: "FREE",
      },
      select: { id: true },
    });
    userIds.push(user.id);
    return user.id;
  }

  beforeAll(async () => {
    originalCwd = process.cwd();
    if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
      throw new Error("A 32-character JWT_SECRET is required for isolated download integration checks.");
    }

    parentUserId = await createUser("Parent");
    replyUserId = await createUser("Reply");
    reporterUserId = await createUser("Reporter");
    moderatorUserId = await createUser("Moderator", "ADMIN");

    const course = await prisma.course.create({
      data: {
        title: `Vidora Release QA ${suffix}`,
        description: "Temporary isolated integration fixture.",
        category: "Release QA",
        published: true,
        minimumPlan: "FREE",
      },
      select: { id: true },
    });
    courseId = course.id;

    const manifestPathForCwd = process.env.VIDORA_QA_MEDIA_MANIFEST?.trim()
      ? path.resolve(process.env.VIDORA_QA_MEDIA_MANIFEST.trim())
      : path.resolve(process.cwd(), "generated-videos", "production-manifest.json");
    if (!fs.existsSync(manifestPathForCwd)) {
      throw new Error("Isolated generated-video manifest is missing from the test working directory.");
    }
    manifestPath = manifestPathForCwd;
    originalManifest = fs.readFileSync(manifestPath, "utf8");
    // The local-media service resolves manifests from process.cwd(); point this
    // isolated worker at its temporary fixture instead of touching the user's
    // project media manifest.
    process.chdir(path.dirname(path.dirname(manifestPath)));
    const manifest = JSON.parse(originalManifest) as Array<Record<string, unknown>>;
    const media = manifest.find((entry) =>
      entry.status === "SUCCESS" && typeof entry.path === "string" && fs.existsSync(entry.path),
    );
    if (!media || typeof media.path !== "string") {
      throw new Error("A successful existing local video fixture is required for streaming checks.");
    }
    mediaPath = media.path;

    const lessonSpecs = [
      { id: `qa-${suffix}-comment`, title: "QA comment and stream lesson", videoUrl: null },
      { id: `qa-${suffix}-invalid`, title: "QA invalid-source lesson", videoUrl: "https://not-allowlisted.invalid/video.mp4" },
      { id: `qa-${suffix}-reset`, title: "QA quota-reset lesson", videoUrl: null },
    ];
    for (const [index, spec] of lessonSpecs.entries()) {
      lessons.push({ id: spec.id, title: spec.title });
      await prisma.lesson.create({
        data: {
          id: spec.id,
          title: spec.title,
          description: "Temporary isolated integration fixture.",
          videoUrl: spec.videoUrl,
          durationSec: 1,
          position: index + 1,
          courseId: course.id,
        },
      });
      if (spec.videoUrl === null) {
        manifest.push({
          lesson_id: spec.id,
          path: mediaPath,
          resolution: typeof media.resolution === "string" ? media.resolution : "1920x1080",
          status: "SUCCESS",
        });
      }
    }

    await prisma.enrollment.createMany({
      data: userIds.map((userId) => ({ userId, courseId: course.id })),
      skipDuplicates: true,
    });
    const tempManifestPath = `${manifestPath}.${suffix}.tmp`;
    fs.writeFileSync(tempManifestPath, JSON.stringify(manifest, null, 2), "utf8");
    fs.renameSync(tempManifestPath, manifestPath);
  }, 30_000);

  afterAll(async () => {
    try {
      if (courseId) await prisma.course.deleteMany({ where: { id: courseId } });
      if (userIds.length) await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    } finally {
      if (manifestPath && originalManifest) fs.writeFileSync(manifestPath, originalManifest, "utf8");
      if (originalCwd) process.chdir(originalCwd);
      await prisma.$disconnect();
    }
  }, 30_000);

  it("delivers cross-account reply notifications only after approval and exercises report moderation", async () => {
    const lessonId = lessons[0].id;
    const parent = await createLessonComment(parentUserId, lessonId, "Release QA parent comment.", "en");
    await moderateComment(moderatorUserId, parent.id, "APPROVED");

    const selfReply = await createLessonComment(
      parentUserId,
      lessonId,
      "Release QA self reply suppression check.",
      "en",
      parent.id,
    );
    await moderateComment(moderatorUserId, selfReply.id, "APPROVED");
    expect((await listUserNotifications(parentUserId, { type: "REPLY" })).items).toHaveLength(0);

    const reply = await createLessonComment(
      replyUserId,
      lessonId,
      "Release QA cross-account reply.",
      "en",
      parent.id,
    );
    expect((await listUserNotifications(parentUserId, { type: "REPLY" })).items).toHaveLength(0);
    await moderateComment(moderatorUserId, reply.id, "APPROVED");

    const notifications = await listUserNotifications(parentUserId, { type: "REPLY" });
    expect(notifications.items).toHaveLength(1);
    expect(notifications.items[0]).toMatchObject({
      type: "REPLY",
      commentId: reply.id,
      parentCommentId: parent.id,
      author: { id: replyUserId },
      lesson: { id: lessonId },
    });
    const outbox = await prisma.notificationOutbox.findUnique({
      where: { idempotencyKey: `reply:${parentUserId}:${reply.id}` },
      select: { status: true },
    });
    expect(outbox?.status).toBe("COMPLETED");

    const report = await reportLessonComment(reporterUserId, reply.id, "SPAM", "Release QA report workflow.");
    await expect(reportLessonComment(reporterUserId, reply.id, "SPAM"))
      .rejects.toMatchObject({ statusCode: 409 });
    expect((await listCommentReports(moderatorUserId, { lessonId })).map(({ id }) => id)).toContain(report.id);
    await reviewCommentReport(moderatorUserId, report.id, "DISMISSED");
    expect((await listCommentReports(moderatorUserId, { lessonId })).map(({ id }) => id)).not.toContain(report.id);
    expect((await getCommentHistory(moderatorUserId, reply.id)).reports.map(({ id }) => id)).toContain(report.id);
  }, 30_000);

  it("streams actual local media, records its measured size, enforces quota, records failures, and resets by IST day", async () => {
    const completed = await recordLessonDownload(parentUserId, lessons[0].id, {
      courseId: courseId!,
      expectedTitle: lessons[0].title,
      browser: "Release QA HTTP client",
      deviceInfo: "Temporary test client",
    });
    const downloadPath = new URL(completed.downloadUrl).pathname;
    const streamed = await request(app)
      .get(downloadPath)
      .buffer(true)
      .parse((response, callback) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
        response.on("end", () => callback(null, Buffer.concat(chunks)));
      });
    const body = Buffer.isBuffer(streamed.body) ? streamed.body : Buffer.from(streamed.body);
    const expectedBytes = fs.statSync(mediaPath).size;
    expect(streamed.status).toBe(200);
    expect(streamed.headers["content-length"]).toBe(String(expectedBytes));
    expect(body.byteLength).toBe(expectedBytes);
    expect(body.subarray(4, 8).toString("ascii")).toBe("ftyp");

    let completedRecord = null as Awaited<ReturnType<typeof prisma.download.findUnique>>;
    for (let attempt = 0; attempt < 40; attempt++) {
      completedRecord = await prisma.download.findFirst({
        where: { userId: parentUserId, lessonId: lessons[0].id },
        orderBy: { createdAt: "desc" },
      });
      if (completedRecord?.status === "COMPLETED") break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(completedRecord?.status).toBe("COMPLETED");
    expect(completedRecord?.fileSizeBytes).toBe(BigInt(expectedBytes));
    const history = await getDownloadHistoryPage(parentUserId);
    expect(history.items.find(({ lesson }) => lesson.id === lessons[0].id)).toMatchObject({
      status: "COMPLETED",
      fileSizeBytes: expectedBytes,
    });
    expect((await getDownloadUsage(parentUserId)).dailyQuota).toMatchObject({
      allowed: 1,
      consumed: 1,
      remaining: 0,
    });

    await expect(recordLessonDownload(parentUserId, lessons[1].id, { courseId: courseId! }))
      .rejects.toMatchObject<DownloadLimitError>({ statusCode: 502 });
    const invalidSourceFailure = await prisma.download.findFirst({
      where: { userId: parentUserId, lessonId: lessons[1].id },
      orderBy: { createdAt: "desc" },
    });
    expect(invalidSourceFailure?.status).toBe("FAILED");
    expect((await getDownloadUsage(parentUserId)).dailyQuota.remaining).toBe(0);

    await expect(recordLessonDownload(parentUserId, lessons[2].id, { courseId: courseId! }))
      .rejects.toMatchObject<DownloadLimitError>({ statusCode: 429 });
    const quotaFailure = await prisma.download.findFirst({
      where: { userId: parentUserId, lessonId: lessons[2].id },
      orderBy: { createdAt: "desc" },
    });
    expect(quotaFailure?.status).toBe("FAILED");
    expect((await getDownloadUsage(parentUserId)).dailyQuota.remaining).toBe(0);

    await prisma.download.update({
      where: { id: completedRecord!.id },
      data: { createdAt: new Date(getDayStart().getTime() - 1_000) },
    });
    expect((await getDownloadUsage(parentUserId)).dailyQuota).toMatchObject({
      allowed: 1,
      consumed: 0,
      remaining: 1,
    });
    const afterReset = await recordLessonDownload(parentUserId, lessons[2].id, { courseId: courseId! });
    expect(afterReset.duplicate).toBe(true);
    expect(afterReset.usage.dailyQuota.remaining).toBe(0);
  }, 30_000);

  it("requires OTP again after trusted-device revocation and preserves only the current session on password change", async () => {
    emailMocks.sendLoginOtp.mockClear();
    emailMocks.sendSecurityAlertEmail.mockClear();
    emailMocks.state.latestOtp = "";

    const userId = await createUser("Security");
    const oldPassword = "Release-QA-Old-Password-2026!";
    const newPassword = "Release-QA-New-Password-2026!";
    await prisma.user.update({
      where: { id: userId },
      data: { passwordHash: await bcrypt.hash(oldPassword, 10) },
    });
    const userAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0.0.0";
    const metadata = { ipAddress: "127.0.0.1", userAgent };
    const deviceHash = createHash("sha256").update(`${userAgent}|127.0.0.1`).digest("hex");
    await prisma.trustedDevice.create({
      data: {
        userId,
        deviceHash,
        ipAddress: "127.0.0.1",
        trustedUntil: new Date(Date.now() + 60 * 60_000),
      },
    });

    const trustedLogin = await loginUser({ email: `qa-security-${suffix}@example.test`, password: oldPassword }, metadata);
    expect(trustedLogin.verificationRequired).toBe(false);
    const oldSessionId = (jwt.verify(trustedLogin.token, process.env.JWT_SECRET!) as jwt.JwtPayload).sid as string;
    const trustedDevice = await prisma.trustedDevice.findUniqueOrThrow({
      where: { userId_deviceHash: { userId, deviceHash } },
      select: { id: true },
    });
    await revokeTrustedDevice(userId, trustedDevice.id);
    expect((await listUserSessions(userId)).map(({ id }) => id)).toContain(oldSessionId);

    const nextLogin = await loginUser({ email: `qa-security-${suffix}@example.test`, password: oldPassword }, metadata);
    expect(nextLogin.verificationRequired).toBe(true);
    expect(emailMocks.sendLoginOtp).toHaveBeenCalledOnce();
    expect(emailMocks.state.latestOtp).toMatch(/^\d{6}$/u);

    const verifiedLogin = await verifyLoginOtp({
      challengeId: nextLogin.challengeId,
      code: emailMocks.state.latestOtp,
      trustDevice: false,
    }, metadata);
    const currentSessionId = (jwt.verify(verifiedLogin.token, process.env.JWT_SECRET!) as jwt.JwtPayload).sid as string;
    expect(currentSessionId).toBeTruthy();

    const previousEmailProvider = process.env.EMAIL_PROVIDER;
    process.env.EMAIL_PROVIDER = "disabled-for-release-qa";
    try {
      await changeUserPassword(userId, {
        currentPassword: oldPassword,
        newPassword,
        confirmPassword: newPassword,
      }, metadata, currentSessionId);
    } finally {
      if (previousEmailProvider === undefined) delete process.env.EMAIL_PROVIDER;
      else process.env.EMAIL_PROVIDER = previousEmailProvider;
    }

    const updatedUser = await prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { passwordHash: true },
    });
    expect(await bcrypt.compare(newPassword, updatedUser.passwordHash)).toBe(true);
    const activeSessions = await listUserSessions(userId, currentSessionId);
    expect(activeSessions.map(({ id }) => id)).toEqual([currentSessionId]);
    const oldSession = await prisma.session.findUniqueOrThrow({ where: { id: oldSessionId } });
    expect(oldSession.revokedAt).not.toBeNull();
  }, 30_000);
});
