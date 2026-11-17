import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    download: { findFirst: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() },
  },
}));

vi.mock("../src/config/prisma.js", () => ({ default: prismaMock }));

import { getDownloadHistory, getDownloadHistoryPage, markDownloadCompleted } from "../src/services/download.service.js";

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.download.updateMany.mockResolvedValue({ count: 0 });
  prismaMock.download.findFirst.mockResolvedValue({ id: "download-cursor" });
  prismaMock.download.findMany.mockResolvedValue([]);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("download history status and size", () => {
  it("returns stable cursor pages so history is not capped at the first batch", async () => {
    const record = (id: string, createdAt: Date) => ({
      id,
      createdAt,
      status: "COMPLETED",
      plan: "FREE",
      fileSizeBytes: BigInt(100),
      lesson: {
        id: `lesson-${id}`,
        title: `Lesson ${id}`,
        videoUrl: null,
        downloads: [],
        course: { title: "Python Programming", thumbnail: null },
      },
    });
    const newest = record("download-newest", new Date("2026-11-17T12:00:00.000Z"));
    const next = record("download-next", new Date("2026-11-17T11:00:00.000Z"));
    const final = record("download-final", new Date("2026-11-17T10:00:00.000Z"));
    prismaMock.download.findMany.mockResolvedValueOnce([newest, next]);

    const firstPage = await getDownloadHistoryPage("user-1", { limit: 1 });
    expect(firstPage.items.map(({ id }) => id)).toEqual([newest.id]);
    expect(firstPage.hasMore).toBe(true);
    expect(firstPage.nextCursor).toEqual(expect.any(String));

    prismaMock.download.findMany.mockResolvedValueOnce([next, final]);
    const secondPage = await getDownloadHistoryPage("user-1", { limit: 1, cursor: firstPage.nextCursor! });
    expect(prismaMock.download.findMany.mock.calls[1]?.[0].where).toMatchObject({
      userId: "user-1",
      OR: [
        { createdAt: { lt: newest.createdAt } },
        { createdAt: newest.createdAt, id: { lt: newest.id } },
      ],
    });
    expect(secondPage.items.map(({ id }) => id)).toEqual([next.id]);
    expect(secondPage.hasMore).toBe(true);
    prismaMock.download.findMany.mockResolvedValueOnce([final]);
    const lastPage = await getDownloadHistoryPage("user-1", { limit: 1, cursor: secondPage.nextCursor! });
    expect(lastPage.items.map(({ id }) => id)).toEqual([final.id]);
    expect(lastPage.hasMore).toBe(false);
    expect(lastPage.nextCursor).toBeNull();
  });

  it("rejects a pagination cursor belonging to another account", async () => {
    const first = new Date("2026-11-17T12:00:00.000Z");
    const cursor = Buffer.from(JSON.stringify({ id: "someone-elses-download", createdAt: first.toISOString() }), "utf8").toString("base64url");
    prismaMock.download.findFirst.mockResolvedValueOnce(null);
    await expect(getDownloadHistoryPage("user-1", { cursor })).rejects.toMatchObject({ statusCode: 400 });
  });

  it("expires old unused authorizations after the signed download link expires", async () => {
    prismaMock.download.findMany.mockResolvedValueOnce([{
      id: "download-stale",
      createdAt: new Date(Date.now() - 6 * 60_000),
      status: "AUTHORIZED",
      plan: "FREE",
      fileSizeBytes: null,
      lesson: {
        id: "lesson-1",
        title: "Python Basics",
        videoUrl: null,
        downloads: [],
        course: { title: "Python Programming", thumbnail: null },
      },
    }]);

    const [record] = await getDownloadHistory("user-1");
    const update = prismaMock.download.updateMany.mock.calls[0]?.[0];
    expect(update.where).toMatchObject({ userId: "user-1", id: { in: ["download-stale"] }, status: "AUTHORIZED" });
    expect(update.data).toEqual({ status: "EXPIRED" });
    expect(record.status).toBe("EXPIRED");
  });

  it("keeps expired authorizations expired in later history requests", async () => {
    prismaMock.download.findMany.mockResolvedValueOnce([{
      id: "download-expired",
      createdAt: new Date(Date.now() - 6 * 60_000),
      status: "EXPIRED",
      plan: "FREE",
      fileSizeBytes: null,
      lesson: {
        id: "lesson-1",
        title: "Python Basics",
        downloads: [],
        course: { title: "Python Programming", thumbnail: null },
      },
    }]);

    const [record] = await getDownloadHistory("user-1");
    expect(record.status).toBe("EXPIRED");
    expect(prismaMock.download.updateMany).not.toHaveBeenCalled();
  });

  it("uses a known size from another download of the same lesson for older rows", async () => {
    prismaMock.download.findMany.mockResolvedValueOnce([{
      id: "download-old",
      createdAt: new Date("2026-11-01T00:00:00.000Z"),
      status: "COMPLETED",
      plan: "FREE",
      fileSizeBytes: null,
      lesson: {
        id: "lesson-1",
        title: "Python Basics",
        downloads: [{ fileSizeBytes: BigInt(2_874_197) }],
        course: { title: "Python Programming", thumbnail: null },
      },
    }]);

    const [record] = await getDownloadHistory("user-1");

    expect(record).toMatchObject({
      fileSizeBytes: 2_874_197,
      lesson: { id: "lesson-1", title: "Python Basics", course: { title: "Python Programming" } },
    });
    expect(record.lesson).not.toHaveProperty("downloads");
  });

  it("backfills an older completed row from the allow-listed media server's HEAD response", async () => {
    const url = "https://media.example.test/lesson.mp4";
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, {
      status: 200,
      headers: { "content-length": "654321" },
    }));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("DOWNLOAD_ALLOWED_HOSTS", "media.example.test");
    prismaMock.download.findMany.mockResolvedValueOnce([{
      id: "download-old",
      createdAt: new Date("2026-11-01T00:00:00.000Z"),
      status: "COMPLETED",
      plan: "FREE",
      fileSizeBytes: null,
      lesson: {
        id: "lesson-1",
        title: "Python Basics",
        videoUrl: url,
        downloads: [],
        course: { title: "Python Programming", thumbnail: null },
      },
    }]);

    const [record] = await getDownloadHistory("user-1");

    expect(record.fileSizeBytes).toBe(654_321);
    expect(fetchMock).toHaveBeenCalledWith(new URL(url), expect.objectContaining({ method: "HEAD" }));
    expect(prismaMock.download.updateMany).toHaveBeenCalledWith({
      where: { lessonId: "lesson-1", status: "COMPLETED", fileSizeBytes: null },
      data: { fileSizeBytes: BigInt(654_321) },
    });
  });

  it("stores the measured full response size when the media server omits Content-Length", async () => {
    await markDownloadCompleted("download-1", 2_874_197);

    expect(prismaMock.download.updateMany).toHaveBeenCalledWith({
      where: { id: "download-1", status: { in: ["AUTHORIZED", "STREAMING"] } },
      data: { status: "COMPLETED", fileSizeBytes: BigInt(2_874_197) },
    });
  });
});
