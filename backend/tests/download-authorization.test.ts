import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import jwt from "jsonwebtoken";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    download: { findFirst: vi.fn(), update: vi.fn(), updateMany: vi.fn(), count: vi.fn() },
    enrollment: { findUnique: vi.fn() },
    user: { findUnique: vi.fn() },
    subscription: { findMany: vi.fn() },
  },
}));
vi.mock("../src/config/prisma.js", () => ({ default: prismaMock }));

import { DownloadLimitError, getAuthorizedDownload } from "../src/services/download.service.js";

const secret = "unit-test-download-signing-secret-with-32-characters";
const record = {
  id: "download-1", userId: "user-1", lessonId: "lesson-1", plan: "FREE",
  lesson: {
    videoUrl: "https://media.example.test/lesson.mp4", title: "Lesson one", courseId: "course-1",
    course: { published: true, minimumPlan: "FREE" },
  },
};

function signedToken(claims: Record<string, unknown> = {}) {
  return jwt.sign({ kind: "lesson-download", downloadId: "download-1", userId: "user-1", lessonId: "lesson-1", ...claims }, secret, { expiresIn: "5m" });
}

describe("signed download authorization", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.JWT_SECRET = secret;
    process.env.DOWNLOAD_ALLOWED_HOSTS = "media.example.test";
    prismaMock.download.findFirst.mockResolvedValue(record);
    prismaMock.enrollment.findUnique.mockResolvedValue({ id: "enrollment-1" });
    prismaMock.user.findUnique.mockResolvedValue({ id: "user-1", plan: "FREE" });
    prismaMock.subscription.findMany.mockResolvedValue([]);
    prismaMock.download.count.mockResolvedValue(0);
    prismaMock.download.updateMany.mockResolvedValue({ count: 1 });
    fetchMock.mockResolvedValue(new Response(new ReadableStream<Uint8Array>({ start(controller) { controller.close(); } }), {
      status: 200, headers: { "content-type": "video/mp4" },
    }));
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => vi.unstubAllGlobals());

  it.each(["not-a-jwt", jwt.sign({ kind: "other", downloadId: "download-1", userId: "user-1", lessonId: "lesson-1" }, secret)])(
    "rejects invalid or wrong-purpose tokens before looking up a download",
    async (token) => {
      await expect(getAuthorizedDownload(token)).rejects.toMatchObject<Partial<DownloadLimitError>>({ statusCode: 401 });
      expect(prismaMock.download.findFirst).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it("rejects an expired signed token", async () => {
    const token = jwt.sign({ kind: "lesson-download", downloadId: "download-1", userId: "user-1", lessonId: "lesson-1" }, secret, { expiresIn: -1 });
    await expect(getAuthorizedDownload(token)).rejects.toMatchObject<Partial<DownloadLimitError>>({ statusCode: 401 });
    expect(prismaMock.download.findFirst).not.toHaveBeenCalled();
  });

  it("rejects a correctly signed token with malformed identity claim types", async () => {
    await expect(getAuthorizedDownload(signedToken({ downloadId: 17 })))
      .rejects.toMatchObject<Partial<DownloadLimitError>>({ statusCode: 401 });
    expect(prismaMock.download.findFirst).not.toHaveBeenCalled();
  });

  it("binds the signed identity to the persisted authorization and current enrollment", async () => {
    const result = await getAuthorizedDownload(signedToken(), "bytes=0-99");
    expect(prismaMock.download.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "download-1", userId: "user-1", lessonId: "lesson-1", status: { in: ["AUTHORIZED", "STREAMING", "COMPLETED", "FAILED"] } },
    }));
    expect(prismaMock.enrollment.findUnique).toHaveBeenCalledWith({
      where: { userId_courseId: { userId: "user-1", courseId: "course-1" } }, select: { id: true },
    });
    expect(fetchMock).toHaveBeenCalledWith(new URL(record.lesson.videoUrl), expect.objectContaining({
      headers: { Range: "bytes=0-99" }, redirect: "error",
    }));
    expect(result).toMatchObject({ title: "Lesson one", downloadId: "download-1" });
  });

  it("keeps paid download access after cancellation until the subscription expiry date", async () => {
    prismaMock.download.findFirst.mockResolvedValueOnce({
      ...record,
      lesson: { ...record.lesson, course: { published: true, minimumPlan: "GOLD" } },
    });
    prismaMock.subscription.findMany.mockResolvedValueOnce([{
      plan: "GOLD",
      status: "CANCELLED",
      expiresAt: new Date(Date.now() + 86_400_000),
      razorpayOrderId: "order-paid",
      razorpayPaymentId: "payment-paid",
      invoiceNumber: "VID-20261115-TEST",
    }]);

    await expect(getAuthorizedDownload(signedToken())).resolves.toMatchObject({ downloadId: "download-1" });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("blocks paid-only downloads after a cancelled subscription has expired", async () => {
    prismaMock.download.findFirst.mockResolvedValueOnce({
      ...record,
      lesson: { ...record.lesson, course: { published: true, minimumPlan: "GOLD" } },
    });
    prismaMock.user.findUnique.mockResolvedValueOnce({ id: "user-1", plan: "GOLD" });
    prismaMock.subscription.findMany.mockResolvedValueOnce([{
      plan: "GOLD",
      status: "CANCELLED",
      expiresAt: new Date(Date.now() - 86_400_000),
      razorpayOrderId: "order-paid",
      razorpayPaymentId: "payment-paid",
      invoiceNumber: "VID-20261115-TEST",
    }]);

    await expect(getAuthorizedDownload(signedToken())).rejects.toMatchObject<Partial<DownloadLimitError>>({ statusCode: 403 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("stops before upstream fetch when the current enrollment is missing", async () => {
    prismaMock.enrollment.findUnique.mockResolvedValue(null);
    await expect(getAuthorizedDownload(signedToken())).rejects.toMatchObject<Partial<DownloadLimitError>>({ statusCode: 403 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("stops before upstream fetch when the host is outside the exact allowlist", async () => {
    process.env.DOWNLOAD_ALLOWED_HOSTS = "example.test";
    await expect(getAuthorizedDownload(signedToken())).rejects.toMatchObject<Partial<DownloadLimitError>>({ statusCode: 502 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("marks an authorization failed when the allowed video URL is unavailable", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));

    await expect(getAuthorizedDownload(signedToken())).rejects.toMatchObject<Partial<DownloadLimitError>>({
      statusCode: 502,
      message: "The course video is temporarily unavailable.",
    });

    expect(prismaMock.download.updateMany).toHaveBeenCalledWith({
      where: { id: "download-1", status: { in: ["AUTHORIZED", "STREAMING"] } },
      data: { status: "FAILED" },
    });
  });

  it("enforces simultaneous download limit when active streaming streams exceed threshold", async () => {
    // FREE plan allows 1 simultaneous download. If 1 is already streaming:
    prismaMock.download.count
      .mockResolvedValueOnce(0) // count today
      .mockResolvedValueOnce(0) // count month
      .mockResolvedValueOnce(1); // activeStreams count

    await expect(getAuthorizedDownload(signedToken())).rejects.toMatchObject<Partial<DownloadLimitError>>({
      statusCode: 429,
      message: expect.stringContaining("simultaneous active download"),
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
