import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";

import type React from "react";

import { API_BASE_URL, apiFetch, checkBackendHealth, getCourses } from "./services/api";
import { getAuthorizedDownloadUrl } from "./services/downloadUrl";
import { downloadLesson, triggerBrowserDownload } from "./services/downloadService";
import { getCurrentPlanAction, isCurrentSubscriptionSnapshot, persistSubscriptionPlan } from "./services/subscriptionState";
import { parseSubscriptionPlansResponse } from "./services/subscriptionPlans";
import type { SubscriptionPlanView } from "./services/subscriptionPlans";
import { abandonRazorpayTestOrder, createRazorpaySubscriptionCheckoutOptions, createSubscriptionCheckoutLifecycle, loadRazorpayCheckout, requestRazorpayTestOrder } from "./services/subscriptionCheckout";
import AuthScreen from "./AuthScreen";
import LessonComments from "./components/LessonComments";
import DownloadHistory from "./components/DownloadHistory";
import SubscriptionHistory from "./components/SubscriptionHistory";
import MentionNotifications, { type NotificationNavigationTarget } from "./components/MentionNotifications";
import { buildNotificationTargetHref } from "./components/comments/notificationNavigation";
import VideoPlayer from "./components/video/VideoPlayer";
import YouTubePlayer from "./components/video/YouTubePlayer";
import { isVerifiedMatchingYouTubeVideo } from "./components/video/youtube";
import { getLessonDurationLabel } from "./components/video/mediaDuration";
import { formatISTDateTime } from "./services/dateTimeFormat";
import { canDownloadLesson, findLessonById, findNextPlayableLesson, findPreviousPlayableLesson, getDownloadUnavailableReason, getLessonContentAction } from "./components/video/lessonContent";
import ProjectDashboard from "./pages/ProjectDashboard";
import SecurityPage from "./pages/SecurityPage";
import { computeDashboardStats, formatWatchTime } from "./services/dashboardStats";
import {
  getCoursePageView,
  parseCourseRoute,
  readCourseRouteFromStorage,
  resolveResumableLesson,
  saveCourseRouteToStorage,
  syncBrowserCourseRoute,
} from "./courseNavigation";
import {
  applyThemePreferenceToDocument,
  getInitialThemePreference,
  getMillisecondsUntilNextISTThemeChange,
  normalizeThemePreference,
  resolveDarkMode,
  saveAccountThemePreference,
  saveThemePreference,
  type ThemePreference,
} from "./services/themePreference";

const CallsPage = lazy(() => import("./pages/CallsPage"));

type Lesson = {
  id: string;
  title: string;
  position: number;
  durationSec?: number;
  videoUrl?: string | null;
  qualities?: import("./components/video/playbackControls").VideoQualityOption[];
  previewThumbnailUrlTemplate?: string | null;
  hasStaticThumbnails?: boolean;
  downloadAvailable?: boolean;
  youtubeVideoId?: string | null;
  youtubeVerified?: boolean;
  externalLearningUrl?: string | null;
  fileSizeBytes?: number | null;
  captionUrl?: string | null;
  captionLanguage?: string | null;
  subtitles?: Array<{ id: string; language: string; label: string; url: string }>;
  progress?: {
    watchedSeconds: number;
    completed: boolean;
    lastWatchedAt: string | null;
  };
};

type WatchQuota = {
  plan: string;
  watchedSeconds: number;
  limitSeconds: number | null;
  remainingSeconds: number | null;
  nextResetTime: string;
};

function planDailyWatchMinutes(plan: SubscriptionPlanView): number | null {
  return plan.dailyWatchMinutes;
}

function formatDailyWatchLimit(minutes: number | null): string {
  if (minutes === null) return "Unlimited";
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  if (!hours) return `${remainder} minutes`;
  return remainder ? `${hours}h ${remainder}m` : `${hours} hours`;
}

type AuthenticatedUserProfile = {
  id: string;
  name: string;
  username: string;
  email: string;
  plan: string;
  role: "USER" | "ADMIN";
};

type Course = {

  id: string;

  title: string;

  description: string;

  category: string;

  thumbnail?: string | null;

  published: boolean;

  lessons: Lesson[];

  _count?: {

    enrollments: number;

  };

};

const navItems = [

  { name: "Dashboard", icon: "⌂" },

  { name: "Explore Courses", icon: "▦" },

  { name: "My Learning", icon: "▶" },

  { name: "Downloads", icon: "↓" },

  { name: "Subscriptions", icon: "◇" },

  { name: "Live Classes", icon: "◉" },
  { name: "Security", icon: "?" },
  { name: "Project Tracker", icon: "📋" },

];


function getNavigationGroup(name: string): string {
  if (name === "Dashboard") return "Overview";
  if (["Explore Courses", "My Learning", "Downloads"].includes(name)) return "Learning";
  if (["Subscriptions", "Security"].includes(name)) return "Account";
  if (name === "Live Classes") return "Community";
  return "Workspace";
}

function getCourseColor(category: string) {

  const normalized = category.toLowerCase();

  if (normalized.includes("program")) return "#06b6d4";

  if (normalized.includes("design")) return "#f59e0b";

  if (normalized.includes("business")) return "#10b981";

  return "#8b5cf6";

}

function getCourseIcon(category: string) {

  const normalized = category.toLowerCase();

  if (normalized.includes("program")) return "🐍";

  if (normalized.includes("design")) return "🎨";

  if (normalized.includes("business")) return "📊";

  return "💻";

}

function CourseCard({

  course,

  onStart,

}: {

  course: Course;

  onStart: () => void;

}) {

  const color = getCourseColor(course.category);

  return (

    <article className="course-card">

      <div

        className="course-art"

        style={{ "--course-color": color } as React.CSSProperties}

      >

        <span className="course-category">{course.category}</span>

        {course.thumbnail ? (

          <img

            src={course.thumbnail}

            alt={course.title}

            className="course-thumbnail"

          />

        ) : (

          <span className="course-emoji">

            {getCourseIcon(course.category)}

          </span>

        )}

        <span className="course-lessons">

          {course.lessons.length} lessons

        </span>

      </div>

      <div className="course-body">

        <h3>{course.title}</h3>

        <p>{course.description}</p>

        <button className="continue-button" onClick={onStart}>

          View course <span>→</span>

        </button>

      </div>

    </article>

  );

}

export default function App() {

  const [active, setActive] = useState(() => {
    if (typeof window === "undefined") return "Dashboard";
    const params = new URLSearchParams(window.location.search);
    const meetingCode = params.get("meeting")?.trim();
    const route = parseCourseRoute(window.location.search);
    const storedRoute = readCourseRouteFromStorage(window.sessionStorage);
    if (route.courseId) return "Course Details";
    if (meetingCode) return "Live Classes";
    if (storedRoute?.courseId) return "Course Details";
    const section = route.section ?? window.sessionStorage.getItem("vidora-section");
    if (section && navItems.some((item) => item.name === section)) return section;
    return "Dashboard";
  });

  const [search, setSearch] = useState("");

  const [themePreference, setThemePreference] = useState<ThemePreference>(() => {
    if (typeof window === "undefined") return "AUTO";
    return getInitialThemePreference(window.localStorage, window.sessionStorage.getItem("vidora-auth"));
  });
  const [currentTime, setCurrentTime] = useState(() => new Date());
  const dark = resolveDarkMode(themePreference, currentTime);
  const themePreferenceRevisionRef = useRef(0);
  const [themeError, setThemeError] = useState("");
  const [themeSaving, setThemeSaving] = useState(false);
  const [billingPeriod, setBillingPeriod] = useState<"MONTHLY" | "QUARTERLY" | "YEARLY">("MONTHLY");
  const [plans, setPlans] = useState<SubscriptionPlanView[]>([]);
  const [plansLoading, setPlansLoading] = useState(true);
  const [plansError, setPlansError] = useState("");
  const [plansRevision, setPlansRevision] = useState(0);
  useEffect(() => {
    let active = true;
    setPlans([]);
    setPlansLoading(true);
    setPlansError("");
    void apiFetch("/subscriptions/plans")
      .then((response) => {
        const incoming = parseSubscriptionPlansResponse(response);
        if (!incoming) throw new Error("Invalid subscription plan response");
        if (active) setPlans(incoming);
      })
      .catch(() => {
        if (active) setPlansError("Plan and price information is unavailable. Retry before choosing a plan.");
      })
      .finally(() => { if (active) setPlansLoading(false); });
    return () => { active = false; };
  }, [plansRevision]);

  const [backendStatus, setBackendStatus] =

    useState("Checking backend...");

  const [courses, setCourses] = useState<Course[]>([]);

  const [coursesLoading, setCoursesLoading] = useState(true);

  const [coursesError, setCoursesError] = useState("");

  const [auth, setAuth] = useState<{ user: { id: string; name: string; username?: string; email: string; plan: string; role?: "USER" | "ADMIN" }; token: string; theme?: "LIGHT" | "DARK"; themePreference?: ThemePreference } | null>(() => {
  try { return JSON.parse(sessionStorage.getItem("vidora-auth") ?? "null"); }
  catch { return null; }
});
  const [authenticatedProfile, setAuthenticatedProfile] = useState<AuthenticatedUserProfile | null>(null);
  const [currentSubscriptionPlan, setCurrentSubscriptionPlan] = useState("FREE");

  useEffect(() => {
    applyThemePreferenceToDocument(document, themePreference, currentTime);
  }, [themePreference, currentTime]);

  // Reliable schedule watcher for automatic IST theme transitions without page reload
  useEffect(() => {
    if (themePreference !== "AUTO") return;

    setCurrentTime(new Date());
    let timeoutId: number | undefined;

    const scheduleNextTransition = () => {
      const ms = getMillisecondsUntilNextISTThemeChange(new Date());
      timeoutId = window.setTimeout(() => {
        setCurrentTime(new Date());
        scheduleNextTransition();
      }, ms);
    };

    scheduleNextTransition();

    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === "visible") {
        setCurrentTime(new Date());
      }
    };

    // Heartbeat check every 30 seconds as safeguard for system sleep/wake
    const intervalId = window.setInterval(() => {
      setCurrentTime(new Date());
    }, 30000);

    document.addEventListener("visibilitychange", handleVisibilityOrFocus);
    window.addEventListener("focus", handleVisibilityOrFocus);

    return () => {
      if (timeoutId) window.clearTimeout(timeoutId);
      window.clearInterval(intervalId);
      document.removeEventListener("visibilitychange", handleVisibilityOrFocus);
      window.removeEventListener("focus", handleVisibilityOrFocus);
    };
  }, [themePreference]);

  // Synchronize authenticated user's database theme preference on mount/login
  useEffect(() => {
    if (!auth?.token) return;
    let active = true;
    const requestRevision = themePreferenceRevisionRef.current;
    void apiFetch("/security/account", auth.token)
      .then((res) => {
        const dbTheme = normalizeThemePreference((res as { data?: { preferences?: { theme?: unknown } } })?.data?.preferences?.theme);
        if (active && requestRevision === themePreferenceRevisionRef.current && dbTheme && dbTheme !== themePreference) {
          applyThemePreference(dbTheme);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [auth?.token]);

  // Resolve the current user's authoritative email and role for role-gated UI.
  // This also refreshes profiles cached before the role field was added.
  useEffect(() => {
    setAuthenticatedProfile(null);
    if (!auth?.token) return;
    const token = auth.token;
    const userId = auth.user.id;
    let active = true;
    void apiFetch("/auth/me", token)
      .then((response) => {
        const profile = (response as { data?: { user?: AuthenticatedUserProfile } }).data?.user;
        if (active && profile?.id === userId) setAuthenticatedProfile(profile);
      })
      .catch(() => {
        if (active) setAuthenticatedProfile(null);
      });
    return () => { active = false; };
  }, [auth?.token, auth?.user.id]);

  const [subscriptionSyncError, setSubscriptionSyncError] = useState("");
  const [subscriptionSyncing, setSubscriptionSyncing] = useState(false);
  const [checkoutPlan, setCheckoutPlan] = useState<string | null>(null);
  const [checkoutError, setCheckoutError] = useState("");
  const subscriptionRevisionRef = useRef(0);
  const [subscriptionRefreshKey, setSubscriptionRefreshKey] = useState(0);
  useEffect(() => {
    if (!auth?.token) {
      setCurrentSubscriptionPlan("FREE");
      setSubscriptionSyncError("");
      setSubscriptionSyncing(false);
      setCheckoutError("");
      setCheckoutPlan(null);
      return;
    }
    let active = true;
    const requestRevision = subscriptionRevisionRef.current;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 15_000);
    setSubscriptionSyncing(true);
    void apiFetch("/subscriptions/me", auth.token, { signal: controller.signal })
      .then((response) => {
        const plan = (response as { data?: { plan?: unknown } }).data?.plan;
        if (active && isCurrentSubscriptionSnapshot(requestRevision, subscriptionRevisionRef.current) && typeof plan === "string" && plan) {
          setCurrentSubscriptionPlan(plan.toUpperCase());
          setAuth((current) => {
            if (!current || current.token !== auth.token) return current;
            return persistSubscriptionPlan(current, plan, sessionStorage);
          });
          setSubscriptionSyncError("");
        }
      })
      .catch((cause: unknown) => {
        if (active) setSubscriptionSyncError(controller.signal.aborted
          ? "Checking your current subscription timed out. Retry before choosing a plan."
          : cause instanceof Error ? cause.message : "Unable to refresh your current subscription.");
      })
      .finally(() => {
        window.clearTimeout(timeout);
        if (active) setSubscriptionSyncing(false);
      });
    return () => {
      active = false;
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [auth?.token, subscriptionRefreshKey]);
  type DownloadUsage = {
    plan: "FREE" | "BRONZE" | "SILVER" | "GOLD";
    used: number;
    limit: number | null;
    remaining: number | null;
    expiresAt: string | null;
    monthlyQuota?: { allowed: number | null; consumed: number; remaining: number | null };
    dailyQuota?: { allowed: number | null; consumed: number; remaining: number | null };
    nextResetTime?: string;
  };

  const [downloadUsage, setDownloadUsage] =
    useState<DownloadUsage | null>(null);
  const [downloadUsageLoading, setDownloadUsageLoading] = useState(false);
  const [downloadUsageError, setDownloadUsageError] = useState("");
  const [myCourses, setMyCourses] = useState<Course[]>([]);
  const [myCoursesLoading, setMyCoursesLoading] = useState(false);
  const [myCoursesError, setMyCoursesError] = useState("");
  const dashboardStats = useMemo(() => computeDashboardStats(myCourses), [myCourses]);
  const [downloadingLessonId, setDownloadingLessonId] =
    useState<string | null>(null);
  const [downloadHistoryRefreshKey, setDownloadHistoryRefreshKey] = useState(0);
  const [downloadNotice, setDownloadNotice] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);

const applyThemePreference = (preference: ThemePreference) => {
  const now = new Date();
  themePreferenceRevisionRef.current += 1;
  setCurrentTime(now);
  setThemePreference(preference);
  saveThemePreference(window.localStorage, preference);
  applyThemePreferenceToDocument(document, preference, now);
  if (auth) {
    const updated = { ...auth, themePreference: preference, theme: resolveDarkMode(preference, now) ? "DARK" as const : "LIGHT" as const };
    setAuth(updated);
    sessionStorage.setItem("vidora-auth", JSON.stringify(updated));
  }
};
const setPreferredTheme = async (preference: ThemePreference): Promise<boolean> => {
  if (themeSaving) return false;
  const previous = themePreference;
  setThemeError("");
  if (!auth?.token) {
    applyThemePreference(preference);
    return true;
  }
  setThemeSaving(true);
  applyThemePreference(preference);
  try {
    const savedPreference = await saveAccountThemePreference(apiFetch, auth.token, preference);
    applyThemePreference(savedPreference);
    return true;
  } catch (cause) {
    applyThemePreference(previous);
    setThemeError(cause instanceof Error ? cause.message : "Unable to save theme preference.");
    return false;
  } finally {
    setThemeSaving(false);
  }
};
  const [selectedCourse, setSelectedCourse] =
    useState<Course | null>(null);
  const [isEnrolled, setIsEnrolled] = useState(false);
  const [enrollmentLoading, setEnrollmentLoading] = useState(false);
  const [courseError, setCourseError] = useState("");
  const [watchQuota, setWatchQuota] = useState<WatchQuota | null>(null);
  const [watchLimitReached, setWatchLimitReached] = useState(false);
  const [currentLesson, setCurrentLesson] = useState<Lesson | null>(null);
  const coursePageView = getCoursePageView(active, selectedCourse !== null);

  useEffect(() => {
    let current = true;
    if (!auth?.token || !selectedCourse) {
      setWatchQuota(null);
      setWatchLimitReached(false);
      return () => { current = false; };
    }
    setWatchLimitReached(false);
    void apiFetch("/courses/watch-usage", auth.token)
      .then((response) => {
        const data = (response as { data?: WatchQuota }).data;
        if (!current || !data || typeof data.watchedSeconds !== "number") return;
        setWatchQuota(data);
        setWatchLimitReached(data.remainingSeconds === 0);
      })
      .catch(() => { if (current) setWatchQuota(null); });
    return () => { current = false; };
  }, [auth?.token, selectedCourse?.id]);

  const [mediaDurations, setMediaDurations] = useState<Record<string, number>>({});
  const previousPlayableLesson = selectedCourse && currentLesson
    ? findPreviousPlayableLesson(selectedCourse.lessons, currentLesson.id)
    : null;
  const nextPlayableLesson = selectedCourse && currentLesson
    ? findNextPlayableLesson(selectedCourse.lessons, currentLesson.id)
    : null;
  const progressSaveQueueRef = useRef(new Map<string, { latestSeconds: number | null; latestDurationSeconds: number | null; inFlight: boolean }>());

  function selectLesson(lesson: Lesson | null) {
    setCurrentLesson(lesson);
    if (selectedCourse) {
      syncBrowserCourseRoute({ courseId: selectedCourse.id, lessonId: lesson?.id }, window.history, window.location);
      saveCourseRouteToStorage(window.sessionStorage, { courseId: selectedCourse.id, lessonId: lesson?.id });
    }
  }

  async function openNotificationTarget(target: NotificationNavigationTarget) {
    if (!auth?.token || !target.courseId) return;

    let course = selectedCourse?.id === target.courseId ? selectedCourse : null;
    let enrolled = course ? isEnrolled : true;
    if (!course) {
      try {
        const response = await apiFetch(`/courses/${encodeURIComponent(target.courseId)}/learning`, auth.token) as {
          data?: { course?: Course };
        };
        course = response.data?.course ?? null;
      } catch {
        try {
          const response = await fetch(`${API_BASE_URL}/courses`);
          if (!response.ok) throw new Error("Course could not be loaded.");
          const payload = await response.json() as { data?: Course[] };
          course = payload.data?.find(({ id }) => id === target.courseId) ?? null;
          enrolled = false;
        } catch {
          setCourseError("Unable to open this notification’s course. Refresh and try again.");
          return;
        }
      }
    }

    if (!course) {
      setCourseError("This notification’s course is no longer available.");
      return;
    }
    const lesson = findLessonById(course.lessons, target.lessonId);
    if (!lesson) {
      setCourseError("This notification’s lesson is no longer available.");
      return;
    }

    setSelectedCourse(course);
    setIsEnrolled(enrolled);
    setCurrentLesson(lesson);
    setActive("Course Details");
    setCourseError("");
    saveCourseRouteToStorage(window.sessionStorage, { courseId: course.id, lessonId: lesson.id });

    window.history.pushState({}, "", buildNotificationTargetHref({
      courseId: course.id,
      lessonId: lesson.id,
      commentId: target.commentId,
    }, window.location.href));
    window.dispatchEvent(new Event("hashchange"));
  }

  function clearMeetingInviteUrlState() {
    if (typeof window === "undefined") return;
    const url = new URL(window.location.href);
    let changed = false;
    if (url.searchParams.has("meeting")) {
      url.searchParams.delete("meeting");
      changed = true;
    }
    if (url.hash.includes("e2ee=")) {
      url.hash = "";
      changed = true;
    }
    if (changed) {
      window.history.replaceState({}, "", `${url.pathname}${url.search}${url.hash}`);
    }
  }

  function showCourseCatalogue() {
    setActive("Explore Courses");
    setSelectedCourse(null);
    setCurrentLesson(null);
    setIsEnrolled(false);
    setCourseError("");
    setCheckoutError("");
    clearMeetingInviteUrlState();
    syncBrowserCourseRoute({ courseId: null, lessonId: null, section: "Explore Courses" }, window.history, window.location);
    saveCourseRouteToStorage(window.sessionStorage, { courseId: null, lessonId: null });
    if (typeof window !== "undefined") {
      window.sessionStorage.setItem("vidora-section", "Explore Courses");
    }
  }

  function navigateToSection(sectionName: string) {
    if (sectionName === "Explore Courses") {
      showCourseCatalogue();
      return;
    }
    setActive(sectionName);
    setSelectedCourse(null);
    setCurrentLesson(null);
    setIsEnrolled(false);
    setCheckoutError("");
    if (sectionName !== "Live Classes") {
      clearMeetingInviteUrlState();
    }
    syncBrowserCourseRoute({ courseId: null, lessonId: null, section: sectionName }, window.history, window.location);
    saveCourseRouteToStorage(window.sessionStorage, { courseId: null, lessonId: null });
    if (typeof window !== "undefined") {
      window.sessionStorage.setItem("vidora-section", sectionName);
    }
  }

  const handleLogout = () => {
    if (auth?.token) {
      apiFetch("/auth/logout", auth.token, { method: "POST" }).catch(() => {});
    }
    setAuth(null);
    sessionStorage.removeItem("vidora-auth");
    setSelectedCourse(null);
    setCurrentLesson(null);
    setIsEnrolled(false);
    setCheckoutError("");
    setCheckoutPlan(null);
    clearMeetingInviteUrlState();
    saveCourseRouteToStorage(sessionStorage, { courseId: null, lessonId: null });
    sessionStorage.removeItem("vidora-section");
    syncBrowserCourseRoute({ courseId: null, lessonId: null }, window.history, window.location);
  };

  useEffect(() => {
    if (!auth?.token) return;
    const params = typeof window !== "undefined" ? new URLSearchParams(window.location.search) : null;
    const hasMeetingInvite = Boolean(params?.get("meeting")?.trim());
    const route = parseCourseRoute(typeof window !== "undefined" ? window.location.search : "");
    const storedRoute = typeof window !== "undefined" ? readCourseRouteFromStorage(window.sessionStorage) : null;
    if (!route.courseId && hasMeetingInvite) return;
    const courseIdCandidate = route.courseId || storedRoute?.courseId;
    if (!courseIdCandidate) return;
    const targetCourseId: string = courseIdCandidate;
    const preferredLessonId = route.lessonId || storedRoute?.lessonId;

    let cancelled = false;

    async function restoreCourseRoute() {
      try {
        const enrolledData = await apiFetch(`/courses/${encodeURIComponent(targetCourseId)}/learning`, auth!.token) as {
          data?: { course?: Course };
        };
        const course = enrolledData?.data?.course;
        if (!course || cancelled) return;

        const targetLesson = resolveResumableLesson(course.lessons, preferredLessonId);

        if (!cancelled) {
          setSelectedCourse(course);
          setIsEnrolled(true);
          setCurrentLesson(targetLesson);
          setActive("Course Details");
          setCourseError("");
          syncBrowserCourseRoute({ courseId: course.id, lessonId: targetLesson?.id }, window.history, window.location);
          saveCourseRouteToStorage(window.sessionStorage, { courseId: course.id, lessonId: targetLesson?.id });
        }
      } catch (error) {
        if (cancelled) return;
        try {
          const publicResponse = await fetch(`${API_BASE_URL}/courses`);
          if (!publicResponse.ok) throw new Error("Could not load courses");
          const publicResult = await publicResponse.json() as { success: boolean; data: Course[] };
          const publicCourse = publicResult.data?.find((c) => c.id === targetCourseId);
          if (publicCourse && !cancelled) {
            setSelectedCourse(publicCourse);
            setIsEnrolled(false);
            setCurrentLesson(null);
            setActive("Course Details");
            setCourseError("");
            syncBrowserCourseRoute({ courseId: publicCourse.id, lessonId: null }, window.history, window.location);
            saveCourseRouteToStorage(window.sessionStorage, { courseId: publicCourse.id, lessonId: null });
            return;
          }
        } catch {
          // ignore
        }
        if (!cancelled) {
          setCourseError(error instanceof Error ? error.message : "Unable to load course.");
        }
      }
    }

    void restoreCourseRoute();

    return () => {
      cancelled = true;
    };
  }, [auth?.token]);

  useEffect(() => {
    const handlePopState = () => {
      const route = parseCourseRoute(window.location.search);
      const popCourseId = route.courseId;
      if (popCourseId) {
        if (selectedCourse?.id === popCourseId) {
          if (route.lessonId && currentLesson?.id !== route.lessonId) {
            const found = findLessonById(selectedCourse.lessons, route.lessonId);
            if (found) setCurrentLesson(found);
          }
        } else if (auth?.token) {
          void apiFetch(`/courses/${encodeURIComponent(popCourseId)}/learning`, auth.token)
            .then((res) => {
              const course = (res as { data?: { course?: Course } })?.data?.course;
              if (course) {
                const target = resolveResumableLesson(course.lessons, route.lessonId);
                setSelectedCourse(course);
                setIsEnrolled(true);
                setCurrentLesson(target);
                setActive("Course Details");
                setCourseError("");
              }
            })
            .catch(() => undefined);
        }
      } else {
        const hasMeetingInvite = Boolean(new URLSearchParams(window.location.search).get("meeting")?.trim());
        const nextActive = hasMeetingInvite
          ? "Live Classes"
          : route.section && navItems.some((n) => n.name === route.section)
            ? route.section
            : "Dashboard";
        setActive(nextActive);
        setSelectedCourse(null);
        setCurrentLesson(null);
        setIsEnrolled(false);
        setCheckoutError("");
      }
    };
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, [auth?.token, currentLesson?.id, selectedCourse?.id, selectedCourse?.lessons]);

  const loadDownloadUsage = async (token: string) => {
    setDownloadUsageLoading(true);
    setDownloadUsageError("");

    try {
      const result = (await apiFetch("/downloads/usage", token)) as {
        data: DownloadUsage;
      };
      setDownloadUsage(result.data);
    } catch (error) {
      setDownloadUsageError(
        error instanceof Error
          ? error.message
          : "Unable to load download usage.",
      );
    } finally {
      setDownloadUsageLoading(false);
    }
  };

  const handleLessonDownload = async (lessonId: string, lessonTitle?: string, courseId?: string) => {
    if (!auth?.token) {
      window.alert("Please log in to download lessons.");
      return;
    }

    setDownloadingLessonId(lessonId);
    setDownloadNotice(null);
    setDownloadError(null);

    try {
      const result = await downloadLesson(lessonId, auth.token, {
        filename: lessonTitle,
        courseId,
      });

      setDownloadUsage(result.usage);
      const noticeMsg = result.duplicate
        ? `Download started for "${result.filename}". (Already downloaded today; daily quota not consumed).`
        : `Download started for "${result.filename}".`;
      setDownloadNotice(noticeMsg);
      setTimeout(() => setDownloadNotice(null), 8000);
      setDownloadHistoryRefreshKey((revision) => revision + 1);
      await loadDownloadUsage(auth.token);
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : "Unable to download this lesson.";
      setDownloadError(errorMsg);
      window.alert(errorMsg);
      setDownloadHistoryRefreshKey((revision) => revision + 1);
      await loadDownloadUsage(auth.token);
    } finally {
      setDownloadingLessonId(null);
    }
  };
  useEffect(() => {
    if (auth?.token) {
      setDownloadUsage(null);
      void loadDownloadUsage(auth.token);
    } else {
      setDownloadUsage(null);
      setDownloadUsageError("");
      setDownloadUsageLoading(false);
    }
  }, [auth?.token]);

  useEffect(() => {
    if ((active !== "My Learning" && active !== "Downloads" && active !== "Dashboard") || !auth?.token) {
      if (!auth) setMyCourses([]);
      return;
    }

    let cancelled = false;
    setMyCoursesLoading(true);
    setMyCoursesError("");

    void apiFetch("/courses/enrolled", auth.token)
      .then((value) => {
        const result = value as { data: Array<{ course: Course }> };
        if (!cancelled) {
          setMyCourses(result.data.map((item) => item.course));
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setMyCoursesError(
            error instanceof Error ? error.message : "Unable to load your courses.",
          );
        }
      })
      .finally(() => {
        if (!cancelled) setMyCoursesLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [active, auth?.token]);
  useEffect(() => {

    let cancelled = false;

    async function loadDashboard() {

      try {

        await checkBackendHealth();

        if (!cancelled) {

          setBackendStatus("Backend connected");

        }

      } catch {

        if (!cancelled) {

          setBackendStatus("Backend unavailable");

        }

      }

      try {

        const response = await fetch(`${API_BASE_URL}/courses`);

        if (!response.ok) {

          throw new Error(`Request failed (${response.status})`);

        }

        const result: {

          success: boolean;

          data: Course[];

        } = await response.json();

        if (!result.success || !Array.isArray(result.data)) {

          throw new Error("The server returned an unexpected response.");

        }

        if (!cancelled) {

          setCourses(result.data);

          setCoursesError("");

        }

      } catch (error) {

        if (!cancelled) {

          setCoursesError(

            error instanceof Error

              ? error.message

              : "Unable to load courses.",

          );

        }

      } finally {

        if (!cancelled) {

          setCoursesLoading(false);

        }

      }

    }

    void loadDashboard();

    return () => {

      cancelled = true;

    };

  }, []);

  const filteredCourses = useMemo(() => {

    const query = search.trim().toLowerCase();

    if (!query) return courses;

    return courses.filter(

      (course) =>

        course.title.toLowerCase().includes(query) ||

        course.category.toLowerCase().includes(query) ||

        course.description.toLowerCase().includes(query),

    );

  }, [courses, search]);

  function openEnrolledCourse(course: Course) {
    setSelectedCourse(course);
    setIsEnrolled(true);
    setCourseError("");
    const target = resolveResumableLesson(course.lessons);
    setCurrentLesson(target);
    setActive("Course Details");
    syncBrowserCourseRoute({ courseId: course.id, lessonId: target?.id }, window.history, window.location);
    saveCourseRouteToStorage(window.sessionStorage, { courseId: course.id, lessonId: target?.id });
  }

  async function openCourse(course: Course) {
    setSelectedCourse(course);
    setIsEnrolled(false);
    setCourseError("");
    setCurrentLesson(null);
    setActive("Course Details");
    syncBrowserCourseRoute({ courseId: course.id, lessonId: null }, window.history, window.location);
    saveCourseRouteToStorage(window.sessionStorage, { courseId: course.id, lessonId: null });

    if (!auth?.token) return;

    try {
      const result = (await apiFetch("/courses/enrolled", auth.token)) as {
        data: Array<{ course: Course }>;
      };
      const enrolledCourse = result.data.find((item) => item.course.id === course.id)?.course;
      if (!enrolledCourse) return;

      const target = resolveResumableLesson(enrolledCourse.lessons);
      setSelectedCourse(enrolledCourse);
      setIsEnrolled(true);
      setCurrentLesson(target);
      syncBrowserCourseRoute({ courseId: enrolledCourse.id, lessonId: target?.id }, window.history, window.location);
      saveCourseRouteToStorage(window.sessionStorage, { courseId: enrolledCourse.id, lessonId: target?.id });
    } catch (error) {
      setCourseError(error instanceof Error ? error.message : "Unable to load your enrolled courses.");
    }
  }

  async function handleEnrollInCourse() {
    if (!auth?.token || !selectedCourse) return;

    setEnrollmentLoading(true);
    setCourseError("");
    try {
      const result = (await apiFetch(
        `/courses/${encodeURIComponent(selectedCourse.id)}/enroll`,
        auth.token,
        { method: "POST" },
      )) as { data: { course: Course } };
      const target = resolveResumableLesson(result.data.course.lessons);
      setSelectedCourse(result.data.course);
      setIsEnrolled(true);
      setCurrentLesson(target);
      syncBrowserCourseRoute({ courseId: result.data.course.id, lessonId: target?.id }, window.history, window.location);
      saveCourseRouteToStorage(window.sessionStorage, { courseId: result.data.course.id, lessonId: target?.id });
    } catch (error) {
      setCourseError(
        error instanceof Error ? error.message : "Unable to enroll in this course.",
      );
    } finally {
      setEnrollmentLoading(false);
    }
  }

  async function saveLessonProgress(lesson: Lesson, watchedSeconds: number, mediaDurationSeconds = 0) {
    if (!auth?.token || !Number.isFinite(watchedSeconds) || watchedSeconds < 0) return;
    const queues = progressSaveQueueRef.current;
    const pending = queues.get(lesson.id) ?? { latestSeconds: null, latestDurationSeconds: null, inFlight: false };
    pending.latestSeconds = Math.floor(watchedSeconds);
    pending.latestDurationSeconds = Number.isFinite(mediaDurationSeconds) && mediaDurationSeconds > 0
      ? Math.floor(mediaDurationSeconds)
      : pending.latestDurationSeconds;
    if (pending.inFlight) {
      queues.set(lesson.id, pending);
      return;
    }

    pending.inFlight = true;
    queues.set(lesson.id, pending);
    try {
      while (pending.latestSeconds !== null) {
        const position = pending.latestSeconds;
        const duration = pending.latestDurationSeconds;
        pending.latestSeconds = null;
        pending.latestDurationSeconds = null;
        try {
          const result = await apiFetch(
            `/courses/lessons/${encodeURIComponent(lesson.id)}/progress`,
            auth.token,
            {
              method: "PUT",
              keepalive: true,
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                watchedSeconds: position,
                ...(duration ? { mediaDurationSeconds: duration } : {}),
              }),
            },
          ) as { data: NonNullable<Lesson["progress"]> };
          const progress = result?.data;
          if (!progress || typeof progress.watchedSeconds !== "number" || typeof progress.completed !== "boolean") {
            throw new Error("The server returned an invalid lesson progress response.");
          }
          const quota = (progress as NonNullable<Lesson["progress"]> & { watchQuota?: WatchQuota }).watchQuota;
          if (quota) {
            setWatchQuota(quota);
            if (quota.remainingSeconds === 0) setWatchLimitReached(true);
          }
          setSelectedCourse((course) => course ? {
            ...course,
            lessons: course.lessons.map((item) => item.id === lesson.id ? { ...item, progress } : item),
          } : course);
          setMyCourses((courses) => courses.map((course) => ({
            ...course,
            lessons: course.lessons.map((item) => item.id === lesson.id ? { ...item, progress } : item),
          })));
          setCurrentLesson((current) => current?.id === lesson.id ? { ...current, progress } : current);
        } catch (error) {
          const message = error instanceof Error ? error.message : "Could not save lesson progress.";
          setCourseError(message);
          if (/daily watch limit/iu.test(message)) setWatchLimitReached(true);
          if (pending.latestSeconds === null) break;
        }
      }
    } finally {
      pending.inFlight = false;
      if (queues.get(lesson.id) === pending) queues.delete(lesson.id);
    }
  }
  async function handleChoosePlan(plan: string, period = billingPeriod) {
    if (checkoutPlan) return;
    if (!auth?.token) {
      setCheckoutError("Please log in first.");
      return;
    }
    const selectedPlan = plans.find((candidate) => candidate.id === plan);
    if (plansLoading || plansError || !selectedPlan || (plan !== "FREE" && !selectedPlan.billingOptions.some((option) => option.period === period))) {
      setCheckoutError("Current plan and price information is unavailable. Retry the plan check before continuing.");
      return;
    }

    setCheckoutPlan(plan);
    setCheckoutError("");
    let lifecycle: ReturnType<typeof createSubscriptionCheckoutLifecycle> | null = null;
    try {
      if (plan === "FREE") {
        if (!window.confirm("Switch to the Free plan?")) return;
        try {
          await apiFetch("/subscriptions/cancel", auth.token, { method: "POST" });
          window.alert("Your paid plan will remain active until expiry. Free access starts after that.");
        } catch (error) {
          if (error instanceof Error && error.message === "No active subscription was found.") {
            window.alert("Your paid plan is already set to end at expiry. Free access starts after that.");
          } else {
            throw error;
          }
        }
        setSubscriptionRefreshKey((revision) => revision + 1);
        return;
      }
      // Create the server-verified test order before loading Checkout.
      const order = await requestRazorpayTestOrder(
        `${API_BASE_URL}/subscriptions/orders`,
        auth.token,
        plan,
        period,
      );

        // Razorpay is configured — open the payment sheet
        const Checkout = await loadRazorpayCheckout();
        const checkoutLifecycle = createSubscriptionCheckoutLifecycle({
          abandonOrder: () => abandonRazorpayTestOrder(`${API_BASE_URL}/subscriptions/orders`, auth.token, order.subscriptionId),
          onError: setCheckoutError,
          onRefresh: () => setSubscriptionRefreshKey((revision) => revision + 1),
          onUnlock: () => setCheckoutPlan(null),
          onAlert: (message) => window.alert(message),
        });
        lifecycle = checkoutLifecycle;

        const checkout = new Checkout(createRazorpaySubscriptionCheckoutOptions(
          order,
          plan,
          { name: auth.user.name, email: auth.user.email },
          {
            onDismiss: () => {
              void checkoutLifecycle.onDismiss();
            },
            onPayment: (payment) => {
            checkoutLifecycle.beginPaymentVerification();
            void (async () => {
              let verified: { data: { plan: string } } | null = null;
              for (let attempt = 0; attempt < 3 && !verified; attempt += 1) {
                try {
                  const verifyResp = await fetch(`${API_BASE_URL}/subscriptions/verify`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json", Authorization: `Bearer ${auth.token}` },
                    body: JSON.stringify({
                      subscriptionId: order.subscriptionId,
                      orderId: payment.razorpay_order_id,
                      paymentId: payment.razorpay_payment_id,
                      signature: payment.razorpay_signature,
                    }),
                  });
                  const verifyResult = await verifyResp.json() as { success?: boolean; message?: string; data?: { plan: string } };
                  if (verifyResp.ok && verifyResult.success) {
                    verified = verifyResult as { data: { plan: string } };
                  } else if (verifyResp.status >= 500 && attempt < 2) {
                    await new Promise((res) => window.setTimeout(res, 400 * (attempt + 1)));
                  } else { window.alert(verifyResult.message || "Payment verification failed."); return; }
                } catch {
                  if (attempt < 2) await new Promise((res) => window.setTimeout(res, 400 * (attempt + 1)));
                }
              }
              if (!verified) { window.alert("Payment confirmation is pending. Do not pay again."); return; }
              subscriptionRevisionRef.current += 1;
              setCurrentSubscriptionPlan(verified.data.plan.toUpperCase());
              setAuth((current) => persistSubscriptionPlan(current, verified!.data.plan, sessionStorage));
              setSubscriptionRefreshKey((revision) => revision + 1);
              window.alert(`✓ ${verified.data.plan} plan activated!`);
              navigateToSection("Subscriptions");
            })()
              .catch(() => window.alert("Payment confirmation is pending. Do not pay again."))
              .finally(() => {
                checkoutLifecycle.finishPaymentVerification();
              });
            },
          },
        ));
        checkout.on("payment.failed", () => {
          checkoutLifecycle.onPaymentFailed();
        });
        checkout.open();
        checkoutLifecycle.markOpen();
        return;

    } catch (error) {
      setCheckoutError(error instanceof Error ? error.message : "Could not start checkout. Check that the backend is reachable.");
    } finally {
      if (!lifecycle?.isModalOpen()) setCheckoutPlan(null);
    }
  }

  if (!auth) {

  return (

    <AuthScreen

      onAuthenticated={(result) => {
        const now = new Date();
        const preference = normalizeThemePreference(result.themePreference) ?? normalizeThemePreference(result.theme) ?? "AUTO";
        const authenticated = { ...result, themePreference: preference };
        setCurrentTime(now);
        setAuth(authenticated);
        sessionStorage.setItem("vidora-auth", JSON.stringify(authenticated));
        setThemePreference(preference);
        saveThemePreference(window.localStorage, preference);
        applyThemePreferenceToDocument(document, preference, now);
      }}

    />

  );

}

  return (

    <div className={dark ? "vidora dark" : "vidora light"}>

      <aside className="sidebar">

        <div className="brand">

          <span className="brand-mark">V</span>

          <span>vidora</span>

        </div>

        <div className="workspace-label">VIDORA SPACE</div>

        <nav aria-label="Primary navigation">
          {navItems.map((item, index) => {
            const group = getNavigationGroup(item.name);
            const previousGroup = index === 0 ? null : getNavigationGroup(navItems[index - 1].name);
            return (
              <div className="nav-item-group" key={item.name}>
                {group !== previousGroup && <span className="nav-section-label">{group}</span>}
                <button
                  type="button"
                  title={item.name}
                  aria-current={active === item.name ? "page" : undefined}
                  className={`nav-item ${active === item.name ? "active" : ""}`}
                  onClick={() => navigateToSection(item.name)}
                >
                  <span className="nav-icon" aria-hidden="true">{item.icon}</span>
                  <span className="nav-label">{item.name}</span>
                </button>
              </div>
            );
          })}
        </nav>

        <div className="sidebar-bottom">

          <div className="upgrade-card">

            <div className="upgrade-symbol">✦</div>

            <h3>Unlock more learning</h3>

            <p>

              Upgrade your plan to enjoy more downloads and exclusive

              benefits.

            </p>

            <button

              onClick={() => {
                navigateToSection("Subscriptions");
              }}

            >

              Explore plans ↗

            </button>

          </div>

<div className="profile">

  <div

    className="avatar"

    title={auth?.user.email || "User profile"}

    aria-label={`Profile of ${auth?.user.name || "User"}`}

  >

    {auth?.user.name?.trim().charAt(0).toUpperCase() || "U"}

  </div>

  <div className="profile-info">

    <strong>{auth?.user.name || "Learner"}</strong>

    <span>{auth?.user.plan || "Free"} plan</span>

  </div>

  <button

    type="button"

    className="logout-button"

    onClick={handleLogout}

    aria-label="Log out of Vidora"

  >

    Logout

  </button>

</div>

        </div>

      </aside>

      <main className="main-content">

        <header className="topbar">

          <div className="topbar-context" aria-label="Current page">
            <span>VIDORA / LEARNING SPACE</span>
            <strong>{selectedCourse?.title ?? active}</strong>
          </div>

          <div className="top-actions">

            <div className="theme-toggle-group">
              <button
                className="theme-button"
                disabled={themeSaving}
                onClick={() => void setPreferredTheme(dark ? "LIGHT" : "DARK")}
                title={dark ? "Switch to light mode" : "Switch to dark mode"}
              >
                {dark ? "☀ Light mode" : "☾ Dark mode"}
              </button>
              {themePreference !== "AUTO" && (
                <button
                  className="theme-button theme-auto-btn"
                  disabled={themeSaving}
                  title="Restore automatic IST schedule (5 AM - 12 PM Light, 12 PM - 5 AM Dark)"
                  onClick={() => void setPreferredTheme("AUTO")}
                >
                  ↺ Auto (IST)
                </button>
              )}
            </div>

            {themeError && <span role="alert" className="theme-error">{themeError}</span>}



            <MentionNotifications token={auth?.token} onNavigate={openNotificationTarget} />

            <div

                className="avatar small"

                title={auth?.user.email || "User profile"}

                aria-label={`Profile of ${auth?.user.name || "User"}`}

              >

                {auth?.user.name?.trim().charAt(0).toUpperCase() || "U"}

              </div>

            <button type="button" className="mobile-logout-button" onClick={handleLogout}>
              Logout
            </button>

          </div>

        </header>

        <div className="page-content">

            {active === "Dashboard" && (

              <>

              <section className="welcome-row">

                <div>

                  <div className="eyebrow">

                    <span className="live-dot" /> YOUR LEARNING SPACE

                  </div>

                  <h1>

                    Keep growing, <span>{auth?.user.name || "Learner"}.</span>

                  </h1>

                  <p className="muted">

                    Every lesson brings you one step closer to your goals.

                  </p>

                </div>

                <div className="date-chip">

                  ✦ &nbsp; Your learning journey

                </div>

              </section>

              <p

                role="status"

                style={{

                  fontSize: "12px",

                  color:

                    backendStatus === "Backend connected"

                      ? "#34d399"

                      : backendStatus === "Backend unavailable"

                        ? "#f87171"

                        : "#a5b4fc",

                }}

              >

                API status: {backendStatus}

              </p>

              <section className="hero">

                <div className="hero-content">

                  <div className="hero-tag">

                    ✦ YOUR NEXT CHAPTER STARTS HERE

                  </div>

                  <h2>

                    Learn something

                    <br /> extraordinary.

                  </h2>

                  <p>

                    Discover new skills, explore expert-led courses, and

                    build a future you&apos;re proud of.

                  </p>

                  <button

                    className="primary-button"

                    onClick={showCourseCatalogue}

                  >

                    Explore courses <span>↗</span>

                  </button>

                </div>

                <div className="hero-art">

                  <div className="orbit orbit-one" />

                  <div className="orbit orbit-two" />

                  <div className="floating-card card-top">

                    <span>✦</span>

                    <div>

                      <strong>Keep learning</strong>

                      <small>Small steps, big results</small>

                    </div>

                  </div>

                  <div className="learning-orb">

                    V<span>+</span>

                  </div>

                  <div className="floating-card card-bottom">

                    <span>↗</span>

                    <div>

                      <strong>You&apos;re progressing</strong>

                      <small>One lesson at a time</small>

                    </div>

                  </div>

                </div>

              </section>

              <section className="stats-grid">

                <div className="stat-card">

                  <div className="stat-icon purple">▦</div>

                  <span>Available courses</span>

                  <strong>{courses.length.toString().padStart(2, "0")}</strong>

                  <small>From your course catalogue</small>

                </div>

                <div className="stat-card">

                  <div className="stat-icon cyan">▶</div>

                  <span>Lessons available</span>

                  <strong>

                    {courses.reduce(

                      (total, course) => total + course.lessons.length,

                      0,

                    )}

                  </strong>

                  <small>Across all loaded courses</small>

                </div>

                <div className="stat-card">

                  <div className="stat-icon orange">◷</div>

                  <span>Learning progress</span>

                  <strong>{auth ? `${dashboardStats.progressPercent}%` : "—"}</strong>

                  <small>{auth ? (myCourses.length > 0 ? `${dashboardStats.completedLessons} of ${dashboardStats.totalLessons} lessons completed` : "Enroll in courses to start learning") : "Connect your account to track"}</small>

                </div>

                <div className="stat-card">

                  <div className="stat-icon green">✧</div>

                  <span>Achievements</span>

                  <strong>{auth ? `${dashboardStats.completedCoursesCount}` : "—"}</strong>

                  <small>{auth ? (dashboardStats.completedCoursesCount > 0 ? `${dashboardStats.completedCoursesCount} courses completed (${formatWatchTime(dashboardStats.totalWatchTimeSeconds)} watched)` : myCourses.length > 0 ? `${formatWatchTime(dashboardStats.totalWatchTimeSeconds)} total watch time` : "Complete courses to earn certificates") : "Progress tracking not connected"}</small>

                </div>

              </section>

              <section className="section">

                <div className="section-heading">

                  <div>

                    <h2>Explore courses</h2>

                    <p>Discover something new to learn.</p>

                  </div>

                  <button

                    className="text-button"

                    onClick={showCourseCatalogue}

                  >

                    View all courses ↗

                  </button>

                </div>

                {coursesLoading && (

                  <p className="muted">Loading courses...</p>

                )}

                {coursesError && (

                  <p role="alert" className="muted">

                    Could not load courses: {coursesError}

                  </p>

                )}

                {!coursesLoading &&

                  !coursesError &&

                  courses.length === 0 && (

                    <p className="muted">

                      No courses are available yet.

                    </p>

                  )}

                <div className="course-grid">

                  {courses.slice(0, 3).map((course) => (

                    <CourseCard

                      key={course.id}

                      course={course}

                      onStart={() => openCourse(course)}

                    />

                  ))}

                </div>

              </section>

              <section className="bottom-grid">

                <div className="panel">

                  <div className="section-heading">

                    <div>

                      <h2>Ready to learn?</h2>

                      <p>Build a consistent learning habit.</p>

                    </div>

                    <span className="mini-badge">Your journey</span>

                  </div>

                  <p className="muted">

                    Explore the course catalogue and choose a subject that

                    interests you.

                  </p>

                  <button

                    className="continue-button"

                    onClick={showCourseCatalogue}

                  >

                    Browse courses →

                  </button>

                </div>

                <div className="panel goal-panel">
                  <div className="section-heading">
                    <div>
                      <h2>Your learning progress</h2>
                      <p>Consistency is everything.</p>
                    </div>
                    <span className="goal-icon">✦</span>
                  </div>
                  <div className="goal-number">
                    {!auth ? (
                      <>— <span>/ sign in to track</span></>
                    ) : myCoursesLoading ? (
                      <>... <span>/ loading progress</span></>
                    ) : myCoursesError ? (
                      <>— <span>/ unavailable</span></>
                    ) : (
                      <>{dashboardStats.completedLessons} <span>/ {dashboardStats.totalLessons} lessons</span></>
                    )}
                  </div>
                  <p className="muted">
                    {!auth
                      ? "Sign in to track your completed lessons and watch time."
                      : myCoursesLoading
                        ? "Calculating your completed lessons and watch time."
                        : myCoursesError
                          ? myCoursesError
                          : myCourses.length === 0
                            ? "Enroll in a course to start tracking lessons and watch time."
                            : `${dashboardStats.progressPercent}% overall completion · ${formatWatchTime(dashboardStats.totalWatchTimeSeconds)} watched`}
                  </p>
                </div>

              </section>

            </>

          )}

          {coursePageView === "catalogue" && (

            <section className="subpage">

              <div className="eyebrow">

                <span className="live-dot" /> VIDORA WORKSPACE

              </div>

              <h1>Explore Courses</h1>

              <p className="muted">

                Browse the courses currently available on Vidora.

              </p>

              <input

                className="search-input"

                value={search}

                onChange={(event) => setSearch(event.target.value)}

                placeholder="Search by course title, category, or description..."

                aria-label="Search courses"

              />

              {coursesLoading && (

                <p className="muted">Loading courses...</p>

              )}

              {coursesError && (

                <p role="alert" className="muted">

                  Could not load courses: {coursesError}

                </p>

              )}

              {!coursesLoading &&

                !coursesError &&

                filteredCourses.length === 0 && (

                  <p className="muted">

                    {courses.length === 0

                      ? "No courses are available yet."

                      : "No courses match your search."}

                  </p>

                )}

              <div className="course-grid subpage-courses">

                {filteredCourses.map((course) => (

                  <CourseCard

                    key={course.id}

                    course={course}

                    onStart={() => openCourse(course)}

                  />

                ))}

              </div>

            </section>

          )}

          {coursePageView === "details" && selectedCourse && (

            <section className="subpage">

              <button

                className="text-button"

                onClick={showCourseCatalogue}

              >

                ← Back to courses

              </button>

              <h1>{selectedCourse.title}</h1>

              <p className="muted">{selectedCourse.description}</p>

              <p>

                <strong>Category:</strong> {selectedCourse.category}

              </p>

              {courseError && <p role="alert">{courseError}</p>}

              {!isEnrolled ? (
                <div className="panel">
                  <h2>Start learning</h2>
                  <p>Enroll in this course to access its lessons and save your progress.</p>
                  <button
                    className="continue-button"
                    onClick={() => void handleEnrollInCourse()}
                    disabled={enrollmentLoading}
                  >
                    {enrollmentLoading ? "Enrolling..." : "Enroll and view lessons"}
                  </button>
                </div>
              ) : (
                <>
                  <h2>Lessons</h2>

                  {currentLesson && (
                    <div className="panel lesson-player">
                      <div className="lesson-player-header" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "0.75rem", flexWrap: "wrap", gap: "0.5rem" }}>
                        <h3 style={{ margin: 0 }}>{currentLesson.title}</h3>
                        <div className="lesson-nav-buttons" style={{ display: "flex", gap: "8px" }}>
                          {previousPlayableLesson && (
                            <button
                              type="button"
                              className="continue-button"
                              style={{ padding: "0.35rem 0.75rem", fontSize: "0.85rem" }}
                              onClick={() => selectLesson(previousPlayableLesson)}
                              title={`Previous: ${previousPlayableLesson.title}`}
                            >
                              ⏮ Previous
                            </button>
                          )}
                          {nextPlayableLesson && (
                            <button
                              type="button"
                              className="continue-button"
                              style={{ padding: "0.35rem 0.75rem", fontSize: "0.85rem" }}
                              onClick={() => selectLesson(nextPlayableLesson)}
                              title={`Next: ${nextPlayableLesson.title}`}
                            >
                              Next ⏭
                            </button>
                          )}
                        </div>
                      </div>
                      {auth && watchQuota && <div className={`watch-quota-bar${watchQuota.remainingSeconds === 0 ? " watch-quota-exhausted" : ""}`}>
                        <div className="watch-quota-copy">
                          <span className="downloads-kicker">DAILY WATCH TIME · {watchQuota.plan}</span>
                          <strong>{watchQuota.remainingSeconds === null ? "Unlimited time remaining" : `${Math.ceil(watchQuota.remainingSeconds / 60)} minutes remaining`}</strong>
                          <small>Resets {formatISTDateTime(watchQuota.nextResetTime)}</small>
                        </div>
                        {watchQuota.limitSeconds !== null && <progress value={Math.min(watchQuota.watchedSeconds, watchQuota.limitSeconds)} max={Math.max(watchQuota.limitSeconds, 1)} aria-label="Daily watch time used" />}
                      </div>}
                      {currentLesson.videoUrl ? (
                        <VideoPlayer
                          key={currentLesson.id}
                          src={currentLesson.videoUrl}
                          title={currentLesson.title}
                          expectedDurationSeconds={currentLesson.durationSec}
                          qualities={currentLesson.qualities}
                          previewThumbnailUrlTemplate={currentLesson.previewThumbnailUrlTemplate}
                          hasStaticThumbnails={currentLesson.hasStaticThumbnails}
                          captionUrl={currentLesson.captionUrl}
                          captionLanguage={currentLesson.captionLanguage}
                          subtitles={currentLesson.subtitles}
                          startAt={currentLesson.progress?.completed ? 0 : (currentLesson.progress?.watchedSeconds ?? 0)}
                          completed={currentLesson.progress?.completed}
                          playbackBlockedMessage={watchLimitReached ? "You’ve reached today’s watch limit. Your viewing allowance resets at midnight IST." : undefined}
                          onProgress={(seconds, mediaDuration) => void saveLessonProgress(currentLesson, seconds, mediaDuration)}
                          onDurationChange={(seconds) => setMediaDurations((current) => ({ ...current, [currentLesson.id]: seconds }))}
                          onEnded={(durationSeconds, mediaDuration) => void saveLessonProgress(currentLesson, durationSeconds, mediaDuration)}
                          onPrevious={previousPlayableLesson ? () => selectLesson(previousPlayableLesson) : undefined}
                          hasPrevious={Boolean(previousPlayableLesson)}
                          onNext={nextPlayableLesson ? () => selectLesson(nextPlayableLesson) : undefined}
                          hasNext={Boolean(nextPlayableLesson)}
                        />
                      ) : currentLesson.youtubeVideoId && isVerifiedMatchingYouTubeVideo(currentLesson.id, currentLesson.youtubeVideoId, currentLesson.youtubeVerified) ? (
                        <YouTubePlayer
                          key={currentLesson.id}
                          videoId={currentLesson.youtubeVideoId}
                          title={currentLesson.title}
                          startAt={currentLesson.progress?.completed ? 0 : (currentLesson.progress?.watchedSeconds ?? 0)}
                          playbackBlockedMessage={watchLimitReached ? "You’ve reached today’s watch limit. Your viewing allowance resets at midnight IST." : undefined}
                          onProgress={(seconds) => void saveLessonProgress(currentLesson, seconds, mediaDurations[currentLesson.id] ?? 0)}
                          onDurationChange={(seconds) => setMediaDurations((current) => ({ ...current, [currentLesson.id]: seconds }))}
                          onEnded={(durationSeconds) => void saveLessonProgress(currentLesson, durationSeconds, mediaDurations[currentLesson.id] ?? durationSeconds)}
                          onNext={nextPlayableLesson ? () => selectLesson(nextPlayableLesson) : undefined}
                        />
                      ) : currentLesson.externalLearningUrl ? (
                        <div>
                          <p className="eyebrow">External learning page</p>
                          <p>This lesson opens on its external learning provider.</p>
                          <a className="continue-button" href={currentLesson.externalLearningUrl} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">Watch lesson</a>
                        </div>
                      ) : (
                        <p>No video or external learning page is configured.</p>
                      )}
                      {currentLesson.progress?.watchedSeconds ? (
                        <p className="muted" style={{ marginTop: "0.5rem" }}>
                          Saved progress: {Math.floor(currentLesson.progress.watchedSeconds / 60)} min
                          {currentLesson.progress.completed ? " · Completed" : ""}
                        </p>
                      ) : null}
                    </div>
                  )}

                  {currentLesson && auth && <LessonComments
                    lessonId={currentLesson.id}
                    courseId={selectedCourse.id}
                    token={auth.token}
                    userId={auth.user.id}
                    email={authenticatedProfile?.id === auth.user.id ? authenticatedProfile.email : auth.user.email}
                    userRole={authenticatedProfile?.id === auth.user.id ? authenticatedProfile.role : auth.user.role}
                  />}

                  {selectedCourse.lessons.length === 0 ? (
                    <p className="muted">No lessons have been added to this course yet.</p>
                  ) : (
                    <div className="panel">
                      <div className="download-quota-bar">
                        <div className="download-quota-main">
                          <span className="download-quota-label">DAILY DOWNLOAD QUOTA</span>
                          <strong>{downloadUsage
                            ? downloadUsage.remaining === null ? "Unlimited" : `${downloadUsage.remaining} remaining today`
                            : downloadUsageLoading ? "Checking allowance…" : "Allowance unavailable"}</strong>
                          {downloadUsageError && <small role="alert" title={downloadUsageError}>Could not refresh your allowance.</small>}
                        </div>
                        <div className="download-quota-plan">
                          <span>Active plan</span>
                          <strong>{downloadUsage?.plan || auth?.user.plan || "FREE"}</strong>
                          {downloadUsageError && auth?.token && <button type="button" className="download-quota-refresh" disabled={downloadUsageLoading} onClick={() => void loadDownloadUsage(auth.token)}>{downloadUsageLoading ? "Retrying…" : "Retry"}</button>}
                        </div>
                      </div>
                      {downloadNotice && <p role="status" style={{ background: "rgba(16, 185, 129, 0.15)", color: "#10b981", padding: "0.5rem 1rem", borderRadius: "6px", margin: "0.5rem 0" }}>{downloadNotice}</p>}
                      {downloadError && <p role="alert" style={{ background: "rgba(239, 68, 68, 0.15)", color: "#ef4444", padding: "0.5rem 1rem", borderRadius: "6px", margin: "0.5rem 0" }}>{downloadError}</p>}
                      {selectedCourse.lessons.map((lesson, index) => {
                        const isMatchingYouTube = Boolean(
                          lesson.youtubeVideoId &&
                          isVerifiedMatchingYouTubeVideo(lesson.id, lesson.youtubeVideoId, lesson.youtubeVerified)
                        );
                        const unavailableReason = getDownloadUnavailableReason(
                          lesson.downloadAvailable,
                          lesson.videoUrl,
                          isMatchingYouTube ? lesson.youtubeVideoId : null,
                          lesson.externalLearningUrl
                        );
                        const isDownloading = downloadingLessonId === lesson.id;
                        const canDl = canDownloadLesson(lesson.downloadAvailable);
                        return (
                          <div key={lesson.id} className="lesson-row">
                            <div className="lesson-row-info">
                              <span className="lesson-index">{index + 1}.</span>
                              <div className="lesson-row-meta">
                                <span className="lesson-title">{lesson.title}</span>
                                <span className="muted lesson-duration">
                                  {getLessonDurationLabel(lesson.videoUrl, mediaDurations[lesson.id], isMatchingYouTube ? lesson.youtubeVideoId : null, lesson.externalLearningUrl)}
                                  {lesson.fileSizeBytes ? ` · ${(lesson.fileSizeBytes / 1024 / 1024).toFixed(1)} MB` : ""}
                                  {lesson.progress?.completed ? " · ✓ Completed" : lesson.progress?.watchedSeconds ? " · In progress" : ""}
                                </span>
                              </div>
                            </div>
                            <div className="lesson-row-actions">
                              {lesson.videoUrl ? (
                                <button
                                  className="continue-button"
                                  onClick={() => selectLesson(lesson)}
                                >
                                  {lesson.progress?.completed
                                    ? "↺ Replay"
                                    : lesson.progress?.watchedSeconds
                                      ? "▶ Resume"
                                      : "▶ Watch Video"}
                                </button>
                              ) : isMatchingYouTube ? (
                                <button
                                  className="continue-button"
                                  onClick={() => selectLesson(lesson)}
                                >
                                  {lesson.progress?.completed
                                    ? "↺ Replay"
                                    : lesson.progress?.watchedSeconds
                                      ? "▶ Resume"
                                      : "▶ Watch on YouTube"}
                                </button>
                              ) : lesson.externalLearningUrl ? (
                                <a
                                  className="continue-button"
                                  href={lesson.externalLearningUrl ?? undefined}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  referrerPolicy="no-referrer"
                                >
                                  ▶ Watch lesson
                                </a>
                              ) : (
                                <button className="continue-button" disabled>
                                  Video unavailable
                                </button>
                              )}

                              {/* Separate button for YouTube ONLY when a verified matching YouTube video exists */}
                              {lesson.videoUrl && isMatchingYouTube ? (
                                <a
                                  className="text-button"
                                  style={{ textDecoration: "none", display: "inline-flex", alignItems: "center", padding: "0.4rem 0.6rem" }}
                                  href={`https://www.youtube.com/watch?v=${encodeURIComponent(lesson.youtubeVideoId!)}`}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  referrerPolicy="no-referrer"
                                  title="Watch this verified lesson on YouTube"
                                >
                                  ▶ Watch on YouTube
                                </a>
                              ) : null}

                              {canDl ? (
                                <button
                                  className="lesson-download-btn available"
                                  disabled={!canDl || isDownloading || downloadUsage?.remaining === 0}
                                  title={isDownloading ? "Starting download..." : "Download authorized MP4 video"}
                                  onClick={() => void handleLessonDownload(lesson.id, lesson.title, selectedCourse.id)}
                                >
                                  {isDownloading
                                    ? "⏳ Preparing…"
                                    : lesson.fileSizeBytes
                                      ? `⬇ Download Video (${(lesson.fileSizeBytes / 1024 / 1024).toFixed(1)} MB)`
                                      : "⬇ Download Video"}
                                </button>
                              ) : isMatchingYouTube && !lesson.videoUrl ? (
                                <span
                                  className="lesson-download-btn unavailable"
                                  title="This lesson is streamed from YouTube. An authorized MP4 video has not been uploaded yet."
                                  style={{ cursor: "not-allowed", display: "inline-flex", alignItems: "center" }}
                                >
                                  ⬇ Offline MP4 not uploaded
                                </span>
                              ) : (
                                <span
                                  className="lesson-download-btn unavailable"
                                  title={unavailableReason ?? "Download unavailable"}
                                  style={{ cursor: "not-allowed", display: "inline-flex", alignItems: "center" }}
                                >
                                  ⬇ Download unavailable
                                </span>
                              )}
                            </div>

                          </div>
                        );
                      })}
                    </div>
                  )}
                </>
              )}

            </section>

          )}

          {active === "Course Details" && !selectedCourse && (
            <section className="subpage">
              <button className="text-button" onClick={showCourseCatalogue}>
                ← Back to courses
              </button>
              {courseError ? (
                <p role="alert">{courseError}</p>
              ) : (
                <p className="muted">Loading course details...</p>
              )}
            </section>
          )}

          {active === "My Learning" && (
            <section className="subpage">
              <div className="eyebrow">
                <span className="live-dot" /> VIDORA WORKSPACE
              </div>
              <h1>My Learning</h1>
              <p className="muted">Continue your enrolled courses and saved progress.</p>
              {myCoursesLoading && <p className="muted">Loading your courses...</p>}
              {myCoursesError && <p role="alert">{myCoursesError}</p>}
              {!myCoursesLoading && !myCoursesError && myCourses.length === 0 && (
                <div className="panel">
                  <p>You are not enrolled in any courses yet.</p>
                  <button className="primary-button" onClick={showCourseCatalogue}>
                    Explore courses
                  </button>
                </div>
              )}
              <div className="course-grid">
                {myCourses.map((course) => {
                  const completed = course.lessons.filter((lesson) => lesson.progress?.completed).length;
                  const resumable = course.lessons.find((lesson) => !lesson.progress?.completed && (lesson.videoUrl || lesson.youtubeVideoId)) ??
                    course.lessons.find((lesson) => lesson.videoUrl || lesson.youtubeVideoId);
                  return (
                    <article className="panel" key={course.id}>
                      <h2>{course.title}</h2>
                      <p>{completed} of {course.lessons.length} lessons completed</p>
                      <button className="continue-button" onClick={() => openEnrolledCourse(course)}>
                        {resumable?.progress?.watchedSeconds ? "Resume learning" : "Continue learning"}
                      </button>
                    </article>
                  );
                })}
              </div>
            </section>
          )}
          {active === "Downloads" && (
            <section className="subpage downloads-page">
              <div className="eyebrow">
                <span className="live-dot" /> VIDORA WORKSPACE
              </div>

              <h1>Downloads</h1>
              <div className="downloads-heading-row">
                <p className="muted">Keep track of your offline lessons, plan allowance, and download history.</p>
                {auth && <button
                  className="continue-button downloads-refresh"
                  onClick={() => void loadDownloadUsage(auth.token)}
                  disabled={downloadUsageLoading}
                >
                  {downloadUsageLoading ? "Refreshing…" : "↻ Refresh allowance"}
                </button>}
              </div>

              {!auth ? (
                <div className="panel downloads-empty-state">
                  <span className="downloads-empty-icon" aria-hidden="true">↓</span>
                  <h2>Your offline library</h2>
                  <p>Sign in to see your plan allowance and saved lesson downloads.</p>
                </div>
              ) : (
                <>
                  {downloadUsageError && <p role="alert" className="checkout-error">{downloadUsageError}</p>}
                  {downloadUsageLoading && !downloadUsage && <p role="status" className="muted">Loading your download allowance…</p>}
                  {downloadUsage && <section className="panel downloads-overview" aria-labelledby="downloads-overview-title">
                    <div className="downloads-overview-header">
                      <div>
                        <span className="downloads-kicker">CURRENT MEMBERSHIP</span>
                        <h2 id="downloads-overview-title">{downloadUsage.plan} plan</h2>
                        <p>{downloadUsage.expiresAt
                          ? `Access until ${formatISTDateTime(downloadUsage.expiresAt)}`
                          : downloadUsage.plan === "FREE" ? "Your learning space, ready to explore." : "Active plan access"}</p>
                      </div>
                      <span className={`plan-status-pill plan-status-${downloadUsage.plan.toLowerCase()}`}>{downloadUsage.plan}</span>
                    </div>

                    <div className="downloads-quota-grid">
                      <article className="quota-card">
                        <div className="quota-card-heading"><span>Today</span><span className="quota-card-icon" aria-hidden="true">◷</span></div>
                        <strong>{downloadUsage.remaining === null ? "Unlimited" : downloadUsage.remaining}</strong>
                        <small>{downloadUsage.remaining === null ? "downloads remaining" : `of ${downloadUsage.limit ?? 0} downloads remaining`}</small>
                        {downloadUsage.limit !== null && <progress value={Math.min(downloadUsage.used, downloadUsage.limit)} max={Math.max(downloadUsage.limit, 1)} aria-label="Daily download usage" />}
                        <span className="quota-card-footnote">{downloadUsage.used} used today</span>
                      </article>
                      <article className="quota-card">
                        <div className="quota-card-heading"><span>This month</span><span className="quota-card-icon monthly" aria-hidden="true">▦</span></div>
                        <strong>{downloadUsage.monthlyQuota?.remaining === null
                          ? "Unlimited"
                          : downloadUsage.monthlyQuota?.remaining ?? "—"}</strong>
                        <small>{downloadUsage.monthlyQuota?.allowed === null
                          ? "downloads remaining"
                          : `of ${downloadUsage.monthlyQuota?.allowed ?? "—"} downloads remaining`}</small>
                        {downloadUsage.monthlyQuota?.allowed !== null && downloadUsage.monthlyQuota?.allowed !== undefined && <progress value={Math.min(downloadUsage.monthlyQuota.consumed, downloadUsage.monthlyQuota.allowed)} max={Math.max(downloadUsage.monthlyQuota.allowed, 1)} aria-label="Monthly download usage" />}
                        <span className="quota-card-footnote">{downloadUsage.monthlyQuota?.consumed ?? 0} used this month</span>
                      </article>
                    </div>

                    <div className="downloads-overview-footer">
                      <div className="downloads-reset-note">
                        <span className="status-dot" aria-hidden="true" />
                        <span>Daily allowance resets <strong>{downloadUsage.nextResetTime ? formatISTDateTime(downloadUsage.nextResetTime) : "at midnight IST"}</strong></span>
                      </div>
                      {downloadUsage.remaining === 0 && <p className="quota-limit-note">You’ve reached today’s download limit. Your allowance refreshes tomorrow.</p>}
                      <button className="continue-button" onClick={() => navigateToSection("Subscriptions")}>Compare plans <span aria-hidden="true">→</span></button>
                    </div>
                  </section>}
                </>
              )}
              {auth && (
                <div className="panel downloads-courses-panel">
                  <div className="section-heading downloads-section-heading">
                    <div><span className="downloads-kicker">AVAILABLE OFFLINE</span><h2>Download course lessons</h2></div>
                    <p>Authorized lesson videos count toward your daily and monthly allowance.</p>
                  </div>
                  {myCoursesLoading && <p>Loading your courses...</p>}
                  {myCoursesError && <p role="alert">{myCoursesError}</p>}
                  {!myCoursesLoading && !myCoursesError && myCourses.length === 0 && <p>Enroll in a course to access its downloadable lessons.</p>}
                  {myCourses.map((course) => {
                    const downloadableLessons = course.lessons.filter((lesson) => canDownloadLesson(lesson.downloadAvailable));
                    const nonDownloadable = course.lessons.filter((lesson) => !canDownloadLesson(lesson.downloadAvailable));
                    return (
                      <div key={course.id} className="download-course-group">
                        <div className="download-course-header">
                          <h3>{course.title}</h3>
                          <span className="muted download-count-badge">
                            {downloadableLessons.length} of {course.lessons.length} lesson{course.lessons.length !== 1 ? "s" : ""} downloadable
                          </span>
                        </div>
                        {course.lessons.length === 0 && (
                          <p className="muted">No lessons in this course yet.</p>
                        )}
                        {downloadableLessons.map((lesson) => (
                          <div className="lesson-row download-lesson-row" key={lesson.id}>
                            <div className="lesson-row-meta">
                              <span className="lesson-title">{lesson.title}</span>
                              <span className="muted lesson-duration">
                                {getLessonDurationLabel(lesson.videoUrl, mediaDurations[lesson.id], lesson.youtubeVideoId, lesson.externalLearningUrl)}
                                {lesson.fileSizeBytes ? ` · ${(lesson.fileSizeBytes / 1024 / 1024).toFixed(1)} MB` : ""}
                              </span>
                            </div>
                            <button
                              className="lesson-download-btn available"
                              disabled={downloadingLessonId === lesson.id || downloadUsage?.remaining === 0}
                              onClick={() => void handleLessonDownload(lesson.id, lesson.title, course.id)}
                            >
                              {downloadingLessonId === lesson.id
                                ? "⏳ Preparing…"
                                : lesson.fileSizeBytes
                                  ? `⬇ Download Video (${(lesson.fileSizeBytes / 1024 / 1024).toFixed(1)} MB)`
                                  : "⬇ Download Video"}
                            </button>
                          </div>
                        ))}
                        {downloadableLessons.length === 0 && (
                          <p className="muted">No downloadable video lessons in this course yet.</p>
                        )}
                        {nonDownloadable.map((lesson) => (
                          <div className="lesson-row download-lesson-row muted" key={lesson.id} style={{ opacity: 0.65 }}>
                            <span className="lesson-title">{lesson.title}</span>
                            <span className="muted" style={{ fontSize: "0.85rem" }}>
                              {lesson.youtubeVideoId ? "YouTube stream (offline MP4 upload required)" : "Offline download unavailable"}
                            </span>
                          </div>
                        ))}
                      </div>
                    );
                  })}
                </div>
              )}
              {auth && <DownloadHistory token={auth.token} refreshKey={downloadHistoryRefreshKey} />}
            </section>
          )}
{active === "Subscriptions" && (

            <section className="subpage">

              <div className="eyebrow">

                <span className="live-dot" /> VIDORA WORKSPACE

              </div>

              <h1>Choose your plan</h1>

              <p className="muted">

                Unlock the course library and offline allowance that fit the way you learn.

              </p>
              <p className="subscription-entitlements-note">Daily viewing allowances reset at midnight IST. Cloudinary videos are resized to your plan. Local lessons include 480p and 720p versions for capped playback.</p>

              {subscriptionSyncError && <p id="subscription-sync-error" role="alert">
                Could not refresh the current subscription: {subscriptionSyncError}{" "}
                <button type="button" onClick={() => {
                  setSubscriptionSyncing(true);
                  setSubscriptionSyncError("");
                  setCheckoutError("");
                  setSubscriptionRefreshKey((revision) => revision + 1);
                }}>Retry status check</button>
              </p>}
              {subscriptionSyncing && <p id="subscription-sync-status" role="status">Checking your current subscription before enabling plan selection.</p>}
              {checkoutPlan && <p id="checkout-progress" role="status" className="checkout-progress">Preparing secure checkout for your {checkoutPlan} plan.</p>}
              {checkoutError && <p role="alert" className="checkout-error">{checkoutError}</p>}
              {plansLoading && <p role="status">Loading current plan and price information…</p>}
              {plansError && <p role="alert">{plansError} <button type="button" onClick={() => setPlansRevision((revision) => revision + 1)}>Retry plans</button></p>}
              <div className="subscription-toolbar">
                <p className="current-plan" aria-live="polite">
                  <span className="plan-current-indicator" aria-hidden="true" />
                  Current plan <strong>{currentSubscriptionPlan}</strong>
                </p>
                <label className="billing-period-control" htmlFor="billing-period">
                  <span>Billing period</span>
                  <select id="billing-period" value={billingPeriod} disabled={plansLoading || Boolean(plansError)} onChange={(event) => {
                    setBillingPeriod(event.target.value as "MONTHLY" | "QUARTERLY" | "YEARLY");
                    setCheckoutError("");
                  }}>
                    <option value="MONTHLY">Monthly</option>
                    <option value="QUARTERLY">Quarterly · save 10%</option>
                    <option value="YEARLY">Yearly · save 20%</option>
                  </select>
                </label>
              </div>
              <div className="plans-grid">

                {!plansLoading && !plansError && plans.map((plan) => {
                  const billingOption = plan.billingOptions.find((option) => option.period === billingPeriod);
                  const periodPrice = plan.id === "FREE" ? 0 : billingOption ? Math.round(billingOption.amountPaise / 100) : null;
                  const monthlyDownloads = plan.downloadsPerMonth;
                  const isFeaturedPlan = plan.id === "SILVER";
                  const isPlanCurrent = plan.id === currentSubscriptionPlan;
                  const currentPlanAction = getCurrentPlanAction(plan.id, currentSubscriptionPlan);

                  return (

                  <article className={`plan-card plan-card-${plan.id.toLowerCase()}${isFeaturedPlan ? " plan-card-featured" : ""}${isPlanCurrent ? " plan-card-current" : ""}`} key={plan.name}>

                    {isFeaturedPlan && !isPlanCurrent && <span className="plan-recommendation">Popular choice</span>}
                    {isPlanCurrent && <span className="plan-selected-label">Your plan</span>}

                    <div className="plan-card-title-row"><span className="plan-spark" aria-hidden="true">✦</span><h2>{plan.name}</h2></div>

                    <h3>

                      {periodPrice === null ? "Unavailable" : `₹${periodPrice.toLocaleString("en-IN")}`}

                      <small> / {billingPeriod.toLowerCase()}</small>

                    </h3>

                    <ul className="plan-feature-list">
                      <li><span className="plan-feature-check" aria-hidden="true">✓</span><span>{plan.downloadsPerDay === null ? "Unlimited daily downloads" : `${plan.downloadsPerDay} lesson downloads each day`}</span></li>
                      <li><span className="plan-feature-check" aria-hidden="true">✓</span><span>{monthlyDownloads === null ? "Unlimited monthly downloads" : `${monthlyDownloads} lesson downloads each month`}</span></li>
                      <li><span className="plan-feature-check" aria-hidden="true">✓</span><span>{formatDailyWatchLimit(planDailyWatchMinutes(plan))} daily watch time</span></li>
                      <li><span className="plan-feature-check" aria-hidden="true">✓</span><span>Up to {plan.maxStreamingQuality} on adaptive streams</span></li>
                      <li><span className="plan-feature-check" aria-hidden="true">✓</span><span>Courses through {plan.name} tier</span></li>
                      {plan.adFree !== false && <li><span className="plan-feature-check" aria-hidden="true">✓</span><span>Ad-free viewing</span></li>}
                      <li><span className="plan-feature-check" aria-hidden="true">✓</span><span>Download history saved to your profile</span></li>
                    </ul>

                    <button

                      className={`continue-button${isFeaturedPlan && !isPlanCurrent ? " plan-primary-button" : ""}`}

                      onClick={() => void handleChoosePlan(plan.id)}
                      disabled={plansLoading || Boolean(plansError) || subscriptionSyncing || Boolean(subscriptionSyncError) || checkoutPlan !== null || currentPlanAction.disabled || (plan.id !== "FREE" && !billingOption)}
                      aria-busy={subscriptionSyncing}
                      aria-describedby={subscriptionSyncing
                        ? "subscription-sync-status"
                        : subscriptionSyncError
                          ? "subscription-sync-error"
                          : checkoutPlan === plan.id ? "checkout-progress" : undefined}

                    >
                      {subscriptionSyncing
                        ? "Checking subscription..."
                        : subscriptionSyncError
                          ? "Plan check required"
                        : isPlanCurrent
                        ? currentPlanAction.label
                        : plan.id === "FREE"
                          ? checkoutPlan === "FREE" ? "Switching..." : "Switch to Free at expiry"
                          : checkoutPlan === plan.id
                            ? "Preparing checkout…"
                            : "Choose Plan"}
                    </button>

                  </article>

                );
                })}

              </div>

              {!plansLoading && !plansError && plans.length > 0 && <section className="panel plan-comparison" aria-labelledby="plan-comparison-title">
                <div className="section-heading">
                  <div><span className="downloads-kicker">AT A GLANCE</span><h2 id="plan-comparison-title">Compare membership benefits</h2></div>
                  <p>Every paid plan includes access to lower course tiers.</p>
                </div>
                <div className="plan-comparison-scroll">
                  <table>
                    <thead><tr><th scope="col">Included</th>{plans.map((plan) => <th scope="col" key={plan.id}>{plan.name}</th>)}</tr></thead>
                    <tbody>
                      <tr><th scope="row">Course library</th>{plans.map((plan) => <td key={plan.id}>{plans.filter((tier) => tier.rank <= plan.rank).map((tier) => tier.name).join(" + ")}</td>)}</tr>
                      <tr><th scope="row">Daily downloads</th>{plans.map((plan) => <td key={plan.id}>{plan.downloadsPerDay === null ? "Unlimited" : plan.downloadsPerDay}</td>)}</tr>
                      <tr><th scope="row">Monthly downloads</th>{plans.map((plan) => <td key={plan.id}>{plan.downloadsPerMonth === null ? "Unlimited" : plan.downloadsPerMonth}</td>)}</tr>
                      <tr><th scope="row">Daily watch time</th>{plans.map((plan) => <td key={plan.id}>{formatDailyWatchLimit(planDailyWatchMinutes(plan))}</td>)}</tr>
                      <tr><th scope="row">Adaptive stream ceiling</th>{plans.map((plan) => <td key={plan.id}>{plan.maxStreamingQuality}</td>)}</tr>
                      <tr><th scope="row">Premium course access</th>{plans.map((plan) => <td key={plan.id}>Through {plan.name}</td>)}</tr>
                      <tr><th scope="row">Ad-free viewing</th>{plans.map((plan) => <td key={plan.id}>{plan.adFree === false ? "Not included" : "Included"}</td>)}</tr>
                      <tr><th scope="row">Download history</th>{plans.map((plan) => <td key={plan.id}><span className="comparison-check" aria-label="Included">✓</span></td>)}</tr>
                    </tbody>
                  </table>
                </div>
              </section>}

              {auth && <SubscriptionHistory key={subscriptionRefreshKey} token={auth.token} />}
            </section>

          )}

          {active === "Security" && auth && (
            <SecurityPage token={auth.token} themePreference={themePreference} onTheme={setPreferredTheme} onProfile={(name) => {
                setAuth((current) => {
                  if (!current) return current;
                  const updated = { ...current, user: { ...current.user, name } };
                  sessionStorage.setItem("vidora-auth", JSON.stringify(updated));
                  return updated;
                });
              }} />
          )}
          {active === "Live Classes" && (auth
            ? <Suspense fallback={<section className="subpage calls-loading" role="status"><h1>Loading live classes</h1><p>Preparing your secure meeting tools…</p></section>}>
                <CallsPage token={auth.token} userId={auth.user.id} userName={auth.user.name} />
              </Suspense>
            : <section className="subpage"><h1>Live classes</h1><p>Please sign in to start or join a call.</p></section>)}

          {active === "Project Tracker" && <ProjectDashboard />}

          <footer>

            © 2026 Vidora <span>Learn without limits.</span>

          </footer>

        </div>

      </main>

    </div>

  );

}
