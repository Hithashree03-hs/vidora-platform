import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  downloadLesson,
  fetchDownloadHistory,
  fetchDownloadUsage,
  requestLessonDownload,
  triggerBrowserDownload,
  type DownloadHistoryItem,
} from "./downloadService";

vi.mock("./api", () => ({
  apiFetch: vi.fn(),
  API_BASE_URL: "http://localhost:5000/api/v1",
}));

import { apiFetch } from "./api";

describe("downloadService", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe("fetchDownloadUsage", () => {
    it("returns download usage when API response is successful", async () => {
      const mockUsage = {
        plan: "FREE" as const,
        used: 1,
        limit: 1,
        remaining: 0,
        expiresAt: null,
      };
      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: true,
        data: mockUsage,
      });

      const usage = await fetchDownloadUsage("valid-token");
      expect(apiFetch).toHaveBeenCalledWith("/downloads/usage", "valid-token");
      expect(usage).toEqual(mockUsage);
    });

    it("throws an error when usage data is missing", async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: false,
        message: "Session expired",
      });

      await expect(fetchDownloadUsage("invalid-token")).rejects.toThrow("Session expired");
    });
  });

  describe("fetchDownloadHistory", () => {
    it("returns download history items array", async () => {
      const mockHistory = [
        {
          id: "dl-1",
          createdAt: "2026-10-22T08:00:00.000Z",
          status: "COMPLETED",
          plan: "FREE",
          fileSizeBytes: 1128375,
          lesson: {
            id: "l-1",
            title: "Test Lesson",
            course: { title: "Test Course", thumbnail: null },
          },
        },
      ];
      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: true,
        data: { items: mockHistory, nextCursor: null, hasMore: false, limit: 100 },
      });

      const history = await fetchDownloadHistory("valid-token");
      expect(apiFetch).toHaveBeenCalledWith("/downloads/history?limit=100", "valid-token");
      expect(history).toEqual(mockHistory);
    });

    it("loads all history pages without truncating records", async () => {
      const firstRecord = { id: "dl-1" } as DownloadHistoryItem;
      const secondRecord = { id: "dl-2" } as DownloadHistoryItem;
      vi.mocked(apiFetch)
        .mockResolvedValueOnce({ success: true, data: { items: [firstRecord], nextCursor: "cursor-1" } })
        .mockResolvedValueOnce({ success: true, data: { items: [secondRecord], nextCursor: null } });

      await expect(fetchDownloadHistory("valid-token")).resolves.toEqual([firstRecord, secondRecord]);
      expect(apiFetch).toHaveBeenNthCalledWith(2, "/downloads/history?limit=100&cursor=cursor-1", "valid-token");
    });
  });

  describe("requestLessonDownload", () => {
    it("posts to the lesson download endpoint with lessonId and courseId", async () => {
      const mockResult = {
        lessonId: "lesson-1",
        courseId: "course-1",
        title: "Introduction",
        downloadUrl: "http://localhost:5000/api/v1/downloads/file/token123",
        duplicate: false,
        usage: { plan: "FREE" as const, used: 1, limit: 1, remaining: 0, expiresAt: null },
      };
      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: true,
        data: mockResult,
      });

      const res = await requestLessonDownload("lesson-1", "user-token", {
        courseId: "course-1",
        expectedTitle: "Introduction",
      });
      expect(apiFetch).toHaveBeenCalledWith(
        "/downloads/lesson-1",
        "user-token",
        expect.objectContaining({
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ courseId: "course-1", expectedTitle: "Introduction" }),
        }),
      );
      expect(res).toEqual(mockResult);
    });

    it("throws if server does not return a downloadUrl", async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: false,
        message: "Download quota exceeded",
      });

      await expect(requestLessonDownload("lesson-1", "user-token", {
        courseId: "course-1",
        expectedTitle: "Introduction",
      })).rejects.toThrow("Download quota exceeded");
    });
  });

  describe("triggerBrowserDownload", () => {
    it("creates, clicks, and cleans up an anchor element when document exists", () => {
      const clickSpy = vi.fn();
      const removeChildSpy = vi.fn();
      const mockBody = {
        appendChild: vi.fn(),
        removeChild: removeChildSpy,
      };
      const mockAnchor = {
        href: "",
        setAttribute: vi.fn(),
        rel: "",
        style: {} as CSSStyleDeclaration,
        click: clickSpy,
        parentNode: mockBody,
      };

      vi.stubGlobal("document", {
        body: mockBody,
        createElement: vi.fn().mockReturnValue(mockAnchor),
      });

      triggerBrowserDownload("http://localhost:5000/api/v1/downloads/file/abc", "sample.mp4");

      expect(mockAnchor.setAttribute).toHaveBeenCalledWith("download", "sample.mp4");
      expect(mockBody.appendChild).toHaveBeenCalledWith(mockAnchor);
      expect(clickSpy).toHaveBeenCalled();
    });
  });

  describe("downloadLesson", () => {
    const usage = { plan: "FREE" as const, used: 1, limit: 1, remaining: 0, expiresAt: null };

    function stubDownloadAnchor() {
      const anchor = {
        href: "",
        setAttribute: vi.fn(),
        rel: "",
        style: {} as CSSStyleDeclaration,
        click: vi.fn(),
        parentNode: { removeChild: vi.fn() },
      };
      vi.stubGlobal("document", {
        body: { appendChild: vi.fn() },
        createElement: vi.fn(() => anchor),
      });
      return anchor;
    }

    it("completes full download authorization and triggers browser save", async () => {
      const anchor = stubDownloadAnchor();
      const mockResult = {
        lessonId: "lesson-99",
        courseId: "course-99",
        title: "Lesson: With/Special Characters",
        downloadUrl: "http://localhost:5000/api/v1/downloads/file/valid-token-payload",
        duplicate: true,
        usage,
      };
      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: true,
        data: mockResult,
      });

      const result = await downloadLesson("lesson-99", "auth-token", {
        filename: "Lesson: With/Special Characters",
        courseId: "course-99",
      });
      expect(result.downloadUrl).toBe("http://localhost:5000/api/v1/downloads/file/valid-token-payload");
      expect(result.duplicate).toBe(true);
      expect(result.filename).toBe("Lesson_ With_Special Characters.mp4");
      expect(anchor.setAttribute).toHaveBeenCalledWith("download", "Lesson_ With_Special Characters.mp4");
    });

    it.each([
      {
        label: "HTML and CSS Fundamentals",
        lessonId: "html-css-lesson",
        courseId: "web-development-course",
        fileSizeBytes: 2_666_221,
        url: "http://localhost:5000/api/v1/downloads/file/html-css-token",
      },
      {
        label: "Authorized Cloudinary MP4 Download Test",
        lessonId: "cloudinary-sample-lesson",
        courseId: "cloudinary-sample-course",
        fileSizeBytes: 3_145_728,
        url: "http://localhost:5000/api/v1/downloads/file/cloudinary-sample-token",
      },
    ])("downloads and records only the selected lesson: $label", async (lesson) => {
      const anchor = stubDownloadAnchor();
      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: true,
        data: {
          lessonId: lesson.lessonId,
          courseId: lesson.courseId,
          title: lesson.label,
          downloadUrl: lesson.url,
          duplicate: false,
          usage,
          fileSizeBytes: lesson.fileSizeBytes,
        },
      });

      const result = await downloadLesson(lesson.lessonId, "auth-token", {
        filename: lesson.label,
        courseId: lesson.courseId,
      });

      expect(apiFetch).toHaveBeenCalledWith(
        `/downloads/${lesson.lessonId}`,
        "auth-token",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ courseId: lesson.courseId, expectedTitle: lesson.label }),
        }),
      );
      expect(result.filename).toBe(`${lesson.label}.mp4`);
      expect(anchor.href).toBe(lesson.url);
      expect(anchor.setAttribute).toHaveBeenCalledWith("download", `${lesson.label}.mp4`);
    });

    it("does not start a download when the server response identifies another lesson", async () => {
      const anchor = stubDownloadAnchor();
      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: true,
        data: {
          lessonId: "cloudinary-sample-lesson",
          courseId: "cloudinary-sample-course",
          title: "Authorized Cloudinary MP4 Download Test",
          downloadUrl: "http://localhost:5000/api/v1/downloads/file/wrong-token",
          duplicate: false,
          usage,
        },
      });

      await expect(downloadLesson("html-css-lesson", "auth-token", {
        filename: "HTML and CSS Fundamentals",
        courseId: "web-development-course",
      })).rejects.toThrow("different lesson than the one you selected");
      expect(anchor.click).not.toHaveBeenCalled();
    });
  });
});
