import { useEffect, useMemo, useRef, useState } from "react";

import type React from "react";

import { API_BASE_URL, apiFetch, checkBackendHealth, getCourses } from "./services/api";
import { getAuthorizedDownloadUrl } from "./services/downloadUrl";
import { isCurrentSubscriptionSnapshot, persistSubscriptionPlan } from "./services/subscriptionState";
import { getCheckoutStartError, isValidTestCheckoutOrder } from "./services/subscriptionCheckout";
import AuthScreen from "./AuthScreen";
import LessonComments from "./components/LessonComments";
import DownloadHistory from "./components/DownloadHistory";
import SubscriptionHistory from "./components/SubscriptionHistory";
import SecurityDashboard from "./components/SecurityDashboard";
import MentionNotifications from "./components/MentionNotifications";
import VideoPlayer from "./components/video/VideoPlayer";
import YouTubePlayer from "./components/video/YouTubePlayer";
import { getLessonDurationLabel } from "./components/video/mediaDuration";
import { canDownloadLesson, findLessonById, findNextPlayableLesson, getDownloadUnavailableReason, getLessonContentAction } from "./components/video/lessonContent";
import CallsPage from "./pages/CallsPage";
import ProjectDashboard from "./pages/ProjectDashboard";
import {
  getCoursePageView,
  parseCourseRoute,
  readCourseRouteFromStorage,
  resolveResumableLesson,
  saveCourseRouteToStorage,
  syncBrowserCourseRoute,
} from "./courseNavigation";
import { normalizeThemePreference, readThemePreference, resolveDarkMode, saveThemePreference, type ThemePreference } from "./services/themePreference";

type Lesson = {

  id: string;

  title: string;

  position: number;

  durationSec?: number;
  videoUrl?: string | null;
  downloadAvailable?: boolean;
  youtubeVideoId?: string | null;
  externalLearningUrl?: string | null;
  captionUrl?: string | null;
  captionLanguage?: string | null;
  progress?: {
    watchedSeconds: number;
    completed: boolean;
    lastWatchedAt: string | null;
  };

};

type SubscriptionPlanView = { id: string; name: string; amountPaise: number; downloadsPerDay: number | null; billingOptions: Array<{ period: string; amountPaise: number; months: number }> };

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
    const route = parseCourseRoute(window.location.search);
    const storedRoute = readCourseRouteFromStorage(window.sessionStorage);
    if (route.courseId || storedRoute?.courseId) return "Course Details";
    const section = route.section ?? window.sessionStorage.getItem("vidora-section");
    if (section && navItems.some((item) => item.name === section)) return section;
    return "Dashboard";
  });

  const [search, setSearch] = useState("");

  const [themePreference, setThemePreference] = useState<ThemePreference>(() => {
    if (typeof window === "undefined") return "AUTO";
    const stored = readThemePreference(window.localStorage);
    if (stored) return stored;
    try {
      const authState = JSON.parse(window.sessionStorage.getItem("vidora-auth") ?? "null") as { themePreference?: unknown; theme?: unknown } | null;
      return normalizeThemePreference(authState?.themePreference) ?? normalizeThemePreference(authState?.theme) ?? "AUTO";
    } catch { return "AUTO"; }
  });
  const [systemDark, setSystemDark] = useState(() => typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  const dark = resolveDarkMode(themePreference, systemDark);
  const [themeError, setThemeError] = useState("");
  const [themeSaving, setThemeSaving] = useState(false);
  const [billingPeriod, setBillingPeriod] = useState<"MONTHLY" | "QUARTERLY" | "YEARLY">("MONTHLY");
  const [plans, setPlans] = useState<SubscriptionPlanView[]>([]);
  useEffect(() => { void apiFetch("/subscriptions/plans").then((response) => setPlans((response as { data: SubscriptionPlanView[] }).data)).catch(() => setPlans([])); }, []);

  const [backendStatus, setBackendStatus] =

    useState("Checking backend...");

  const [courses, setCourses] = useState<Course[]>([]);

  const [coursesLoading, setCoursesLoading] = useState(true);

  const [coursesError, setCoursesError] = useState("");

  const [auth, setAuth] = useState<{ user: { id: string; name: string; username?: string; email: string; plan: string }; token: string; theme?: "LIGHT" | "DARK"; themePreference?: ThemePreference } | null>(() => {
  try { return JSON.parse(sessionStorage.getItem("vidora-auth") ?? "null"); }
  catch { return null; }
});
  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const update = () => setSystemDark(media.matches);
    update();
    if (media.addEventListener) media.addEventListener("change", update);
    else media.addListener(update);
    return () => {
      if (media.removeEventListener) media.removeEventListener("change", update);
      else media.removeListener(update);
    };
  }, []);
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? "dark" : "light";
  }, [dark]);
  const [subscriptionSyncError, setSubscriptionSyncError] = useState("");
  const [subscriptionSyncing, setSubscriptionSyncing] = useState(false);
  const [checkoutPlan, setCheckoutPlan] = useState<string | null>(null);
  const [checkoutError, setCheckoutError] = useState("");
  const subscriptionRevisionRef = useRef(0);
  const [subscriptionRefreshKey, setSubscriptionRefreshKey] = useState(0);
  useEffect(() => {
    if (!auth?.token) {
      setSubscriptionSyncError("");
      setSubscriptionSyncing(false);
      return;
    }
    let active = true;
    const requestRevision = subscriptionRevisionRef.current;
    setSubscriptionSyncing(true);
    void apiFetch("/subscriptions/me", auth.token)
      .then((response) => {
        const plan = (response as { data?: { plan?: unknown } }).data?.plan;
        if (active && isCurrentSubscriptionSnapshot(requestRevision, subscriptionRevisionRef.current) && typeof plan === "string" && plan) {
          setAuth((current) => {
            if (!current || current.token !== auth.token) return current;
            return persistSubscriptionPlan(current, plan, sessionStorage);
          });
          setSubscriptionSyncError("");
        }
      })
      .catch((cause: unknown) => {
        if (active) setSubscriptionSyncError(cause instanceof Error ? cause.message : "Unable to refresh your current subscription.");
      })
      .finally(() => { if (active) setSubscriptionSyncing(false); });
    return () => { active = false; };
  }, [auth?.token]);
  type DownloadUsage = {
    plan: "FREE" | "BRONZE" | "SILVER" | "GOLD";
    used: number;
    limit: number | null;
    remaining: number | null;
    expiresAt: string | null;
  };

  const [downloadUsage, setDownloadUsage] =
    useState<DownloadUsage | null>(null);
  const [downloadUsageLoading, setDownloadUsageLoading] = useState(false);
  const [downloadUsageError, setDownloadUsageError] = useState("");
  const [myCourses, setMyCourses] = useState<Course[]>([]);
  const [myCoursesLoading, setMyCoursesLoading] = useState(false);
  const [myCoursesError, setMyCoursesError] = useState("");
  const [downloadingLessonId, setDownloadingLessonId] =
    useState<string | null>(null);

const applyThemePreference = (preference: ThemePreference) => {
  setThemePreference(preference);
  saveThemePreference(window.localStorage, preference);
  if (auth) {
    const updated = { ...auth, themePreference: preference, theme: resolveDarkMode(preference, systemDark) ? "DARK" as const : "LIGHT" as const };
    setAuth(updated);
    sessionStorage.setItem("vidora-auth", JSON.stringify(updated));
  }
};
const setPreferredTheme = async (preference: ThemePreference) => {
  if (themeSaving) return;
  const previous = themePreference;
  setThemeError("");
  if (!auth?.token) {
    applyThemePreference(preference);
    return;
  }
  setThemeSaving(true);
  applyThemePreference(preference);
  try {
    const result = await apiFetch("/security/theme", auth.token, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ theme: preference }),
    }) as { data: { preference: ThemePreference } };
    applyThemePreference(result.data.preference);
  } catch (cause) {
    applyThemePreference(previous);
    setThemeError(cause instanceof Error ? cause.message : "Unable to save theme preference.");
  } finally {
    setThemeSaving(false);
  }
};
  const [selectedCourse, setSelectedCourse] =
    useState<Course | null>(null);
  const [isEnrolled, setIsEnrolled] = useState(false);
  const [enrollmentLoading, setEnrollmentLoading] = useState(false);
  const [courseError, setCourseError] = useState("");
  const [currentLesson, setCurrentLesson] = useState<Lesson | null>(null);
  const coursePageView = getCoursePageView(active, selectedCourse !== null);
  const [mediaDurations, setMediaDurations] = useState<Record<string, number>>({});
  const nextPlayableLesson = selectedCourse && currentLesson
    ? findNextPlayableLesson(selectedCourse.lessons, currentLesson.id)
    : null;
  const progressSaveQueueRef = useRef(new Map<string, { latestSeconds: number | null; inFlight: boolean }>());

  function selectLesson(lesson: Lesson | null) {
    setCurrentLesson(lesson);
    if (selectedCourse) {
      syncBrowserCourseRoute({ courseId: selectedCourse.id, lessonId: lesson?.id }, window.history, window.location);
      saveCourseRouteToStorage(window.sessionStorage, { courseId: selectedCourse.id, lessonId: lesson?.id });
    }
  }

  function showCourseCatalogue() {
    setActive("Explore Courses");
    setSelectedCourse(null);
    setCurrentLesson(null);
    setIsEnrolled(false);
    setCourseError("");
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
    syncBrowserCourseRoute({ courseId: null, lessonId: null, section: sectionName }, window.history, window.location);
    saveCourseRouteToStorage(window.sessionStorage, { courseId: null, lessonId: null });
    if (typeof window !== "undefined") {
      window.sessionStorage.setItem("vidora-section", sectionName);
    }
  }

  const handleLogout = () => {
    setAuth(null);
    sessionStorage.removeItem("vidora-auth");
    setSelectedCourse(null);
    setCurrentLesson(null);
    setIsEnrolled(false);
    saveCourseRouteToStorage(sessionStorage, { courseId: null, lessonId: null });
    sessionStorage.removeItem("vidora-section");
    syncBrowserCourseRoute({ courseId: null, lessonId: null }, window.history, window.location);
  };

  useEffect(() => {
    if (!auth?.token) return;
    const route = parseCourseRoute(typeof window !== "undefined" ? window.location.search : "");
    const storedRoute = typeof window !== "undefined" ? readCourseRouteFromStorage(window.sessionStorage) : null;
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
        const nextActive = route.section && navItems.some((n) => n.name === route.section) ? route.section : "Dashboard";
        setActive(nextActive);
        setSelectedCourse(null);
        setCurrentLesson(null);
        setIsEnrolled(false);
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

  const handleLessonDownload = async (lessonId: string) => {
    if (!auth?.token) {
      window.alert("Please log in to download lessons.");
      return;
    }

    const downloadWindow = window.open("about:blank", "_blank");
    if (!downloadWindow) {
      window.alert("Allow pop-ups for Vidora to download this lesson.");
      return;
    }
    downloadWindow.opener = null;
    setDownloadingLessonId(lessonId);

    try {
      const result = (await apiFetch(
        `/downloads/${encodeURIComponent(lessonId)}`,
        auth.token,
        { method: "POST" },
      )) as { data?: { downloadUrl?: string } };

      const downloadUrl = result.data?.downloadUrl;

      if (!downloadUrl) {
        throw new Error("The server did not return a download URL.");
      }

      const authorizedUrl = getAuthorizedDownloadUrl(downloadUrl);
      if (downloadWindow.closed) {
        throw new Error("The download window was closed before the download started.");
      }
      downloadWindow.location.replace(authorizedUrl);
      await loadDownloadUsage(auth.token);
    } catch (error) {
      downloadWindow.close();
      window.alert(
        error instanceof Error
          ? error.message
          : "Unable to download this lesson.",
      );

      await loadDownloadUsage(auth.token);
    } finally {
      setDownloadingLessonId(null);
    }
  };
  useEffect(() => {
    if (active === "Downloads" && auth?.token) {
      void loadDownloadUsage(auth.token);
    } else if (!auth) {
      setDownloadUsage(null);
    }
  }, [active, auth?.token]);

  useEffect(() => {
    if ((active !== "My Learning" && active !== "Downloads") || !auth?.token) {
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

  async function saveLessonProgress(lesson: Lesson, watchedSeconds: number) {
    if (!auth?.token || !Number.isFinite(watchedSeconds) || watchedSeconds < 0) return;
    const queues = progressSaveQueueRef.current;
    const pending = queues.get(lesson.id) ?? { latestSeconds: null, inFlight: false };
    pending.latestSeconds = Math.floor(watchedSeconds);
    if (pending.inFlight) {
      queues.set(lesson.id, pending);
      return;
    }

    pending.inFlight = true;
    queues.set(lesson.id, pending);
    try {
      while (pending.latestSeconds !== null) {
        const position = pending.latestSeconds;
        pending.latestSeconds = null;
        try {
          const result = await apiFetch(
            `/courses/lessons/${encodeURIComponent(lesson.id)}/progress`,
            auth.token,
            {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ watchedSeconds: position }),
            },
          ) as { data: NonNullable<Lesson["progress"]> };
          const progress = result?.data;
          if (!progress || typeof progress.watchedSeconds !== "number" || typeof progress.completed !== "boolean") {
            throw new Error("The server returned an invalid lesson progress response.");
          }
          setSelectedCourse((course) => course ? {
            ...course,
            lessons: course.lessons.map((item) => item.id === lesson.id ? { ...item, progress } : item),
          } : course);
          setCurrentLesson((current) => current?.id === lesson.id ? { ...current, progress } : current);
        } catch (error) {
          setCourseError(error instanceof Error ? error.message : "Could not save lesson progress.");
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

    setCheckoutPlan(plan);
    setCheckoutError("");
    try {
      if (plan === "FREE") {
        if (!window.confirm("Switch to the Free plan? Your paid access will continue until its expiry date.")) return;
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
      // First try to create a Razorpay order (only works when Razorpay keys are configured)
      const orderResponse = await fetch(`${API_BASE_URL}/subscriptions/orders`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${auth.token}`,
        },
        body: JSON.stringify({ plan, billingPeriod: period }),
      });
      const orderResult = await orderResponse.json() as { success?: boolean; message?: string; data?: unknown };
      const orderData = orderResult?.data;

      if (orderResponse.ok && orderResult?.success && isValidTestCheckoutOrder(orderData)) {
        // Razorpay is configured — open the payment sheet
        type CheckoutOptions = {
          key: string; amount: number; currency: string; name: string;
          description: string; order_id: string;
          prefill: { name: string; email: string };
          handler: (payment: { razorpay_payment_id: string; razorpay_order_id: string; razorpay_signature: string }) => void;
          modal?: { ondismiss?: () => void };
        };
        type CheckoutConstructor = new (options: CheckoutOptions) => {
          open: () => void;
          on: (event: "payment.failed", handler: () => void) => void;
        };
        let Checkout = (window as unknown as { Razorpay?: CheckoutConstructor }).Razorpay;
        if (!Checkout) {
          await new Promise<void>((resolve, reject) => {
            const script = document.createElement("script");
            script.src = "https://checkout.razorpay.com/v1/checkout.js";
            script.onload = () => resolve();
            script.onerror = () => reject(new Error("Could not load Razorpay Checkout."));
            document.body.appendChild(script);
          });
          Checkout = (window as unknown as { Razorpay?: CheckoutConstructor }).Razorpay;
        }
        if (!Checkout) throw new Error("Razorpay Checkout is unavailable.");
        const order = orderData;
        const checkout = new Checkout({
          key: order.keyId, amount: order.amount, currency: order.currency,
          name: "Vidora", description: `${plan} subscription`, order_id: order.orderId,
          prefill: { name: auth.user.name, email: auth.user.email },
          modal: { ondismiss: () => window.alert("Checkout was closed. Choose the same plan to retry.") },
          handler: (payment) => {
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
              setAuth((current) => persistSubscriptionPlan(current, verified!.data.plan, sessionStorage));
              setSubscriptionRefreshKey((revision) => revision + 1);
              window.alert(`✓ ${verified.data.plan} plan activated!`);
              navigateToSection("Subscriptions");
            })().catch(() => window.alert("Payment confirmation is pending. Do not pay again."));
          },
        });
        checkout.on("payment.failed", () => window.alert("Payment was not confirmed. No subscription access was granted."));
        checkout.open();
        return;
      }

      // Razorpay is not configured (503), so try the explicitly enabled development demo payment.
      if (orderResponse.status === 503) {
        const demoResponse = await fetch(`${API_BASE_URL}/subscriptions/demo-payment`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${auth.token}`,
          },
          body: JSON.stringify({ plan, billingPeriod: period, outcome: "success" }),
        });
        const demoResult = await demoResponse.json() as { success?: boolean; message?: string; data?: { plan: string } };
        if (demoResponse.ok && demoResult.success && demoResult.data?.plan) {
          subscriptionRevisionRef.current += 1;
          setAuth((current) => persistSubscriptionPlan(current, demoResult.data!.plan, sessionStorage));
          setSubscriptionRefreshKey((revision) => revision + 1);
          window.alert(`✓ ${demoResult.data.plan} plan activated! (Demo mode — no real payment)`);
          navigateToSection("Subscriptions");
          return;
        }
        throw new Error(demoResult.message || "Could not activate the demo subscription.");
      }

      setCheckoutError((orderResult?.message as string | undefined) || "Could not create a payment order.");
    } catch (error) {
      setCheckoutError(error instanceof Error ? error.message : "Could not start checkout. Check that the backend is reachable.");
    } finally {
      setCheckoutPlan(null);
    }
  }

  async function testDownloadUsage() {
    if (!auth?.token) {
      alert("Please log in first.");
      return;
    }

    try {
      const response = await fetch(
        `${API_BASE_URL}/downloads/usage`,
        {
          headers: {
            Authorization: `Bearer ${auth.token}`,
          },
        },
      );

      const result = await response.json();

      console.log("Download usage:", response.status, result);
      alert(JSON.stringify(result, null, 2));
    } catch (error) {
      console.error(error);
      alert("Could not connect to the backend.");
    }
  }
  async function testLessonDownload() {
    if (!auth?.token) {
      alert("Please log in first.");
      return;
    }

    const lessonId = "cmv58nseg000kzjykeptvwtd8";

    try {
      const response = await fetch(
        `${API_BASE_URL}/downloads/${lessonId}`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${auth.token}`,
          },
        },
      );

      const result = await response.json();

      console.log("Lesson download:", response.status, result);
      alert(JSON.stringify(result, null, 2));
    } catch (error) {
      console.error(error);
      alert("Could not connect to the backend.");
    }
  }
  if (!auth) {

  return (

    <AuthScreen

      onAuthenticated={(result) => {
        const preference = normalizeThemePreference(result.themePreference) ?? normalizeThemePreference(result.theme) ?? "AUTO";
        const authenticated = { ...result, themePreference: preference };
        setAuth(authenticated);
        sessionStorage.setItem("vidora-auth", JSON.stringify(authenticated));
        setThemePreference(preference);
        saveThemePreference(window.localStorage, preference);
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

        <div className="workspace-label">WORKSPACE</div>

        <nav>

          {navItems.map((item) => (

            <button

              key={item.name}

              className={`nav-item ${

                active === item.name ? "active" : ""

              }`}

              onClick={() => {
                navigateToSection(item.name);
              }}

            >

              <span className="nav-icon">{item.icon}</span>

              {item.name}

            </button>

          ))}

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

          <div className="top-actions">

            <button

              className="theme-button"
              disabled={themeSaving}

              onClick={() => void setPreferredTheme(dark ? "LIGHT" : "DARK")}

            >

              {dark ? "☀ Light mode" : "☾ Dark mode"}

            </button>

            {themeError && <span role="alert" className="theme-error">{themeError}</span>}



            <MentionNotifications token={auth?.token} />

            <div

                className="avatar small"

                title={auth?.user.email || "User profile"}

                aria-label={`Profile of ${auth?.user.name || "User"}`}

              >

                {auth?.user.name?.trim().charAt(0).toUpperCase() || "U"}

              </div>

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

                  <strong>—</strong>

                  <small>Connect your account to track</small>

                </div>

                <div className="stat-card">

                  <div className="stat-icon green">✧</div>

                  <span>Achievements</span>

                  <strong>—</strong>

                  <small>Progress tracking not connected</small>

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

                      <h2>Your weekly goal</h2>

                      <p>Consistency is everything.</p>

                    </div>

                    <span className="goal-icon">✦</span>

                  </div>

                  <div className="goal-number">

                    — <span>/ progress not connected</span>

                  </div>

                  <p className="muted">

                    Your actual learning statistics will appear when lesson

                    progress is connected to your account.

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
                      <h3>{currentLesson.title}</h3>
                      {currentLesson.videoUrl ? (
                                                <VideoPlayer
                          key={currentLesson.id}
                          src={currentLesson.videoUrl}
                          title={currentLesson.title}
                          captionUrl={currentLesson.captionUrl}
                          captionLanguage={currentLesson.captionLanguage}
                          startAt={currentLesson.progress?.watchedSeconds ?? 0}
                          onProgress={(seconds) => void saveLessonProgress(currentLesson, seconds)}
                          onDurationChange={(seconds) => setMediaDurations((current) => ({ ...current, [currentLesson.id]: seconds }))}
                          onEnded={(durationSeconds) => void saveLessonProgress(currentLesson, durationSeconds)}
                          onNext={nextPlayableLesson ? () => selectLesson(nextPlayableLesson) : undefined}
                        />
                      ) : currentLesson.youtubeVideoId ? (
                        <YouTubePlayer
                          key={currentLesson.id}
                          videoId={currentLesson.youtubeVideoId}
                          title={currentLesson.title}
                          startAt={currentLesson.progress?.watchedSeconds ?? 0}
                          onProgress={(seconds) => void saveLessonProgress(currentLesson, seconds)}
                          onDurationChange={(seconds) => setMediaDurations((current) => ({ ...current, [currentLesson.id]: seconds }))}
                          onEnded={(durationSeconds) => void saveLessonProgress(currentLesson, durationSeconds)}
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
                        <p className="muted">
                          Saved progress: {Math.floor(currentLesson.progress.watchedSeconds / 60)} min
                          {currentLesson.progress.completed ? " · Completed" : ""}
                        </p>
                      ) : null}
                    </div>
                  )}

                  {currentLesson && auth && <LessonComments lessonId={currentLesson.id} token={auth.token} userId={auth.user.id} email={auth.user.email} />}

                  {selectedCourse.lessons.length === 0 ? (
                    <p className="muted">No lessons have been added to this course yet.</p>
                  ) : (
                    <div className="panel">
                      {selectedCourse.lessons.map((lesson, index) => {
                        const unavailableReason = getDownloadUnavailableReason(lesson.downloadAvailable, lesson.videoUrl, lesson.youtubeVideoId, lesson.externalLearningUrl);
                        const isDownloading = downloadingLessonId === lesson.id;
                        const canDl = canDownloadLesson(lesson.downloadAvailable);
                        return (
                          <div key={lesson.id} className="lesson-row">
                            <div className="lesson-row-info">
                              <span className="lesson-index">{index + 1}.</span>
                              <div className="lesson-row-meta">
                                <span className="lesson-title">{lesson.title}</span>
                                <span className="muted lesson-duration">
                                  {getLessonDurationLabel(lesson.videoUrl, mediaDurations[lesson.id], lesson.youtubeVideoId, lesson.externalLearningUrl)}
                                  {lesson.progress?.completed ? " · ✓ Completed" : lesson.progress?.watchedSeconds ? " · In progress" : ""}
                                </span>
                              </div>
                            </div>
                            <div className="lesson-row-actions">
                              {getLessonContentAction(lesson.videoUrl, lesson.youtubeVideoId, lesson.externalLearningUrl) === "external-learning" ? (
                                <a className="continue-button" href={lesson.externalLearningUrl ?? undefined} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">▶ Watch lesson</a>
                              ) : getLessonContentAction(lesson.videoUrl, lesson.youtubeVideoId, lesson.externalLearningUrl) === "youtube-video" ? (
                                <button
                                  className="continue-button"
                                  onClick={() => {
                                    const selectedLesson = findLessonById(selectedCourse.lessons, lesson.id);
                                    if (selectedLesson) selectLesson(selectedLesson);
                                  }}
                                >
                                  ▶ Play on YouTube
                                </button>
                              ) : (
                                <button
                                  className="continue-button"
                                  disabled={!lesson.videoUrl}
                                  onClick={() => selectLesson(lesson)}
                                >
                                  {lesson.progress?.completed ? "↺ Replay" : lesson.progress?.watchedSeconds ? "▶ Resume" : lesson.videoUrl ? "▶ Play lesson" : "Video unavailable"}
                                </button>
                              )}

                              <button
                                className={`lesson-download-btn${canDl ? " available" : " unavailable"}`}
                                disabled={!canDl || isDownloading}
                                title={unavailableReason ?? "Download this lesson video"}
                                onClick={() => void handleLessonDownload(lesson.id)}
                              >
                                {isDownloading
                                  ? "⏳ Preparing…"
                                  : canDl
                                    ? "⬇ Download"
                                    : unavailableReason?.includes("YouTube")
                                      ? "⬇ YouTube — not available"
                                      : unavailableReason?.includes("externally")
                                        ? "⬇ External — not available"
                                        : "⬇ Download unavailable"}
                              </button>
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
            <section className="subpage">
              <div className="eyebrow">
                <span className="live-dot" /> VIDORA WORKSPACE
              </div>

              <h1>Downloads</h1>
              <p className="muted">
                Track your daily lesson download allowance.
              </p>

              <div className="panel">
                <h2>
                  Current plan: {downloadUsage?.plan || auth?.user.plan || "FREE"}
                </h2>

                {!auth ? (
                  <p>Please log in to view your download allowance.</p>
                ) : (
                  <>
                    <button
                      className="continue-button"
                      onClick={() => void loadDownloadUsage(auth.token)}
                      disabled={downloadUsageLoading}
                    >
                      {downloadUsageLoading ? "Loading..." : "Refresh usage"}
                    </button>

                    {downloadUsageError && (
                      <p role="alert">{downloadUsageError}</p>
                    )}

                    {downloadUsage && (
                      <>
                        <p>Downloads used today: {downloadUsage.used}</p>
                        <p>
                          Daily limit:{" "}
                          {downloadUsage.limit === null
                            ? "Unlimited"
                            : downloadUsage.limit}
                        </p>
                        <p>
                          Downloads remaining:{" "}
                          {downloadUsage.remaining === null
                            ? "Unlimited"
                            : downloadUsage.remaining}
                        </p>

                        {downloadUsage.expiresAt && (
                          <p>
                            Plan expires:{" "}
                            {new Date(downloadUsage.expiresAt).toLocaleDateString()}
                          </p>
                        )}

                        {downloadUsage.remaining === 0 && (
                          <p>
                            You've reached your daily download limit. Upgrade your plan
                            or try again tomorrow.
                          </p>
                        )}
                      </>
                    )}

                    <button
                      className="continue-button"
                      onClick={() => navigateToSection("Subscriptions")}
                    >
                      View subscription plans ?
                    </button>
                  </>
                )}
              </div>
              {auth && (
                <div className="panel">
                  <h2>Download course lessons</h2>
                  <p>Downloadable lesson videos from your enrolled courses count toward today&apos;s allowance.</p>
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
                            <span className="lesson-title">{lesson.title}</span>
                            <span className="muted lesson-duration">
                              {getLessonDurationLabel(lesson.videoUrl, mediaDurations[lesson.id], lesson.youtubeVideoId, lesson.externalLearningUrl)}
                            </span>
                            <button
                              className="lesson-download-btn available"
                              disabled={downloadingLessonId === lesson.id || downloadUsage?.remaining === 0}
                              onClick={() => void handleLessonDownload(lesson.id)}
                            >
                              {downloadingLessonId === lesson.id ? "⏳ Preparing…" : "⬇ Download"}
                            </button>
                          </div>
                        ))}
                        {downloadableLessons.length === 0 && (
                          <p className="muted">No downloadable video lessons in this course yet.</p>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}              {auth && <DownloadHistory token={auth.token} />}
            </section>
          )}
{active === "Subscriptions" && (

            <section className="subpage">

              <div className="eyebrow">

                <span className="live-dot" /> VIDORA WORKSPACE

              </div>

              <h1>Choose your plan</h1>

              <p className="muted">

                Compare plans and choose a subscription that fits your learning.

              </p>

              {subscriptionSyncError && <p role="alert">Could not refresh the current subscription: {subscriptionSyncError}</p>}
              {subscriptionSyncing && <p role="status">Refreshing current subscription.</p>}
              {checkoutPlan && <p role="status">Activating {checkoutPlan} plan…</p>}
              {checkoutError && <p role="alert" className="checkout-error">{checkoutError}</p>}
              <p className="current-plan" aria-live="polite">
                Current plan: <strong>{auth.user.plan.toUpperCase()}</strong>
              </p>

              <label htmlFor="billing-period">Billing period</label>
              <select id="billing-period" value={billingPeriod} onChange={(event) => setBillingPeriod(event.target.value as "MONTHLY" | "QUARTERLY" | "YEARLY")}>
                <option value="MONTHLY">Monthly</option>
                <option value="QUARTERLY">Quarterly · save 10%</option>
                <option value="YEARLY">Yearly · save 20%</option>
              </select>              <div className="plans-grid">

                {plans.map((plan) => (

                  <article className="plan-card" key={plan.name}>

                    <span className="plan-spark">✦</span>

                    <h2>{plan.name}</h2>

                    <h3>

                      {plan.id === "FREE" ? "INR 0" : `INR ${Math.round((plan.billingOptions.find((option) => option.period === billingPeriod)?.amountPaise ?? 0) / 100)}`}

                      <small> / {billingPeriod.toLowerCase()}</small>

                    </h3>

                    <p>{plan.downloadsPerDay === null ? "Unlimited downloads" : `${plan.downloadsPerDay} downloads/day`}</p>

                    <button

                      className="continue-button"

                      onClick={() => void handleChoosePlan(plan.id)}
                      disabled={subscriptionSyncing || checkoutPlan !== null || plan.id === auth.user.plan.toUpperCase()}

                    >
                      {plan.id === auth.user.plan.toUpperCase()
                        ? "Current plan"
                        : plan.id === "FREE"
                          ? checkoutPlan === "FREE" ? "Switching..." : "Switch to Free at expiry"
                          : checkoutPlan === plan.id
                            ? "Preparing checkout…"
                            : "Choose Plan"}
                    </button>

                  </article>

                ))}

              </div>

              {auth && <SubscriptionHistory key={subscriptionRefreshKey} token={auth.token} />}
            </section>

          )}

          {active === "Security" && auth && (
            <section className="subpage">
              <div className="eyebrow"><span className="live-dot" /> VIDORA WORKSPACE</div>
              <h1>Security and devices</h1>
              <p className="muted">Review login activity and trusted devices. New browsers and network addresses require email verification.</p>
              <SecurityDashboard token={auth.token} onTheme={applyThemePreference} onProfile={(name) => {
                setAuth((current) => {
                  if (!current) return current;
                  const updated = { ...current, user: { ...current.user, name } };
                  sessionStorage.setItem("vidora-auth", JSON.stringify(updated));
                  return updated;
                });
              }} />
            </section>
          )}
                    {active === "Live Classes" && (auth ? <CallsPage token={auth.token} userId={auth.user.id} userName={auth.user.name} /> : <section className="subpage"><h1>Live classes</h1><p>Please sign in to start or join a call.</p></section>)}

          {active === "Project Tracker" && <ProjectDashboard />}

          <footer>

            © 2026 Vidora <span>Learn without limits.</span>

          </footer>

        </div>

      </main>

    </div>

  );

}
