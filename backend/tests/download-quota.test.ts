import { beforeEach, describe, expect, it, vi } from "vitest";
import jwt from "jsonwebtoken";

const { prismaMock } = vi.hoisted(() => {
  const mock = {
    lesson: { findUnique: vi.fn() },
    enrollment: { findUnique: vi.fn() },
    user: { findUnique: vi.fn() },
    subscription: { findMany: vi.fn() },
    download: { count: vi.fn(), create: vi.fn(), findFirst: vi.fn(), updateMany: vi.fn() },
    $queryRaw: vi.fn(),
    $transaction: vi.fn(),
  };
  return { prismaMock: mock };
});
vi.mock("../src/config/prisma.js", () => ({ default: prismaMock }));

import {
  DownloadLimitError,
  getDownloadUsage,
  getMonthStart,
  recordLessonDownload,
} from "../src/services/download.service.js";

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
  prismaMock.subscription.findMany.mockResolvedValue([]);
  prismaMock.download.count.mockResolvedValue(0);
  prismaMock.download.findFirst.mockResolvedValue(null);
  prismaMock.download.create.mockResolvedValue({ id: "failed-record" });
  prismaMock.download.updateMany.mockResolvedValue({ count: 1 });
  prismaMock.$queryRaw.mockResolvedValue([]);
  prismaMock.$transaction.mockImplementation(async (callback: (tx: typeof prismaMock) => unknown) => callback(prismaMock));
});

describe("download quota handling", () => {
  it("expires stale unused authorizations before counting daily quota", async () => {
    const order: string[] = [];
    prismaMock.download.updateMany.mockImplementation(async () => {
      order.push("expire stale links");
      return { count: 1 };
    });
    prismaMock.download.count.mockImplementation(async () => {
      order.push("count quota");
      return 0;
    });

    const usage = await getDownloadUsage("user-1");

    expect(prismaMock.download.updateMany).toHaveBeenCalledWith({
      where: {
        userId: "user-1",
        status: "AUTHORIZED",
        createdAt: { lt: expect.any(Date) },
      },
      data: { status: "EXPIRED" },
    });
    const expiryCutoff = prismaMock.download.updateMany.mock.calls[0]?.[0].where.createdAt.lt as Date;
    expect(Date.now() - expiryCutoff.getTime()).toBeGreaterThanOrEqual(5 * 60_000);
    expect(order.indexOf("expire stale links")).toBeLessThan(order.indexOf("count quota"));
    expect(usage).toMatchObject({ used: 0, remaining: 1 });
  });

  it("uses a current paid subscription rather than trusting User.plan", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ id: "user-1", plan: "GOLD" });
    prismaMock.subscription.findMany.mockResolvedValue([{
      plan: "BRONZE", status: "ACTIVE", expiresAt: new Date(Date.now() + 86_400_000),
      razorpayOrderId: "order_1", razorpayPaymentId: "payment_1", invoiceNumber: "VID-20261112-TEST",
    }]);

    await expect(getDownloadUsage("user-1")).resolves.toMatchObject({ plan: "BRONZE", limit: 5, remaining: 5 });
  });

  it("does not grant paid download access from a DEMO row in production", async () => {
    const previousNodeEnv = process.env.NODE_ENV;
    const previousDemoFlag = process.env.DEMO_PAYMENTS_ENABLED;
    process.env.NODE_ENV = "production";
    process.env.DEMO_PAYMENTS_ENABLED = "true";
    prismaMock.user.findUnique.mockResolvedValue({ id: "user-1", plan: "GOLD" });
    prismaMock.subscription.findMany.mockResolvedValue([{
      plan: "GOLD", status: "ACTIVE", expiresAt: new Date(Date.now() + 86_400_000),
      razorpayOrderId: null, razorpayPaymentId: null, invoiceNumber: "DEMO-123-ABC",
    }]);

    try {
      await expect(getDownloadUsage("user-1")).resolves.toMatchObject({ plan: "FREE", limit: 1 });
    } finally {
      if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previousNodeEnv;
      if (previousDemoFlag === undefined) delete process.env.DEMO_PAYMENTS_ENABLED;
      else process.env.DEMO_PAYMENTS_ENABLED = previousDemoFlag;
    }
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
  it("rejects download request when lesson does not belong to the requested courseId", async () => {
    await expect(recordLessonDownload("user-1", "lesson-1", { courseId: "different-course" }))
      .rejects.toMatchObject<Partial<DownloadLimitError>>({
        statusCode: 400,
        message: "The requested lesson does not belong to this course.",
      });
    expect(prismaMock.download.create).not.toHaveBeenCalled();
  });

  it("rejects a stale lesson title before recording history or consuming quota", async () => {
    await expect(recordLessonDownload("user-1", "lesson-1", {
      courseId: "course-1",
      expectedTitle: "Authorized Cloudinary MP4 Download Test",
    })).rejects.toMatchObject<Partial<DownloadLimitError>>({ statusCode: 409 });
    expect(prismaMock.download.create).not.toHaveBeenCalled();
    expect(prismaMock.download.count).not.toHaveBeenCalled();
  });

  it("calculates comprehensive quota details including daily, monthly, and reset times", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ id: "user-1", plan: "SILVER" });
    const expiresAt = new Date(Date.now() + 15 * 86_400_000);
    prismaMock.subscription.findMany.mockResolvedValue([{
      plan: "SILVER",
      status: "ACTIVE",
      expiresAt,
      razorpayOrderId: "order_1", razorpayPaymentId: "payment_1", invoiceNumber: "VID-20261112-TEST",
    }]);
    // Count today = 3, count month = 10
    prismaMock.download.count
      .mockResolvedValueOnce(3)
      .mockResolvedValueOnce(10);

    const usage = await getDownloadUsage("user-1");
    expect(usage.plan).toBe("SILVER");
    expect(usage.used).toBe(3);
    expect(usage.limit).toBe(15);
    expect(usage.remaining).toBe(12);
    expect(usage.totalAllowed).toBe(15);
    expect(usage.consumed).toBe(3);
    expect(usage.dailyQuota).toEqual({ allowed: 15, consumed: 3, remaining: 12 });
    expect(usage.monthlyQuota).toEqual({ allowed: 450, consumed: 10, remaining: 440 });
    expect(usage.subscriptionStatus).toBe("ACTIVE");
    expect(usage.currentSubscriptionStatus).toBe("ACTIVE");
    expect(usage.subscriptionExpiry).toEqual(expiresAt);
    expect(typeof usage.nextResetTime).toBe("string");
    expect(new Date(usage.nextResetTime).getTime()).toBeGreaterThan(Date.now());
  });

  it("rejects download when monthly quota has been exhausted", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ id: "user-1", plan: "BRONZE" });
    prismaMock.subscription.findMany.mockResolvedValue([{
      plan: "BRONZE",
      status: "ACTIVE",
      expiresAt: new Date(Date.now() + 10 * 86_400_000),
      razorpayOrderId: "order_1", razorpayPaymentId: "payment_1", invoiceNumber: "VID-20261112-TEST",
    }]);

    const monthStartTime = getMonthStart().getTime();
    prismaMock.download.count.mockImplementation(async (args?: any) => {
      if (args?.where?.createdAt?.gte?.getTime() === monthStartTime) {
        return 150;
      }
      return 0;
    });

    await expect(recordLessonDownload("user-1", "lesson-1"))
      .rejects.toMatchObject<Partial<DownloadLimitError>>({
        statusCode: 429,
        message: expect.stringContaining("per month"),
      });
  });

  it("supports configurable download limits via environment variables", async () => {
    process.env.DOWNLOAD_LIMIT_FREE = "3";
    process.env.DOWNLOAD_MONTHLY_LIMIT_FREE = "90";

    prismaMock.user.findUnique.mockResolvedValue({ id: "user-1", plan: "FREE" });
    prismaMock.subscription.findMany.mockResolvedValue([]);
    prismaMock.download.count.mockResolvedValue(1);

    const usage = await getDownloadUsage("user-1");
    expect(usage.limit).toBe(3);
    expect(usage.remaining).toBe(2);
    expect(usage.monthlyQuota.allowed).toBe(90);

    delete process.env.DOWNLOAD_LIMIT_FREE;
    delete process.env.DOWNLOAD_MONTHLY_LIMIT_FREE;
  });
});
