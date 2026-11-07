export type CoursePageView = "catalogue" | "details" | null;

export function getCoursePageView(activeSection: string, hasSelectedCourse: boolean): CoursePageView {
  if (activeSection === "Explore Courses") return "catalogue";
  if (activeSection === "Course Details" && hasSelectedCourse) return "details";
  return null;
}

export type StorageLike = {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem?: (key: string) => void;
};

export type CourseRoute = {
  courseId: string | null;
  lessonId: string | null;
  section: string | null;
};

export type PlayableLessonLike = {
  id: string;
  videoUrl?: string | null;
  youtubeVideoId?: string | null;
  externalLearningUrl?: string | null;
  progress?: {
    completed?: boolean;
    watchedSeconds?: number;
  };
};

export const COURSE_ROUTE_STORAGE_KEY = "vidora-course-route";

export function parseCourseRoute(
  searchOrUrl?: string | URLSearchParams | Location | URL | null,
): CourseRoute {
  if (!searchOrUrl) {
    return { courseId: null, lessonId: null, section: null };
  }

  let params: URLSearchParams;
  if (typeof searchOrUrl === "string") {
    const query = searchOrUrl.includes("?")
      ? searchOrUrl.slice(searchOrUrl.indexOf("?"))
      : searchOrUrl.startsWith("http")
        ? new URL(searchOrUrl).search
        : searchOrUrl;
    params = new URLSearchParams(query);
  } else if (searchOrUrl instanceof URLSearchParams) {
    params = searchOrUrl;
  } else if ("search" in searchOrUrl && typeof searchOrUrl.search === "string") {
    params = new URLSearchParams(searchOrUrl.search);
  } else {
    return { courseId: null, lessonId: null, section: null };
  }

  const rawCourse = params.get("course") ?? params.get("courseId");
  const rawLesson = params.get("lesson") ?? params.get("lessonId");
  const rawSection = params.get("section");

  const courseId = rawCourse?.trim() ? rawCourse.trim() : null;
  const lessonId = rawLesson?.trim() ? rawLesson.trim() : null;
  const section = rawSection?.trim() ? rawSection.trim() : null;

  return { courseId, lessonId, section };
}

export function buildCourseRouteUrl(
  route: { courseId?: string | null; lessonId?: string | null; section?: string | null },
  currentUrl: string | URL = "http://localhost/",
): string {
  const url = typeof currentUrl === "string" ? new URL(currentUrl, "http://localhost/") : new URL(currentUrl.toString());

  const courseId = route.courseId?.trim() || null;
  const lessonId = route.lessonId?.trim() || null;
  const section = route.section?.trim() || null;

  if (courseId) {
    url.searchParams.set("course", courseId);
    url.searchParams.delete("courseId");
    if (lessonId) {
      url.searchParams.set("lesson", lessonId);
      url.searchParams.delete("lessonId");
    } else {
      url.searchParams.delete("lesson");
      url.searchParams.delete("lessonId");
    }
    url.searchParams.delete("section");
  } else {
    url.searchParams.delete("course");
    url.searchParams.delete("courseId");
    url.searchParams.delete("lesson");
    url.searchParams.delete("lessonId");

    if (section && section !== "Dashboard" && section !== "Course Details") {
      url.searchParams.set("section", section);
    } else {
      url.searchParams.delete("section");
    }
  }

  return url.toString();
}

export function syncBrowserCourseRoute(
  route: { courseId?: string | null; lessonId?: string | null; section?: string | null },
  history?: Pick<History, "replaceState"> | null,
  location?: Pick<Location, "href"> | null,
): void {
  const targetHistory = history ?? (typeof window !== "undefined" ? window.history : null);
  const targetLocation = location ?? (typeof window !== "undefined" ? window.location : null);

  if (!targetHistory || !targetLocation) return;

  try {
    const updatedUrl = buildCourseRouteUrl(route, targetLocation.href);
    const parsed = new URL(updatedUrl);
    const relativeTarget = `${parsed.pathname}${parsed.search}${parsed.hash}`;
    targetHistory.replaceState({}, "", relativeTarget);
  } catch {
    // Graceful fallback for non-browser or restricted environments
  }
}

export function saveCourseRouteToStorage(
  storage: StorageLike | null | undefined,
  route: { courseId?: string | null; lessonId?: string | null },
): void {
  if (!storage) return;
  const courseId = route.courseId?.trim() || null;
  const lessonId = route.lessonId?.trim() || null;

  if (courseId) {
    storage.setItem(COURSE_ROUTE_STORAGE_KEY, JSON.stringify({ courseId, lessonId }));
  } else if (typeof storage.removeItem === "function") {
    storage.removeItem(COURSE_ROUTE_STORAGE_KEY);
  } else {
    storage.setItem(COURSE_ROUTE_STORAGE_KEY, "");
  }
}

export function readCourseRouteFromStorage(
  storage: StorageLike | null | undefined,
): { courseId: string | null; lessonId: string | null } | null {
  if (!storage) return null;
  const raw = storage.getItem(COURSE_ROUTE_STORAGE_KEY);
  if (!raw) return null;

  try {
    const parsed = JSON.parse(raw) as { courseId?: unknown; lessonId?: unknown };
    if (typeof parsed?.courseId === "string" && parsed.courseId.trim()) {
      return {
        courseId: parsed.courseId.trim(),
        lessonId: typeof parsed.lessonId === "string" && parsed.lessonId.trim() ? parsed.lessonId.trim() : null,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function resolveResumableLesson<T extends PlayableLessonLike>(
  lessons: readonly T[],
  preferredLessonId?: string | null,
): T | null {
  if (!lessons.length) return null;

  if (preferredLessonId) {
    const found = lessons.find((item) => item.id === preferredLessonId);
    if (found) return found;
  }

  const isPlayable = (l: T) => Boolean(l.videoUrl || l.youtubeVideoId || l.externalLearningUrl);

  const firstUncompletedPlayable = lessons.find((l) => !l.progress?.completed && isPlayable(l));
  if (firstUncompletedPlayable) return firstUncompletedPlayable;

  const firstPlayable = lessons.find(isPlayable);
  if (firstPlayable) return firstPlayable;

  return lessons[0] ?? null;
}

export function resolveInitialSeekPosition(
  lesson: PlayableLessonLike | null | undefined,
  videoDuration?: number | null,
): number {
  const watched = lesson?.progress?.watchedSeconds;
  if (typeof watched !== "number" || !Number.isFinite(watched) || watched <= 0) {
    return 0;
  }

  if (typeof videoDuration === "number" && Number.isFinite(videoDuration) && videoDuration > 0) {
    if (watched >= videoDuration) return 0;
    return watched;
  }

  return watched;
}
