import { describe, expect, it } from "vitest";
import { canDownloadLesson, findLessonById, findNextPlayableLesson, getDownloadUnavailableReason, getLessonContentAction } from "./lessonContent";

describe("lesson content actions", () => {
  it("selects the requested lesson so its own video is loaded", () => {
    const lessons = [
      { id: "intro", youtubeVideoId: "2QQQtiFwXjU" },
      { id: "wireframes", youtubeVideoId: "I5u2QOH18W8" },
    ];

    expect(findLessonById(lessons, "wireframes")).toBe(lessons[1]);
    expect(findLessonById(lessons, "wireframes")?.youtubeVideoId).toBe("I5u2QOH18W8");
    expect(findLessonById(lessons, "missing")).toBeNull();
  });

  it("finds the next hosted or YouTube lesson and skips non-player content", () => {
    const lessons = [
      { id: "current", videoUrl: "/signed-stream" },
      { id: "external", externalLearningUrl: "https://provider.example/lesson" },
      { id: "empty" },
      { id: "youtube", youtubeVideoId: "2QQQtiFwXjU" },
      { id: "last", videoUrl: "/another-stream" },
    ];

    expect(findNextPlayableLesson(lessons, "current")).toBe(lessons[3]);
    expect(findNextPlayableLesson(lessons, "last")).toBeNull();
    expect(findNextPlayableLesson(lessons, "missing")).toBeNull();
  });

  it("distinguishes hosted Vidora video from external learning pages", () => {
    expect(getLessonContentAction("/signed-video", null, null)).toBe("hosted-video");
    expect(getLessonContentAction(null, "2QQQtiFwXjU", null)).toBe("youtube-video");
    expect(getLessonContentAction(null, null, "https://provider.example/course")).toBe("external-learning");
    expect(getLessonContentAction(null, null, null)).toBe("unavailable");
  });

  it("uses the server's download availability flag instead of the signed playback URL", () => {
    expect(canDownloadLesson(true)).toBe(true);
    expect(canDownloadLesson(false)).toBe(false);
    expect(canDownloadLesson(undefined)).toBe(false);
  });

  it("explains availability using server metadata and supports a separate MP4 for YouTube playback", () => {
    expect(getDownloadUnavailableReason(false, null, "2QQQtiFwXjU", null)).toContain("YouTube");
    expect(getDownloadUnavailableReason(false, null, null, "https://provider.example/course")).toContain("hosted externally");
    expect(getDownloadUnavailableReason(false, null, null, null)).toContain("No hosted video");
    expect(getDownloadUnavailableReason(false, "/courses/stream/signed-token", null, null)).toContain("DOWNLOAD_ALLOWED_HOSTS");
    expect(getDownloadUnavailableReason(true, "/courses/stream/signed-token", "2QQQtiFwXjU", null)).toBeNull();
  });
});
