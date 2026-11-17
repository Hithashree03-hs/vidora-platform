import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    lesson: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      update: vi.fn(),
    },
    course: {
      findFirst: vi.fn(),
    },
    download: {
      findFirst: vi.fn(),
      updateMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
  },
}));

vi.mock("../src/config/prisma.js", () => ({ default: prismaMock }));

import {
  attachLessonMedia,
  detachLessonMedia,
  getCourseMediaAudit,
  getLessonMediaStatus,
  validateUpstreamMedia,
  VideoManagementError,
} from "../src/services/video-management.service.js";

describe("video-management.service", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.DOWNLOAD_ALLOWED_HOSTS = "res.cloudinary.com,archive.org";

    fetchMock.mockResolvedValue(
      new Response(null, {
        status: 200,
        headers: {
          "content-type": "video/mp4",
          "content-length": "1048576", // 1 MB
        },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe("validateUpstreamMedia", () => {
    it("rejects URLs from hosts not in DOWNLOAD_ALLOWED_HOSTS", async () => {
      await expect(
        validateUpstreamMedia("https://malicious.example.com/video.mp4"),
      ).rejects.toMatchObject<Partial<VideoManagementError>>({
        statusCode: 400,
        message: expect.stringContaining("DOWNLOAD_ALLOWED_HOSTS"),
      });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("rejects non-MP4 media extensions", async () => {
      await expect(
        validateUpstreamMedia("https://res.cloudinary.com/test/video.m3u8"),
      ).rejects.toMatchObject<Partial<VideoManagementError>>({
        statusCode: 400,
        message: expect.stringContaining(".mp4"),
      });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("rejects non-HTTPS URLs", async () => {
      await expect(
        validateUpstreamMedia("http://res.cloudinary.com/test/video.mp4"),
      ).rejects.toMatchObject<Partial<VideoManagementError>>({
        statusCode: 400,
      });
    });

    it("rejects when upstream server returns 404", async () => {
      fetchMock.mockResolvedValueOnce(
        new Response("Not Found", { status: 404, headers: { "content-type": "text/html" } }),
      );

      await expect(
        validateUpstreamMedia("https://res.cloudinary.com/test/notfound.mp4"),
      ).rejects.toMatchObject<Partial<VideoManagementError>>({
        statusCode: 404,
        message: expect.stringContaining("404"),
      });
    });

    it("rejects when upstream content type is not video", async () => {
      fetchMock.mockResolvedValueOnce(
        new Response("Bad Content", { status: 200, headers: { "content-type": "text/html" } }),
      );

      await expect(
        validateUpstreamMedia("https://res.cloudinary.com/test/fake.mp4"),
      ).rejects.toMatchObject<Partial<VideoManagementError>>({
        statusCode: 400,
        message: expect.stringContaining("video/mp4"),
      });
    });

    it("accepts valid HTTPS MP4 on allowed host and extracts file size", async () => {
      const info = await validateUpstreamMedia("https://res.cloudinary.com/test/valid.mp4");
      expect(info).toEqual({
        url: "https://res.cloudinary.com/test/valid.mp4",
        host: "res.cloudinary.com",
        fileSizeBytes: 1048576,
        contentType: "video/mp4",
      });
    });
  });

  describe("attachLessonMedia", () => {
    it("attaches MP4 while explicitly preserving existing youtubeVideoId and NEVER touching Download table", async () => {
      prismaMock.lesson.findUnique.mockResolvedValueOnce({
        id: "lesson-1",
        title: "HTML Fundamentals",
        youtubeVideoId: "a_iQb1lnAEQ",
        videoUrl: null,
        durationSec: 0,
        courseId: "course-1",
        course: { id: "course-1", title: "Complete Web Development" },
      });

      prismaMock.lesson.update.mockResolvedValueOnce({
        id: "lesson-1",
        title: "HTML Fundamentals",
        youtubeVideoId: "a_iQb1lnAEQ", // preserved!
        videoUrl: "https://res.cloudinary.com/test/html.mp4",
        durationSec: 300,
        courseId: "course-1",
        course: { title: "Complete Web Development" },
      });

      const result = await attachLessonMedia(
        "lesson-1",
        "https://res.cloudinary.com/test/html.mp4",
        300,
      );

      // Verify Lesson.update only updates videoUrl and durationSec; youtubeVideoId is left untouched!
      expect(prismaMock.lesson.update).toHaveBeenCalledWith({
        where: { id: "lesson-1" },
        data: {
          videoUrl: "https://res.cloudinary.com/test/html.mp4",
          durationSec: 300,
        },
        select: expect.any(Object),
      });

      // CRITICAL SAFETY ASSERTIONS: Download table is NEVER touched during media attachment
      expect(prismaMock.download.findFirst).not.toHaveBeenCalled();
      expect(prismaMock.download.updateMany).not.toHaveBeenCalled();
      expect(prismaMock.download.create).not.toHaveBeenCalled();
      expect(prismaMock.download.update).not.toHaveBeenCalled();

      expect(result.data).toEqual(
        expect.objectContaining({
          lessonId: "lesson-1",
          youtubeVideoId: "a_iQb1lnAEQ",
          videoUrl: "https://res.cloudinary.com/test/html.mp4",
          fileSizeBytes: 1048576,
          hasYouTubePlayback: true,
          hasDownloadableMp4: true,
        }),
      );
    });

    it("throws 409 Conflict when attempting to overwrite an existing videoUrl without overwrite: true", async () => {
      prismaMock.lesson.findUnique.mockResolvedValueOnce({
        id: "lesson-intro",
        title: "Introduction to UI/UX",
        youtubeVideoId: "2QQQtiFwXjU",
        videoUrl: "https://res.cloudinary.com/xhrqpyre/video/upload/Introduction_to_UI_UX.mp4",
        durationSec: 100,
        courseId: "course-uiux",
        course: { id: "course-uiux", title: "UI/UX Design Fundamentals" },
      });

      await expect(
        attachLessonMedia(
          "lesson-intro",
          "https://res.cloudinary.com/xhrqpyre/video/upload/different_file.mp4",
          { durationSec: 120, overwrite: false },
        ),
      ).rejects.toMatchObject<Partial<VideoManagementError>>({
        statusCode: 409,
        message: expect.stringContaining("Pass overwrite: true to explicitly replace it"),
      });

      expect(prismaMock.lesson.update).not.toHaveBeenCalled();
      expect(prismaMock.download.updateMany).not.toHaveBeenCalled();
    });

    it("allows replacing videoUrl when overwrite: true is explicitly provided", async () => {
      prismaMock.lesson.findUnique.mockResolvedValueOnce({
        id: "lesson-intro",
        title: "Introduction to UI/UX",
        youtubeVideoId: "2QQQtiFwXjU",
        videoUrl: "https://res.cloudinary.com/xhrqpyre/video/upload/old_file.mp4",
        durationSec: 100,
        courseId: "course-uiux",
        course: { id: "course-uiux", title: "UI/UX Design Fundamentals" },
      });

      prismaMock.lesson.update.mockResolvedValueOnce({
        id: "lesson-intro",
        title: "Introduction to UI/UX",
        youtubeVideoId: "2QQQtiFwXjU", // preserved!
        videoUrl: "https://res.cloudinary.com/xhrqpyre/video/upload/new_file.mp4",
        durationSec: 105,
        courseId: "course-uiux",
        course: { title: "UI/UX Design Fundamentals" },
      });

      const result = await attachLessonMedia(
        "lesson-intro",
        "https://res.cloudinary.com/xhrqpyre/video/upload/new_file.mp4",
        { durationSec: 105, overwrite: true },
      );

      expect(prismaMock.lesson.update).toHaveBeenCalledWith({
        where: { id: "lesson-intro" },
        data: {
          videoUrl: "https://res.cloudinary.com/xhrqpyre/video/upload/new_file.mp4",
          durationSec: 105,
        },
        select: expect.any(Object),
      });

      expect(result.data.videoUrl).toBe("https://res.cloudinary.com/xhrqpyre/video/upload/new_file.mp4");
      expect(prismaMock.download.findFirst).not.toHaveBeenCalled();
      expect(prismaMock.download.updateMany).not.toHaveBeenCalled();
    });

    it("does not throw when the incoming videoUrl matches the currently attached videoUrl", async () => {
      prismaMock.lesson.findUnique.mockResolvedValueOnce({
        id: "lesson-same",
        title: "Lesson with existing URL",
        youtubeVideoId: "yt-same",
        videoUrl: "https://res.cloudinary.com/test/same.mp4",
        durationSec: 100,
        courseId: "course-1",
        course: { id: "course-1", title: "Web Dev" },
      });

      prismaMock.lesson.update.mockResolvedValueOnce({
        id: "lesson-same",
        title: "Lesson with existing URL",
        youtubeVideoId: "yt-same",
        videoUrl: "https://res.cloudinary.com/test/same.mp4",
        durationSec: 100,
        courseId: "course-1",
        course: { title: "Web Dev" },
      });

      const result = await attachLessonMedia(
        "lesson-same",
        "https://res.cloudinary.com/test/same.mp4",
        100,
      );

      expect(result.data.videoUrl).toBe("https://res.cloudinary.com/test/same.mp4");
      expect(prismaMock.lesson.update).toHaveBeenCalled();
    });

    it("throws 404 when lesson does not exist", async () => {
      prismaMock.lesson.findUnique.mockResolvedValueOnce(null);

      await expect(
        attachLessonMedia("missing-lesson", "https://res.cloudinary.com/test/v.mp4"),
      ).rejects.toMatchObject<Partial<VideoManagementError>>({
        statusCode: 404,
      });
    });
  });

  describe("detachLessonMedia", () => {
    it("clears videoUrl while preserving youtubeVideoId", async () => {
      prismaMock.lesson.findUnique.mockResolvedValueOnce({
        id: "lesson-1",
        title: "HTML Fundamentals",
        youtubeVideoId: "a_iQb1lnAEQ",
        videoUrl: "https://res.cloudinary.com/test/html.mp4",
      });

      prismaMock.lesson.update.mockResolvedValueOnce({});

      const result = await detachLessonMedia("lesson-1");
      expect(prismaMock.lesson.update).toHaveBeenCalledWith({
        where: { id: "lesson-1" },
        data: { videoUrl: null },
      });
      expect(result.data).toEqual({
        lessonId: "lesson-1",
        hasYouTubePlayback: true,
        hasDownloadableMp4: false,
      });
    });
  });

  describe("getLessonMediaStatus", () => {
    it("reports downloadStatus as 'ready' when videoUrl is present", async () => {
      prismaMock.lesson.findUnique.mockResolvedValueOnce({
        id: "l-1",
        title: "Introduction",
        videoUrl: "https://res.cloudinary.com/test/intro.mp4",
        youtubeVideoId: "yt123",
        durationSec: 120,
        course: { id: "c-1", title: "Course 1" },
        downloads: [{ fileSizeBytes: BigInt(5000000) }],
      });

      const status = await getLessonMediaStatus("l-1");
      expect(status.downloadStatus).toBe("ready");
      expect(status.hasHostedMp4).toBe(true);
      expect(status.hasYouTube).toBe(true);
      expect(status.fileSizeBytes).toBe(5000000);
    });

    it("reports downloadStatus as 'needs_upload' when only YouTube is present", async () => {
      prismaMock.lesson.findUnique.mockResolvedValueOnce({
        id: "l-2",
        title: "Lesson 2",
        videoUrl: null,
        youtubeVideoId: "yt456",
        durationSec: 0,
        course: { id: "c-1", title: "Course 1" },
        downloads: [],
      });

      const status = await getLessonMediaStatus("l-2");
      expect(status.downloadStatus).toBe("needs_upload");
      expect(status.hasHostedMp4).toBe(false);
      expect(status.hasYouTube).toBe(true);
    });
  });

  describe("getCourseMediaAudit", () => {
    it("audits course lessons and reports ready vs pending counts", async () => {
      prismaMock.course.findFirst.mockResolvedValueOnce({
        id: "course-1",
        title: "UI/UX Design Fundamentals",
        lessons: [
          {
            id: "l-1",
            position: 1,
            title: "Introduction to UI/UX",
            videoUrl: "https://res.cloudinary.com/test/intro.mp4",
            youtubeVideoId: "2QQQtiFwXjU",
            downloads: [{ fileSizeBytes: BigInt(1128375) }],
          },
          {
            id: "l-2",
            position: 2,
            title: "Wireframes",
            videoUrl: null,
            youtubeVideoId: "I5u2QOH18W8",
            downloads: [],
          },
        ],
      });

      const audit = await getCourseMediaAudit("course-1");
      expect(audit.totalLessons).toBe(2);
      expect(audit.readyLessons).toBe(1);
      expect(audit.pendingLessons).toBe(1);
      expect(audit.isComplete).toBe(false);
      expect(audit.lessons[0].downloadStatus).toBe("ready");
      expect(audit.lessons[1].downloadStatus).toBe("needs_upload");
    });
  });
});
