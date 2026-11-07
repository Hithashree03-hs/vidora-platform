import { beforeEach, describe, expect, it, vi } from "vitest";
import jwt from "jsonwebtoken";

const { prismaMock } = vi.hoisted(() => {
  const mock = {
    lesson: { findUnique: vi.fn() },
    enrollment: { findUnique: vi.fn() },
    user: { findUnique: vi.fn() },
    subscription: { findFirst: vi.fn() },
    download: { count: vi.fn(), create: vi.fn(), findFirst: vi.fn(), updateMany: vi.fn() },
    $queryRaw: vi.fn(),
    $transaction: vi.fn(),
  };
  return { prismaMock: mock };
});
vi.mock("../src/config/prisma.js", () => ({ default: prismaMock }));

import { DownloadLimitError, getDownloadUsage, recordLessonDownload } from "../src/services/download.service.js";

beforeEach(() => {
  vi.clearAllMocks();
  process.env.JWT_SECRET = "quota-test-download-secret-with-more-than-32-characters";
  process.env.API_PUBLIC_URL = "http://localhost:5000";
  process.env.DOWNLOAD_ALLOWED_HOSTS = "media.example.test";
  prismaMock.lesson.findUnique.mockResolvedValue({
    id: "lesson-1", title: "Lesson one", videoUrl: "https://media.example.test/lesson.mp4",
    course: { id: "course-1", published: true, minimumPlan: "FREE" },
  });
  prismaMock.enrollment.findUnique.mockResolvedValue({ id: "enrollment-1" });
  prismaMock.user.findUnique.mockResolvedValue({ id: "user-1", plan: "FREE" });
  prismaMock.subscription.findFirst.mockResolvedValue(null);
  prismaMock.download.count.mockResolvedValue(0);
  prismaMock.download.findFirst.mockResolvedValue(null);
  prismaMock.download.create.mockResolvedValue({ id: "failed-record" });
  prismaMock.download.updateMany.mockResolvedValue({ count: 1 });
  prismaMock.$queryRaw.mockResolvedValue([]);
  prismaMock.$transaction.mockImplementation(async (callback: (tx: typeof prismaMock) => unknown) => callback(prismaMock));
});

describe("download quota handling", () => {
  it("uses a current paid subscription rather than trusting User.plan", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ id: "user-1", plan: "GOLD" });
    prismaMock.subscription.findFirst.mockResolvedValue({ plan: "BRONZE", expiresAt: new Date(Date.now() + 86_400_000) });

    await expect(getDownloadUsage("user-1")).resolves.toMatchObject({ plan: "BRONZE", limit: 5, remaining: 5 });
  });

  it("rejects a new lesson at the existing Free limit without changing the limit", async () => {
    prismaMock.download.count.mockResolvedValue(1);

    await expect(recordLessonDownload("user-1", "lesson-1"))
      .rejects.toMatchObject<Partial<DownloadLimitError>>({ statusCode: 429 });
    expect(prismaMock.download.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ userId: "user-1", lessonId: "lesson-1", status: "FAILED", plan: "FREE" }),
    }));
    expect(prismaMock.download.create.mock.calls.some(([input]) => input.data.status === "AUTHORIZED")).toBe(false);
  });

  it("fails before creating a download authorization when the media host is not configured", async () => {
    process.env.DOWNLOAD_ALLOWED_HOSTS = "";

    await expect(recordLessonDownload("user-1", "lesson-1"))
      .rejects.toMatchObject<Partial<DownloadLimitError>>({
        statusCode: 502,
        message: expect.stringContaining("DOWNLOAD_ALLOWED_HOSTS"),
      });

    expect(prismaMock.$transaction).not.toHaveBeenCalled();
    expect(prismaMock.download.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "FAILED" }),
    }));
  });

  it("rejects non-HTTPS or non-MP4 lesson media before authorizing a download", async () => {
    prismaMock.lesson.findUnique.mockResolvedValue({
      id: "lesson-1", title: "Lesson one", videoUrl: "https://media.example.test/lesson.m3u8",
      course: { id: "course-1", published: true, minimumPlan: "FREE" },
    });

    await expect(recordLessonDownload("user-1", "lesson-1"))
      .rejects.toMatchObject<Partial<DownloadLimitError>>({ statusCode: 409, message: expect.stringContaining("direct HTTPS MP4") });
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it("reuses today's same-lesson authorization at the quota boundary", async () => {
    prismaMock.download.count.mockResolvedValue(1);
    prismaMock.download.findFirst.mockResolvedValue({ id: "existing-download", status: "AUTHORIZED" });

    const result = await recordLessonDownload("user-1", "lesson-1");
    expect(result).toMatchObject({ duplicate: true, usage: { used: 1, limit: 1, remaining: 0 } });
    const token = new URL(result.downloadUrl).pathname.split("/").pop() ?? "";
    expect(jwt.decode(token)).toMatchObject({ downloadId: "existing-download", userId: "user-1", lessonId: "lesson-1" });
    expect(prismaMock.download.create).not.toHaveBeenCalled();
  });

  it("re-authorizes a failed same-day transfer while failed rows do not consume quota", async () => {
    prismaMock.download.findFirst.mockResolvedValue({ id: "failed-download", status: "FAILED" });

    const result = await recordLessonDownload("user-1", "lesson-1");
    expect(result).toMatchObject({ duplicate: true, usage: { used: 0, limit: 1, remaining: 1 } });
    expect(prismaMock.download.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "failed-download", status: "FAILED" },
      data: expect.objectContaining({ status: "AUTHORIZED", plan: "FREE" }),
    }));
    expect(prismaMock.download.create).not.toHaveBeenCalled();
  });
});
