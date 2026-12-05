import { beforeEach, describe, expect, it, vi } from "vitest";
import jwt from "jsonwebtoken";
import fs from "node:fs";
import { Readable } from "node:stream";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    course: { findMany: vi.fn(), findFirst: vi.fn() },
    lesson: { findFirst: vi.fn(), findUnique: vi.fn() },
    enrollment: { findUnique: vi.fn() },
    subscription: { findMany: vi.fn() },
    user: { findUnique: vi.fn() },
  },
}));

vi.mock("../src/config/prisma.js", () => ({ default: prismaMock }));
vi.mock("../src/services/watch-usage.service.js", () => ({
  getWatchUsageForUser: vi.fn().mockResolvedValue({ plan: "GOLD", watchedSeconds: 0, limitSeconds: null, remainingSeconds: null, nextResetTime: new Date(Date.now() + 86_400_000).toISOString() }),
  recordWatchActivity: vi.fn(),
}));

import {
  getAvailableQualitiesForLesson,
  isMultiRenditionCloudinaryUrl,
  createLessonStreamUrl,
  createLessonPreviewUrlTemplate,
  getAuthorizedLessonStream,
  getAuthorizedLessonThumbnail,
  CourseAccessError,
} from "../src/services/course.service.js";
import { getLocalVideoPathAtMaxHeight } from "../src/services/local-video-stream.service.js";

const TEST_SECRET = "test-secret-for-video-quality-and-preview-32-chars";

beforeEach(() => {
  vi.clearAllMocks();
  process.env.JWT_SECRET = TEST_SECRET;
  process.env.API_PUBLIC_URL = "http://localhost:5000";
  process.env.DOWNLOAD_ALLOWED_HOSTS = "res.cloudinary.com";
  prismaMock.subscription.findMany.mockResolvedValue([]);
  prismaMock.enrollment.findUnique.mockResolvedValue({ id: "enrollment-1" });
});

describe("Video Quality Selection & Preview Thumbnails (Backend)", () => {
  describe("1. Available Quality Detection", () => {
    it("returns all 5 renditions (Auto, 1080p, 720p, 480p, 360p) for valid multi-rendition Cloudinary assets", () => {
      const videoUrl = "https://res.cloudinary.com/xhrqpyre/video/upload/01-introduction-to-web-development.mp4";
      const qualities = getAvailableQualitiesForLesson("user-1", "lesson-1", videoUrl);

      expect(qualities).toHaveLength(5);
      expect(qualities.map((q) => q.id)).toEqual(["auto", "1080p", "720p", "480p", "360p"]);
      expect(qualities[0].label).toBe("Auto");
      expect(qualities[1].resolution).toBe("1920x1080");
      expect(qualities[2].resolution).toBe("1280x720");
      expect(qualities[3].resolution).toBe("854x480");
      expect(qualities[4].resolution).toBe("640x360");
    });

    it("excludes unavailable qualities for single-rendition lessons", () => {
      // The UI/UX introduction lesson which is backed by a single local 1080p file without Cloudinary transforms
      const singleSourceUrl = "https://res.cloudinary.com/xhrqpyre/video/upload/01-introduction-to-ui-ux.mp4";
      const qualities = getAvailableQualitiesForLesson("user-1", "lesson-uiux", singleSourceUrl);

      expect(qualities.map((quality) => quality.id)).toEqual(["auto", "1080p"]);
      expect(qualities[1].resolution).toBe("1920x1080");
      // Does NOT pretend 720p, 480p, or 360p exist
      expect(qualities.some((q) => q.id === "720p")).toBe(false);
      expect(qualities.some((q) => q.id === "480p")).toBe(false);
      expect(qualities.some((q) => q.id === "360p")).toBe(false);
    });

    it("returns empty qualities array when videoUrl is null", () => {
      const qualities = getAvailableQualitiesForLesson("user-1", "lesson-none", null);
      expect(qualities).toEqual([]);
    });

    it("correctly identifies multi-rendition Cloudinary assets", () => {
      expect(isMultiRenditionCloudinaryUrl("https://res.cloudinary.com/demo/video/upload/sample.mp4")).toBe(true);
      expect(isMultiRenditionCloudinaryUrl("https://res.cloudinary.com/xhrqpyre/video/upload/01-introduction-to-ui-ux.mp4")).toBe(false);
      expect(isMultiRenditionCloudinaryUrl("https://archive.org/download/video.mp4")).toBe(false);
      expect(isMultiRenditionCloudinaryUrl(null)).toBe(false);
    });
  });

  describe("2. Stream Token Quality Embed & URLs", () => {
    it("creates stream URL with embedded quality parameter and JWT payload", () => {
      const url720 = createLessonStreamUrl("user-1", "lesson-1", "720p");
      expect(url720).toContain("quality=720p");

      const match = url720.match(/\/stream\/([^?]+)/);
      expect(match).not.toBeNull();
      const token = decodeURIComponent(match![1]);
      const decoded = jwt.verify(token, TEST_SECRET) as { kind: string; quality?: string };
      expect(decoded.kind).toBe("lesson-stream");
      expect(decoded.quality).toBe("720p");
    });

    it("creates preview URL template with {time} placeholder", () => {
      const template = createLessonPreviewUrlTemplate("user-1", "lesson-1");
      expect(template).not.toBeNull();
      expect(template).toContain("/courses/preview/");
      expect(template).toContain("time={time}");
    });
  });

  describe("3. Authorized Quality Stream Dispatching", () => {
    it("requests the specific Cloudinary transformation URL when a lower quality is requested", async () => {
      prismaMock.subscription.findMany.mockResolvedValue([{
        plan: "BRONZE", status: "ACTIVE", expiresAt: new Date(Date.now() + 60_000),
        razorpayOrderId: "order_test", razorpayPaymentId: "payment_test", invoiceNumber: "VID-TEST-QUALITY",
      }]);
      prismaMock.lesson.findFirst.mockResolvedValue({
        id: "lesson-cloud",
        title: "Web Dev 1",
        videoUrl: "https://res.cloudinary.com/xhrqpyre/video/upload/01-introduction-to-web-development.mp4",
        courseId: "course-1",
        course: { minimumPlan: "FREE" },
      });

      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: new Headers({ "content-type": "video/mp4", "accept-ranges": "bytes" }),
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("video-chunk-720p"));
            controller.close();
          },
        }),
      });
      vi.stubGlobal("fetch", fetchMock);

      try {
        const token = jwt.sign({ kind: "lesson-stream", userId: "user-1", lessonId: "lesson-cloud" }, TEST_SECRET);
        const { upstream, title } = await getAuthorizedLessonStream(token, undefined, "720p");

        expect(title).toBe("Web Dev 1");
        expect(upstream.status).toBe(200);

        // Verify that fetch was called with the Cloudinary /upload/h_720/ transformed URL
        const calledUrl = fetchMock.mock.calls[0][0].toString();
        expect(calledUrl).toContain("/upload/h_720,c_limit,q_auto:good/");
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it("offers generated local renditions up to the current plan cap", () => {
      const singleSourceUrl = "https://res.cloudinary.com/xhrqpyre/video/upload/01-introduction-to-ui-ux.mp4";
      const bronze = getAvailableQualitiesForLesson(
        "user-1",
        "cmv58nseg000izjyklzcyewtn",
        singleSourceUrl,
        "BRONZE",
      );
      const free = getAvailableQualitiesForLesson(
        "user-1",
        "cmv58nseg000izjyklzcyewtn",
        singleSourceUrl,
        "FREE",
      );

      expect(bronze.map((quality) => quality.id)).toEqual(["auto", "720p", "480p"]);
      expect(free.map((quality) => quality.id)).toEqual(["auto", "480p"]);
    });

    it("streams a fixed local source from the 480p rendition for a Free plan", async () => {
      const lessonId = "cmv58nseg000izjyklzcyewtn";
      const singleSourceUrl = "https://res.cloudinary.com/xhrqpyre/video/upload/01-introduction-to-ui-ux.mp4";
      prismaMock.lesson.findFirst.mockResolvedValue({
        id: lessonId,
        title: "UI/UX Introduction",
        videoUrl: singleSourceUrl,
        courseId: "course-1",
        course: { minimumPlan: "FREE" },
      });
      const token = jwt.sign({ kind: "lesson-stream", userId: "user-1", lessonId }, TEST_SECRET);
      const { upstream } = await getAuthorizedLessonStream(token, "bytes=0-9");
      const expectedPath = getLocalVideoPathAtMaxHeight(lessonId, 480);

      expect(expectedPath).toContain(".480p.mp4");
      expect(upstream.status).toBe(206);
      expect(upstream.headers.get("content-range")).toBe(`bytes 0-9/${fs.statSync(expectedPath!).size}`);
      await upstream.body?.cancel();
    });

    it("rejects a Cloudinary quality above the user's plan limit", async () => {
      prismaMock.lesson.findFirst.mockResolvedValue({
        id: "lesson-cloud", title: "Web Dev 1",
        videoUrl: "https://res.cloudinary.com/xhrqpyre/video/upload/01-introduction-to-web-development.mp4",
        courseId: "course-1", course: { minimumPlan: "FREE" },
      });
      const token = jwt.sign({ kind: "lesson-stream", userId: "user-1", lessonId: "lesson-cloud" }, TEST_SECRET);
      await expect(getAuthorizedLessonStream(token, undefined, "720p")).rejects.toMatchObject({
        statusCode: 403,
        message: "Your FREE plan supports video quality up to 480p.",
      });
    });

    it("rejects invalid or expired stream tokens with CourseAccessError(401)", async () => {
      await expect(getAuthorizedLessonStream("invalid-token")).rejects.toThrow(CourseAccessError);
    });

    it("enforces plan quality cap when Cloudinary falls back to local generated-videos renditions", async () => {
      const lessonId = "cmv58nsd50004zjyk0woo53aw";
      prismaMock.lesson.findFirst.mockResolvedValue({
        id: lessonId,
        title: "Introduction to Web Development",
        videoUrl: "https://res.cloudinary.com/xhrqpyre/video/upload/01-introduction-to-web-development.mp4",
        courseId: "course-1",
        course: { minimumPlan: "FREE" },
      });

      const fetchMock = vi.fn().mockRejectedValue(new Error("network offline"));
      vi.stubGlobal("fetch", fetchMock);

      try {
        const freeToken = jwt.sign({ kind: "lesson-stream", userId: "free-user", lessonId }, TEST_SECRET);
        const { upstream } = await getAuthorizedLessonStream(freeToken, "bytes=0-9", "auto");
        const expected480p = getLocalVideoPathAtMaxHeight(lessonId, 480);

        expect(expected480p).toContain(".480p.mp4");
        expect(upstream.status).toBe(206);
        expect(upstream.headers.get("content-range")).toBe(`bytes 0-9/${fs.statSync(expected480p!).size}`);
        await upstream.body?.cancel();
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it("excludes non-existent 360p option when VIDORA_PREFER_LOCAL_MEDIA=1 for local renditions", () => {
      const prev = process.env.VIDORA_PREFER_LOCAL_MEDIA;
      process.env.VIDORA_PREFER_LOCAL_MEDIA = "1";
      try {
        const qualities = getAvailableQualitiesForLesson(
          "user-1",
          "cmv58nsd50004zjyk0woo53aw",
          "https://res.cloudinary.com/xhrqpyre/video/upload/01-introduction-to-web-development.mp4",
          "GOLD",
        );
        expect(qualities.map((q) => q.id)).toEqual(["auto", "1080p", "720p", "480p"]);
      } finally {
        if (prev === undefined) delete process.env.VIDORA_PREFER_LOCAL_MEDIA;
        else process.env.VIDORA_PREFER_LOCAL_MEDIA = prev;
      }
    });
  });

  describe("4. Static Thumbnail Preview", () => {
    it("retrieves a static JPEG thumbnail for a valid timestamp", async () => {
      prismaMock.lesson.findFirst.mockResolvedValue({
        id: "lesson-cloud",
        videoUrl: "https://res.cloudinary.com/xhrqpyre/video/upload/01-introduction-to-web-development.mp4",
        courseId: "course-1",
        course: { minimumPlan: "FREE" },
      });

      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: new Headers({ "content-type": "image/jpeg" }),
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("jpeg-thumbnail-bytes"));
            controller.close();
          },
        }),
      });
      vi.stubGlobal("fetch", fetchMock);

      try {
        const token = jwt.sign({ kind: "lesson-stream", userId: "user-1", lessonId: "lesson-cloud" }, TEST_SECRET);
        const { stream, contentType } = await getAuthorizedLessonThumbnail(token, 15);

        expect(contentType).toBe("image/jpeg");
        expect(stream).toBeDefined();

        const calledUrl = fetchMock.mock.calls[0][0].toString();
        expect(calledUrl).toContain("/upload/w_160,h_90,c_fill,so_15/");
        expect(calledUrl.endsWith(".jpg")).toBe(true);
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it("returns 404 when lesson does not support static thumbnails", async () => {
      prismaMock.lesson.findFirst.mockResolvedValue({
        id: "lesson-local-only",
        videoUrl: "https://res.cloudinary.com/xhrqpyre/video/upload/01-introduction-to-ui-ux.mp4",
        courseId: "course-1",
        course: { minimumPlan: "FREE" },
      });

      const token = jwt.sign({ kind: "lesson-stream", userId: "user-1", lessonId: "lesson-local-only" }, TEST_SECRET);
      await expect(getAuthorizedLessonThumbnail(token, 10)).rejects.toMatchObject({
        statusCode: 404,
      });
    });
  });
});
