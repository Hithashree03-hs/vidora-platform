import { describe, expect, it } from "vitest";
import {
  buildCourseRouteUrl,
  getCoursePageView,
  parseCourseRoute,
  readCourseRouteFromStorage,
  resolveInitialSeekPosition,
  resolveResumableLesson,
  saveCourseRouteToStorage,
} from "./courseNavigation";

describe("course navigation", () => {
  it("shows the catalogue even if a previous course was selected", () => {
    expect(getCoursePageView("Explore Courses", true)).toBe("catalogue");
  });

  it("shows course details only after an explicit course selection", () => {
    expect(getCoursePageView("Course Details", false)).toBeNull();
    expect(getCoursePageView("Course Details", true)).toBe("details");
  });

  it("does not open a course when navigating to another section", () => {
    expect(getCoursePageView("Dashboard", true)).toBeNull();
    expect(getCoursePageView("My Learning", true)).toBeNull();
  });
});

describe("course route parsing and synchronization", () => {
  it("parses course and lesson identifiers from URL query strings", () => {
    expect(parseCourseRoute("?course=course-123&lesson=lesson-456")).toEqual({
      courseId: "course-123",
      lessonId: "lesson-456",
      section: null,
    });
    // Supports alternative parameter names
    expect(parseCourseRoute("?courseId=course-abc&lessonId=lesson-xyz")).toEqual({
      courseId: "course-abc",
      lessonId: "lesson-xyz",
      section: null,
    });
  });

  it("parses empty or missing parameters safely", () => {
    expect(parseCourseRoute("")).toEqual({ courseId: null, lessonId: null, section: null });
    expect(parseCourseRoute(null)).toEqual({ courseId: null, lessonId: null, section: null });
    expect(parseCourseRoute("?section=Downloads")).toEqual({ courseId: null, lessonId: null, section: "Downloads" });
  });

  it("builds updated route URLs preserving existing unrelated query parameters", () => {
    const originalUrl = "http://localhost:5173/?meeting=room-99&tab=active";
    const withCourse = buildCourseRouteUrl({ courseId: "course-1", lessonId: "lesson-2" }, originalUrl);
    const parsed = new URL(withCourse);

    expect(parsed.searchParams.get("meeting")).toBe("room-99");
    expect(parsed.searchParams.get("tab")).toBe("active");
    expect(parsed.searchParams.get("course")).toBe("course-1");
    expect(parsed.searchParams.get("lesson")).toBe("lesson-2");

    // Clearing course cleans course and lesson parameters
    const cleared = buildCourseRouteUrl({ courseId: null, lessonId: null, section: "Explore Courses" }, withCourse);
    const parsedCleared = new URL(cleared);
    expect(parsedCleared.searchParams.get("course")).toBeNull();
    expect(parsedCleared.searchParams.get("lesson")).toBeNull();
    expect(parsedCleared.searchParams.get("section")).toBe("Explore Courses");
    expect(parsedCleared.searchParams.get("meeting")).toBe("room-99");
  });

  it("persists and restores course route in session storage", () => {
    const memory = new Map<string, string>();
    const storage = {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem: (key: string, value: string) => memory.set(key, value),
      removeItem: (key: string) => memory.delete(key),
    };

    saveCourseRouteToStorage(storage, { courseId: "course-1", lessonId: "lesson-2" });
    expect(readCourseRouteFromStorage(storage)).toEqual({
      courseId: "course-1",
      lessonId: "lesson-2",
    });

    saveCourseRouteToStorage(storage, { courseId: null, lessonId: null });
    expect(readCourseRouteFromStorage(storage)).toBeNull();
  });
});

describe("resumable lesson resolution", () => {
  const lessons = [
    { id: "lesson-1", videoUrl: "/stream-1", progress: { completed: true, watchedSeconds: 300 } },
    { id: "lesson-2", videoUrl: "/stream-2", progress: { completed: false, watchedSeconds: 45 } },
    { id: "lesson-3", youtubeVideoId: "abc", progress: { completed: false, watchedSeconds: 0 } },
  ];

  it("prefers the explicitly requested lesson ID when present", () => {
    expect(resolveResumableLesson(lessons, "lesson-3")).toBe(lessons[2]);
    expect(resolveResumableLesson(lessons, "lesson-1")).toBe(lessons[0]);
  });

  it("falls back to the first uncompleted playable lesson when preferred ID is missing or not found", () => {
    expect(resolveResumableLesson(lessons)).toBe(lessons[1]);
    expect(resolveResumableLesson(lessons, "non-existent")).toBe(lessons[1]);
  });

  it("falls back to the first playable lesson when all are completed", () => {
    const allCompleted = lessons.map((l) => ({ ...l, progress: { ...l.progress, completed: true } }));
    expect(resolveResumableLesson(allCompleted)).toBe(allCompleted[0]);
  });

  it("resolves the initial seek position safely", () => {
    expect(resolveInitialSeekPosition(lessons[1], 300)).toBe(45);
    // If progress is greater than duration, it resets to 0
    expect(resolveInitialSeekPosition({ id: "l", progress: { watchedSeconds: 400 } }, 300)).toBe(0);
    // If progress is 0 or missing, it resolves to 0
    expect(resolveInitialSeekPosition(lessons[2], 300)).toBe(0);
    expect(resolveInitialSeekPosition(null, 300)).toBe(0);
  });
});
