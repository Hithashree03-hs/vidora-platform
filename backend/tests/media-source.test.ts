import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    course: { findMany: vi.fn() },
    lesson: { findFirst: vi.fn(), findUnique: vi.fn() },
    enrollment: { findUnique: vi.fn(), findMany: vi.fn() },
    subscription: { findFirst: vi.fn(), findMany: vi.fn() },
    user: { findUnique: vi.fn() },
    download: {
      count: vi.fn(), create: vi.fn(), findFirst: vi.fn(), update: vi.fn(),
    },
    $queryRaw: vi.fn(),
    $transaction: vi.fn(),
  },
}));

vi.mock("../src/config/prisma.js", () => ({ default: prismaMock }));
vi.mock("../src/services/watch-usage.service.js", () => ({
  getWatchUsageForUser: vi.fn().mockResolvedValue({ plan: "FREE", watchedSeconds: 0, limitSeconds: 7200, remainingSeconds: 7200, nextResetTime: new Date(Date.now() + 86_400_000).toISOString() }),
  recordWatchActivity: vi.fn(),
}));

import jwt from "jsonwebtoken";
import { CourseAccessError, getAuthorizedLessonStream, getEffectiveUserPlan, getEnrolledCourse, getPublishedCourses } from "../src/services/course.service.js";
import { DownloadLimitError, recordLessonDownload } from "../src/services/download.service.js";

const TEST_SECRET = "test-secret-for-media-source-coverage-32-characters";

beforeEach(() => {
  vi.clearAllMocks();
  process.env.JWT_SECRET = TEST_SECRET;
  process.env.API_PUBLIC_URL = "http://localhost:5000";
  process.env.DOWNLOAD_ALLOWED_HOSTS = "media.example.test";
  prismaMock.subscription.findMany.mockResolvedValue([]);
  prismaMock.subscription.findFirst.mockResolvedValue(null);
  prismaMock.enrollment.findUnique.mockResolvedValue({ id: "enrollment-1" });
  prismaMock.enrollment.findMany.mockResolvedValue([]);
  prismaMock.course.findMany.mockResolvedValue([]);
  prismaMock.$queryRaw.mockResolvedValue([]);
  prismaMock.lesson.findUnique.mockResolvedValue({
    id: "lesson-1", title: "Introduction to UI/UX", videoUrl: null,
    course: { id: "course-1", published: true, minimumPlan: "FREE" },
  });
  prismaMock.lesson.findFirst.mockResolvedValue({
    id: "lesson-1", title: "Introduction to UI/UX", videoUrl: null,
    courseId: "course-1", course: { minimumPlan: "FREE" },
  });
  prismaMock.user.findUnique.mockResolvedValue({ id: "user-1", plan: "FREE" });
  prismaMock.download.count.mockResolvedValue(0);
  prismaMock.download.create.mockResolvedValue({ id: "download-1" });
});

describe("lesson media availability", () => {
  it("blocks a fixed remote source for a limited plan when no lower rendition exists", async () => {
    prismaMock.lesson.findFirst.mockResolvedValue({
      id: "lesson-1", title: "Introduction to UI/UX", videoUrl: "https://media.example.test/sample.mp4",
      courseId: "course-1", course: { minimumPlan: "FREE" },
    });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    try {
      const token = jwt.sign({ kind: "lesson-stream", userId: "user-1", lessonId: "lesson-1" }, TEST_SECRET);
      await expect(getAuthorizedLessonStream(token)).rejects.toMatchObject({
        message: "This fixed-source video needs a plan-compatible rendition before it can stream on your plan.",
        statusCode: 503,
      });
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("does not treat a DEMO row as the effective plan in production", async () => {
    const previousNodeEnv = process.env.NODE_ENV;
    const previousDemoFlag = process.env.DEMO_PAYMENTS_ENABLED;
    process.env.NODE_ENV = "production";
    process.env.DEMO_PAYMENTS_ENABLED = "true";
    prismaMock.subscription.findMany.mockResolvedValue([{
      plan: "GOLD", status: "ACTIVE", expiresAt: new Date(Date.now() + 60_000),
      razorpayOrderId: null, razorpayPaymentId: null, invoiceNumber: "DEMO-123-ABC",
    }]);

    try {
      await expect(getEffectiveUserPlan("user-1")).resolves.toBe("FREE");
    } finally {
      if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previousNodeEnv;
      if (previousDemoFlag === undefined) delete process.env.DEMO_PAYMENTS_ENABLED;
      else process.env.DEMO_PAYMENTS_ENABLED = previousDemoFlag;
    }
  });

  it("returns missing lesson media as unavailable to the enrolled player", async () => {
    prismaMock.enrollment.findUnique.mockResolvedValue({
      id: "enrollment-1",
      course: {
        id: "course-1", published: true, minimumPlan: "FREE", lessons: [{
          id: "lesson-1", title: "Introduction to UI/UX", videoUrl: null,
          durationSec: 0, progress: [],
        }],
      },
    });

    const result = await getEnrolledCourse("user-1", "course-1");

    expect(result.course.lessons[0]).toMatchObject({ videoUrl: null, durationSec: 0 });
  });

  it("returns an HTTPS external learning link separately from hosted video", async () => {
    prismaMock.enrollment.findUnique.mockResolvedValue({
      id: "enrollment-1",
      course: {
        id: "course-1", published: true, minimumPlan: "FREE", lessons: [{
          id: "lesson-1", title: "Introduction to UI/UX", videoUrl: null,
          externalLearningUrl: "https://learn.example.test/course/intro",
          durationSec: 0, progress: [],
        }],
      },
    });

    const result = await getEnrolledCourse("user-1", "course-1");

    expect(result.course.lessons[0]).toMatchObject({
      videoUrl: null,
      externalLearningUrl: "https://learn.example.test/course/intro",
    });
  });

  it("returns a validated YouTube video ID separately from direct video URLs", async () => {
    prismaMock.enrollment.findUnique.mockResolvedValue({
      id: "enrollment-1",
      course: {
        id: "course-1", published: true, minimumPlan: "FREE", lessons: [{
          id: "lesson-1", title: "Introduction to UI/UX", videoUrl: null,
          youtubeVideoId: "2QQQtiFwXjU", externalLearningUrl: null,
          durationSec: 0, progress: [],
        }],
      },
    });

    const result = await getEnrolledCourse("user-1", "course-1");

    expect(result.course.lessons[0]).toMatchObject({
      videoUrl: null,
      youtubeVideoId: "2QQQtiFwXjU",
      externalLearningUrl: null,
      downloadAvailable: false,
    });
  });

  it("marks a hosted MP4 downloadable without exposing its stored source URL", async () => {
    const sourceUrl = "https://media.example.test/intro.mp4?signature=private";
    prismaMock.enrollment.findUnique.mockResolvedValue({
      id: "enrollment-1",
      course: {
        id: "course-1", published: true, minimumPlan: "FREE", lessons: [{
          id: "lesson-1", title: "Introduction to UI/UX", videoUrl: sourceUrl,
          youtubeVideoId: null, externalLearningUrl: null, durationSec: 0, progress: [],
        }],
      },
    });

    const result = await getEnrolledCourse("user-1", "course-1");
    const lesson = result.course.lessons[0];

    expect(lesson.downloadAvailable).toBe(true);
    expect(lesson.videoUrl).toContain("/courses/stream/");
    expect(lesson.videoUrl).not.toContain(sourceUrl);
  });

  it("adds download availability to public course lesson summaries without exposing the source URL", async () => {
    const sourceUrl = "https://media.example.test/intro.mp4";
    prismaMock.course.findMany.mockResolvedValue([{
      id: "course-1", title: "UI/UX Design Fundamentals", published: true,
      lessons: [{ id: "lesson-1", title: "Introduction to UI/UX", description: null, durationSec: 0, position: 1, videoUrl: sourceUrl }],
      _count: { enrollments: 0 },
    }]);

    const result = await getPublishedCourses();
    const lesson = result[0]?.lessons[0];

    expect(lesson).toMatchObject({ id: "lesson-1", downloadAvailable: true });
    expect(lesson).not.toHaveProperty("videoUrl");
  });

  it("keeps YouTube-only lessons unavailable for Vidora downloads", async () => {
    prismaMock.enrollment.findUnique.mockResolvedValue({
      id: "enrollment-1",
      course: {
        id: "course-1", published: true, minimumPlan: "FREE", lessons: [{
          id: "lesson-1", title: "Introduction to UI/UX", videoUrl: null,
          youtubeVideoId: "2QQQtiFwXjU", externalLearningUrl: null, durationSec: 0, progress: [],
        }],
      },
    });

    const result = await getEnrolledCourse("user-1", "course-1");

    expect(result.course.lessons[0]).toMatchObject({ downloadAvailable: false, videoUrl: null, youtubeVideoId: "2QQQtiFwXjU" });
  });

  it("allows a YouTube lesson to expose download availability for its separate authorized MP4", async () => {
    const sourceUrl = "https://media.example.test/intro-download.mp4";
    prismaMock.enrollment.findUnique.mockResolvedValue({
      id: "enrollment-1",
      course: {
        id: "course-1", published: true, minimumPlan: "FREE", lessons: [{
          id: "lesson-1", title: "Introduction to UI/UX", videoUrl: sourceUrl,
          youtubeVideoId: "2QQQtiFwXjU", externalLearningUrl: null, durationSec: 0, progress: [],
        }],
      },
    });

    const result = await getEnrolledCourse("user-1", "course-1");

    expect(result.course.lessons[0]).toMatchObject({ downloadAvailable: true, youtubeVideoId: "2QQQtiFwXjU" });
    expect(result.course.lessons[0].videoUrl).toContain("/courses/stream/");
    expect(result.course.lessons[0].videoUrl).not.toContain(sourceUrl);
  });

  it("includes external learning links in the enrolled-courses API data", async () => {
    prismaMock.enrollment.findMany.mockResolvedValue([{
      id: "enrollment-1",
      createdAt: new Date("2026-10-17T00:00:00.000Z"),
      course: {
        id: "course-1", title: "UI/UX Design Fundamentals", published: true,
        minimumPlan: "FREE", lessons: [{
          id: "lesson-1", title: "Introduction to UI/UX", videoUrl: null,
          externalLearningUrl: "https://www.open.edu/openlearn/course/intro",
          durationSec: 0, progress: [],
        }],
      },
    }]);

    const { getUserEnrolledCourses } = await import("../src/services/course.service.js");
    const result = await getUserEnrolledCourses("user-1");

    expect(result[0]?.course.lessons[0]).toMatchObject({
      videoUrl: null,
      externalLearningUrl: "https://www.open.edu/openlearn/course/intro",
    });
  });

  it("refuses to stream a signed link when the lesson has no source", async () => {
    const token = jwt.sign({ kind: "lesson-stream", userId: "user-1", lessonId: "lesson-1" }, TEST_SECRET);

    await expect(getAuthorizedLessonStream(token)).rejects.toMatchObject({
      message: "Video content is unavailable.", statusCode: 404,
    } satisfies Partial<CourseAccessError>);
  });

  it("rejects download authorization before consuming quota when a lesson has no source", async () => {
    await expect(recordLessonDownload("user-1", "lesson-1")).rejects.toMatchObject({
      message: "This lesson does not have a downloadable video URL.", statusCode: 409,
    } satisfies Partial<DownloadLimitError>);
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it("permits playback to continue beyond 30 seconds without aborting once headers resolve", async () => {
    vi.useFakeTimers();
    try {
      prismaMock.subscription.findMany.mockResolvedValue([{
        plan: "GOLD", status: "ACTIVE", expiresAt: new Date(Date.now() + 60_000),
        razorpayOrderId: "order_gold_stream", razorpayPaymentId: "pay_gold_stream", invoiceNumber: "VID-GOLD-STREAM",
      }]);
      prismaMock.lesson.findFirst.mockResolvedValue({
        id: "lesson-1", title: "Introduction to UI/UX", videoUrl: "https://media.example.test/sample.mp4",
        courseId: "course-1", course: { minimumPlan: "FREE" },
      });
      prismaMock.enrollment.findUnique.mockResolvedValue({ id: "enrollment-1" });

      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("byte1"));
        },
      });

      const fetchMock = vi.fn().mockResolvedValue(new Response(stream, {
        status: 200,
        headers: { "content-type": "video/mp4" },
      }));
      vi.stubGlobal("fetch", fetchMock);

      const token = jwt.sign({ kind: "lesson-stream", userId: "user-1", lessonId: "lesson-1" }, TEST_SECRET);
      const { upstream } = await getAuthorizedLessonStream(token);

      // Advance past 30 seconds (e.g. 35 seconds of video playback)
      vi.advanceTimersByTime(35_000);

      // Verify stream remains open and readable
      const reader = upstream.body!.getReader();
      const chunk = await reader.read();
      expect(new TextDecoder().decode(chunk.value)).toBe("byte1");
      expect(chunk.done).toBe(false);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it("times out upstream connection if headers take longer than 30 seconds", async () => {
    vi.useFakeTimers();
    try {
      prismaMock.subscription.findMany.mockResolvedValue([{
        plan: "GOLD", status: "ACTIVE", expiresAt: new Date(Date.now() + 60_000),
        razorpayOrderId: "order_gold_timeout", razorpayPaymentId: "pay_gold_timeout", invoiceNumber: "VID-GOLD-TIMEOUT",
      }]);
      prismaMock.lesson.findFirst.mockResolvedValue({
        id: "lesson-1", title: "Introduction to UI/UX", videoUrl: "https://media.example.test/sample.mp4",
        courseId: "course-1", course: { minimumPlan: "FREE" },
      });
      prismaMock.enrollment.findUnique.mockResolvedValue({ id: "enrollment-1" });

      const fetchMock = vi.fn().mockImplementation((_url, init) => {
        return new Promise((_, reject) => {
          init.signal.addEventListener("abort", () => {
            reject(init.signal.reason);
          });
        });
      });
      vi.stubGlobal("fetch", fetchMock);

      const token = jwt.sign({ kind: "lesson-stream", userId: "user-1", lessonId: "lesson-1" }, TEST_SECRET);
      const streamPromise = getAuthorizedLessonStream(token);
      const expectation = expect(streamPromise).rejects.toMatchObject({
        message: "Video stream is temporarily unavailable.",
        statusCode: 502,
      });

      // Advance timers to trigger the 30-second connection timeout
      await vi.advanceTimersByTimeAsync(30_000);

      await expectation;
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});
