import { beforeEach, describe, expect, it, vi } from "vitest";
import jwt from "jsonwebtoken";

const { prismaMock, state } = vi.hoisted(() => {
  const lessons = [
    {
      id: "html-css-lesson",
      title: "HTML and CSS Fundamentals",
      courseId: "web-development-course",
      courseTitle: "Complete Web Development",
      videoUrl: "https://media.example.test/02-html-and-css-fundamentals.mp4",
      fileSizeBytes: 2_666_221,
    },
    {
      id: "cloudinary-sample-lesson",
      title: "Authorized Cloudinary MP4 Download Test",
      courseId: "cloudinary-sample-course",
      courseTitle: "Complete Web Development",
      videoUrl: "https://res.cloudinary.com/example/video/upload/v1/authorized-cloudinary-sample.mp4",
      fileSizeBytes: 3_145_728,
    },
  ];
  const state = { lessons, downloads: [] as Array<Record<string, any>> };
  const mock = {
    lesson: { findUnique: vi.fn() },
    enrollment: { findUnique: vi.fn() },
    user: { findUnique: vi.fn() },
    subscription: { findMany: vi.fn() },
    download: {
      count: vi.fn(),
      create: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    $queryRaw: vi.fn(),
    $transaction: vi.fn(),
  };
  return { prismaMock: mock, state };
});

vi.mock("../src/config/prisma.js", () => ({ default: prismaMock }));

import {
  getAuthorizedDownload,
  getDownloadHistory,
  recordLessonDownload,
} from "../src/services/download.service.js";

const secret = "download-mapping-regression-test-secret-32-characters";

describe("lesson download mapping", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    state.downloads = [];
    process.env.JWT_SECRET = secret;
    process.env.API_PUBLIC_URL = "http://localhost:5000";
    process.env.DOWNLOAD_ALLOWED_HOSTS = "media.example.test,res.cloudinary.com";
    prismaMock.lesson.findUnique.mockImplementation(async ({ where }: any) => {
      const lesson = state.lessons.find((entry) => entry.id === where.id);
      if (!lesson) return null;
      return {
        id: lesson.id,
        title: lesson.title,
        videoUrl: lesson.videoUrl,
        course: { id: lesson.courseId, published: true, minimumPlan: "FREE" },
      };
    });
    prismaMock.enrollment.findUnique.mockResolvedValue({ id: "enrollment-1" });
    prismaMock.user.findUnique.mockResolvedValue({ id: "user-1", plan: "FREE" });
    prismaMock.subscription.findMany.mockResolvedValue([]);
    prismaMock.download.count.mockResolvedValue(0);
    prismaMock.download.create.mockImplementation(async ({ data }: any) => {
      const id = `download-${data.lessonId}`;
      const lesson = state.lessons.find((entry) => entry.id === data.lessonId)!;
      state.downloads.push({
        id,
        userId: data.userId,
        lessonId: data.lessonId,
        status: data.status,
        plan: data.plan,
        fileSizeBytes: null,
        createdAt: new Date(),
        lesson: {
          id: lesson.id,
          title: lesson.title,
          videoUrl: lesson.videoUrl,
          courseId: lesson.courseId,
          course: { title: lesson.courseTitle, thumbnail: null },
        },
      });
      state.downloads[state.downloads.length - 1].lesson.course.published = true;
      state.downloads[state.downloads.length - 1].lesson.course.minimumPlan = "FREE";
      return { id };
    });
    prismaMock.download.findFirst.mockImplementation(async ({ where }: any) => {
      if (where?.fileSizeBytes) {
        const lesson = state.lessons.find((entry) => entry.id === where.lessonId);
        return lesson ? { fileSizeBytes: BigInt(lesson.fileSizeBytes) } : null;
      }
      if (where?.id) return state.downloads.find((entry) => entry.id === where.id) ?? null;
      return null;
    });
    prismaMock.download.findMany.mockImplementation(async () => state.downloads);
    prismaMock.download.update.mockImplementation(async ({ where, data }: any) => {
      const row = state.downloads.find((entry) => entry.id === where.id);
      if (row) Object.assign(row, data);
      return row;
    });
    prismaMock.download.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.$queryRaw.mockResolvedValue([]);
    prismaMock.$transaction.mockImplementation(async (callback: (tx: typeof prismaMock) => unknown) => callback(prismaMock));
    fetchMock.mockImplementation(async (url: URL) => {
      const lesson = state.lessons.find((entry) => entry.videoUrl === url.href)!;
      return new Response(new ReadableStream<Uint8Array>({ start(controller) { controller.close(); } }), {
        status: 200,
        headers: { "content-type": "video/mp4", "content-length": String(lesson.fileSizeBytes) },
      });
    });
    vi.stubGlobal("fetch", fetchMock);
  });

  it.each(state.lessons.map((lesson) => [lesson.title, lesson.id, lesson.courseId, lesson.videoUrl, lesson.fileSizeBytes] as const))(
    "%s authorizes and records its own media and history row",
    async (title, lessonId, courseId, mediaUrl, fileSizeBytes) => {
      const authorization = await recordLessonDownload("user-1", lessonId, {
        courseId,
        expectedTitle: title,
      });

      expect(authorization).toMatchObject({
        lessonId,
        courseId,
        title,
        fileSizeBytes,
      });
      const token = new URL(authorization.downloadUrl).pathname.split("/").pop()!;
      expect(jwt.verify(token, secret)).toMatchObject({ lessonId, userId: "user-1" });

      const stream = await getAuthorizedDownload(token);
      expect(stream.title).toBe(title);
      expect(fetchMock).toHaveBeenCalledWith(new URL(mediaUrl), expect.any(Object));
      expect(prismaMock.download.update).toHaveBeenCalledWith({
        where: { id: `download-${lessonId}` },
        data: { fileSizeBytes: BigInt(fileSizeBytes) },
      });

      const history = await getDownloadHistory("user-1");
      expect(history).toHaveLength(1);
      expect(history[0]).toMatchObject({
        id: `download-${lessonId}`,
        fileSizeBytes,
        lesson: { id: lessonId, title },
      });
    },
  );
});
