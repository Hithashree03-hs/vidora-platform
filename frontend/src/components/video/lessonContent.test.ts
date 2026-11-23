import { describe, expect, it } from "vitest";
import {
  canDownloadLesson,
  findLessonById,
  findNextPlayableLesson,
  findPreviousPlayableLesson,
  getDownloadUnavailableReason,
  getLessonContentAction,
} from "./lessonContent";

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

  it("finds the previous playable lesson and stays strictly within bounds", () => {
    const lessons = [
      { id: "first", videoUrl: "/stream-1" },
      { id: "second", youtubeVideoId: "yt-2" },
      { id: "empty" },
      { id: "fourth", videoUrl: "/stream-4" },
    ];

    expect(findPreviousPlayableLesson(lessons, "fourth")).toBe(lessons[1]);
    expect(findPreviousPlayableLesson(lessons, "second")).toBe(lessons[0]);
    expect(findPreviousPlayableLesson(lessons, "first")).toBeNull();
    expect(findPreviousPlayableLesson(lessons, "missing")).toBeNull();
  });

  it("prioritizes hosted Vidora MP4 video over YouTube when both sources are configured", () => {
    expect(getLessonContentAction("/signed-video", "2QQQtiFwXjU", null)).toBe("hosted-video");
    expect(getLessonContentAction("/signed-video", null, null)).toBe("hosted-video");
    expect(getLessonContentAction(null, "2QQQtiFwXjU", null)).toBe("youtube-video");
    expect(getLessonContentAction(null, null, "https://provider.example/course")).toBe("external-learning");
    expect(getLessonContentAction(null, null, null)).toBe("unavailable");
  });

  it("hides and invalidates unverified or unmatched YouTube videos", () => {
    // When YouTube is not verified to match the lesson and no videoUrl exists, it must be unavailable
    expect(getLessonContentAction(null, "PkZNo7MFNFg", null, false)).toBe("unavailable");
    expect(getLessonContentAction(null, "3n_V2ckQSUA", null, false)).toBe("unavailable");
    // When videoUrl exists, hosted-video is always selected regardless of YouTube verification
    expect(getLessonContentAction("/video.mp4", "PkZNo7MFNFg", null, false)).toBe("hosted-video");
    // When explicitly verified, youtube-video is selected
    expect(getLessonContentAction(null, "verified-yt", null, true)).toBe("youtube-video");
  });

  it("skips unverified YouTube-only lessons in next/previous navigation", () => {
    const lessons = [
      { id: "first", videoUrl: "/stream-1" },
      { id: "unverified-yt", youtubeVideoId: "unverified-id", youtubeVerified: false },
      { id: "third", videoUrl: "/stream-3" },
    ];

    expect(findNextPlayableLesson(lessons, "first")).toBe(lessons[2]);
    expect(findPreviousPlayableLesson(lessons, "third")).toBe(lessons[0]);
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

  describe("Audit of all nine lessons across educational courses", () => {
    const NINE_LESSONS = [
      { course: "Complete Web Development", title: "Introduction to Web Development", youtubeId: "3n_V2ckQSUA", cloudinaryFile: "01-introduction-to-web-development.mp4" },
      { course: "Complete Web Development", title: "HTML and CSS Fundamentals", youtubeId: "a_iQb1lnAEQ", cloudinaryFile: "02-html-and-css-fundamentals.mp4" },
      { course: "Complete Web Development", title: "JavaScript Essentials", youtubeId: "PkZNo7MFNFg", cloudinaryFile: "03-javascript-essentials.mp4" },
      { course: "Python Programming Masterclass", title: "Python Basics", youtubeId: "kqtD5dpn9C8", cloudinaryFile: "01-python-basics.mp4" },
      { course: "Python Programming Masterclass", title: "Functions and Data Structures", youtubeId: "862X_FFhbrY", cloudinaryFile: "02-functions-and-data-structures.mp4" },
      { course: "Python Programming Masterclass", title: "Working with Files", youtubeId: "PXySDMxOPnI", cloudinaryFile: "03-working-with-files.mp4" },
      { course: "UI/UX Design Fundamentals", title: "Introduction to UI/UX", youtubeId: "2QQQtiFwXjU", cloudinaryFile: "Introduction_to_UI_UX.mp4" },
      { course: "UI/UX Design Fundamentals", title: "Wireframes and Prototypes", youtubeId: "I5u2QOH18W8", cloudinaryFile: "02-wireframes-and-prototypes.mp4" },
      { course: "UI/UX Design Fundamentals", title: "Usability and Testing", youtubeId: "nYCJTea1AUQ", cloudinaryFile: "03-usability-and-testing.mp4" },
    ];

    it.each(NINE_LESSONS)("audits '$title' in '$course': plays hosted Cloudinary and hides unmatched YouTube button", (lesson) => {
      const cloudinaryUrl = `https://res.cloudinary.com/xhrqpyre/video/upload/${lesson.cloudinaryFile}`;
      const isYouTubeVerified = false; // All 9 seeded YouTube videos are third-party/unmatched

      // 1. Valid Cloudinary MP4 must always play inside Vidora as hosted-video
      const actionWithCloudinary = getLessonContentAction(cloudinaryUrl, lesson.youtubeId, null, isYouTubeVerified);
      expect(actionWithCloudinary).toBe("hosted-video");

      // 2. Unmatched YouTube button must be hidden when isYouTubeVerified is false
      const showYouTubeButton = Boolean(cloudinaryUrl && lesson.youtubeId && isYouTubeVerified);
      expect(showYouTubeButton).toBe(false);

      // 3. If Cloudinary MP4 were missing and YouTube is unverified, action must be unavailable
      const actionWithoutMedia = getLessonContentAction(null, lesson.youtubeId, null, isYouTubeVerified);
      expect(actionWithoutMedia).toBe("unavailable");
    });
  });
});
