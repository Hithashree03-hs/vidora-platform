
import prisma from "../config/prisma.js";
import jwt from "jsonwebtoken";
import { getAllowedVideoHosts, isDownloadableLessonUrl } from "./lesson-media-config.service.js";
import { getSafeExternalLearningUrl } from "./external-learning.service.js";
import { getSafeYouTubeVideoId } from "./youtube-video.service.js";
import { getLessonCompletionThresholdPercent, hasReachedLessonCompletionThreshold, lessonProgressCoverage } from "./lesson-progress-coverage.js";

export class CourseAccessError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
  ) {
    super(message);
    this.name = "CourseAccessError";
  }
}

const planRank: Record<string, number> = { FREE: 0, BRONZE: 1, SILVER: 2, GOLD: 3 };

export async function getEffectiveUserPlan(userId: string) {
  const active = await prisma.subscription.findFirst({
    where: {
      userId,
      plan: { not: "FREE" },
      status: { in: ["ACTIVE", "CANCELLED"] },
      expiresAt: { gt: new Date() },
    },
    orderBy: { expiresAt: "desc" },
    select: { plan: true },
  });
  return active?.plan ?? "FREE";
}

function hasPlanAccess(userPlan: string, minimumPlan: string) {
  return (planRank[userPlan] ?? 0) >= (planRank[minimumPlan] ?? Number.MAX_SAFE_INTEGER);
}

function createLessonStreamUrl(userId: string, lessonId: string) {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) throw new CourseAccessError("Media access is not configured.", 503);
  const token = jwt.sign({ kind: "lesson-stream", userId, lessonId }, secret, { expiresIn: "1h" });
  const apiRoot = (process.env.API_PUBLIC_URL ?? "http://localhost:5000").replace(/\/$/u, "");
  return `${apiRoot}/api/v1/courses/stream/${encodeURIComponent(token)}`;
}

export async function getPublishedCourses() {
  const courses = await prisma.course.findMany({
    where: { published: true },
    include: {
      lessons: {
        orderBy: { position: "asc" },
        select: {
          id: true,
          title: true,
          description: true,
          durationSec: true,
          position: true,
          videoUrl: true,
        },
      },
      _count: {
        select: { enrollments: true },
      },
    },
    orderBy: { createdAt: "desc" },
  });

  return courses.map((course) => ({
    ...course,
    lessons: course.lessons.map(({ videoUrl, ...lesson }) => ({
      ...lesson,
      downloadAvailable: isDownloadableLessonUrl(videoUrl),
    })),
  }));
}

export async function enrollUserInCourse(userId: string, courseId: string) {
  const course = await prisma.course.findFirst({
    where: { id: courseId, published: true },
    select: { id: true, minimumPlan: true },
  });

  if (!course) {
    throw new CourseAccessError("Course not found or unavailable.", 404);
  }

  const userPlan = await getEffectiveUserPlan(userId);
  if (!hasPlanAccess(userPlan, course.minimumPlan)) {
    throw new CourseAccessError(`This course requires the ${course.minimumPlan} plan.`, 403);
  }

  await prisma.enrollment.upsert({
    where: { userId_courseId: { userId, courseId } },
    create: { userId, courseId },
    update: {},
  });

  return getEnrolledCourse(userId, courseId);
}

export async function getEnrolledCourse(userId: string, courseId: string) {
  const enrollment = await prisma.enrollment.findUnique({
    where: { userId_courseId: { userId, courseId } },
    include: {
      course: {
        include: {
          lessons: {
            orderBy: { position: "asc" },
            include: {
              progress: {
                where: { userId },
                select: {
                  watchedSeconds: true,
                  completed: true,
                  lastWatchedAt: true,
                },
              },
            },
          },
        },
      },
    },
  });

  if (!enrollment || !enrollment.course.published) {
    throw new CourseAccessError(
      "Enroll in this course to access its lessons.",
      403,
    );
  }

  const userPlan = await getEffectiveUserPlan(userId);
  if (!hasPlanAccess(userPlan, enrollment.course.minimumPlan)) {
    throw new CourseAccessError(`This course requires the ${enrollment.course.minimumPlan} plan.`, 403);
  }

  return {
    enrollment: {
      id: enrollment.id,
      createdAt: enrollment.createdAt,
    },
    course: {
      ...enrollment.course,
      lessons: enrollment.course.lessons.map(({ progress, ...lesson }) => ({
        ...lesson,
        downloadAvailable: isDownloadableLessonUrl(lesson.videoUrl),
        videoUrl: lesson.videoUrl ? createLessonStreamUrl(userId, lesson.id) : null,
        youtubeVideoId: getSafeYouTubeVideoId(lesson.youtubeVideoId),
        externalLearningUrl: getSafeExternalLearningUrl(lesson.externalLearningUrl),
        progress: progress[0] ?? {
          watchedSeconds: 0,
          completed: false,
          lastWatchedAt: null,
        },
      })),
    },
  };
}

export async function getUserEnrolledCourses(userId: string) {
  const userPlan = await getEffectiveUserPlan(userId);
  const enrollments = await prisma.enrollment.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
    include: {
      course: {
        include: {
          lessons: {
            orderBy: { position: "asc" },
            include: {
              progress: {
                where: { userId },
                select: {
                  watchedSeconds: true,
                  completed: true,
                  lastWatchedAt: true,
                },
              },
            },
          },
        },
      },
    },
  });

  return enrollments
    .filter((enrollment) => enrollment.course.published && hasPlanAccess(userPlan, enrollment.course.minimumPlan))
    .map((enrollment) => ({
      enrollment: {
        id: enrollment.id,
        createdAt: enrollment.createdAt,
      },
      course: {
        ...enrollment.course,
        lessons: enrollment.course.lessons.map(({ progress, ...lesson }) => ({
          ...lesson,
          downloadAvailable: isDownloadableLessonUrl(lesson.videoUrl),
          videoUrl: lesson.videoUrl ? createLessonStreamUrl(userId, lesson.id) : null,
          youtubeVideoId: getSafeYouTubeVideoId(lesson.youtubeVideoId),
          externalLearningUrl: getSafeExternalLearningUrl(lesson.externalLearningUrl),
          progress: progress[0] ?? {
            watchedSeconds: 0,
            completed: false,
            lastWatchedAt: null,
          },
        })),
      },
    }));
}

export async function getAuthorizedLessonStream(token: string, rangeHeader?: string) {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) throw new CourseAccessError("Media access is not configured.", 503);
  let payload: { kind?: string; userId?: string; lessonId?: string };
  try {
    const decoded = jwt.verify(token, secret);
    if (typeof decoded === "string") throw new Error("invalid");
    payload = decoded as typeof payload;
  } catch {
    throw new CourseAccessError("This video link is invalid or expired. Reload the lesson.", 401);
  }
  if (payload.kind !== "lesson-stream" || !payload.userId || !payload.lessonId) {
    throw new CourseAccessError("This video link is invalid.", 401);
  }
  const lesson = await prisma.lesson.findFirst({
    where: { id: payload.lessonId, course: { published: true } },
    select: { id: true, title: true, videoUrl: true, courseId: true, course: { select: { minimumPlan: true } } },
  });
  if (!lesson?.videoUrl) throw new CourseAccessError("Video content is unavailable.", 404);
  const enrollment = await prisma.enrollment.findUnique({
    where: { userId_courseId: { userId: payload.userId, courseId: lesson.courseId } },
    select: { id: true },
  });
  if (!enrollment) throw new CourseAccessError("Course enrollment is required.", 403);
  const plan = await getEffectiveUserPlan(payload.userId);
  if (!hasPlanAccess(plan, lesson.course.minimumPlan)) throw new CourseAccessError(`This course requires the ${lesson.course.minimumPlan} plan.`, 403);
  const source = new URL(lesson.videoUrl);
  if (source.protocol !== "https:") throw new CourseAccessError("Only secure video sources are allowed.", 502);
  const allowlist = getAllowedVideoHosts(process.env.DOWNLOAD_ALLOWED_HOSTS);
  if (!allowlist.includes(source.hostname.toLowerCase())) throw new CourseAccessError("This video host is not configured.", 502);
   try {
    let currentUrl = source;
    let upstream: Response | undefined;

    for (let attempt = 0; attempt < 4; attempt++) {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => {
        controller.abort(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
      }, 30_000);

      try {
        upstream = await fetch(currentUrl, {
          headers: rangeHeader ? { Range: rangeHeader } : {},
          redirect: "manual",
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timeoutId);
      }

      if (![301, 302, 303, 307, 308].includes(upstream.status)) {
        break;
      }

      const location = upstream.headers.get("location");
      if (!location) {
        throw new Error("Redirect location missing");
      }

      const nextUrl = new URL(location, currentUrl);

      if (
        nextUrl.protocol !== "https:" ||
        !allowlist.includes(nextUrl.hostname.toLowerCase())
      ) {
        throw new Error("Redirect target is not allowed");
      }

      await upstream.body?.cancel().catch(() => undefined);
      currentUrl = nextUrl;
    }

    if (
      !upstream ||
      [301, 302, 303, 307, 308].includes(upstream.status) ||
      !upstream.ok ||
      !upstream.body
    ) {
      throw new Error("Video upstream unavailable");
    }

    return { upstream, title: lesson.title };
  } catch {
    throw new CourseAccessError(
      "Video stream is temporarily unavailable.",
      502,
    );
  }
}

export async function saveLessonProgress(
  userId: string,
  lessonId: string,
  watchedSeconds: number,
) {
  const lesson = await prisma.lesson.findUnique({
    where: { id: lessonId },
    select: {
      id: true,
      courseId: true,
      durationSec: true,
      course: { select: { published: true } },
    },
  });

  if (!lesson || !lesson.course.published) {
    throw new CourseAccessError("Lesson not found or unavailable.", 404);
  }

  const enrollment = await prisma.enrollment.findUnique({
    where: { userId_courseId: { userId, courseId: lesson.courseId } },
    select: { id: true },
  });

  if (!enrollment) {
    throw new CourseAccessError("Enroll in this course to save lesson progress.", 403);
  }

  const position = Math.max(
    0,
    Math.min(
      Math.floor(watchedSeconds),
      lesson.durationSec > 0 ? lesson.durationSec : Math.floor(watchedSeconds),
    ),
  );
  const coveredSeconds = lessonProgressCoverage.record(
    userId,
    lessonId,
    position,
    lesson.durationSec,
  );
  const completionReached = hasReachedLessonCompletionThreshold(
    coveredSeconds,
    lesson.durationSec,
    getLessonCompletionThresholdPercent(),
  );
  const now = new Date();

  return prisma.lessonProgress.upsert({
    where: { userId_lessonId: { userId, lessonId } },
    create: {
      userId,
      lessonId,
      watchedSeconds: position,
      completed: completionReached,
      lastWatchedAt: now,
    },
    update: {
      watchedSeconds: position,
      ...(completionReached ? { completed: true } : {}),
      lastWatchedAt: now,
    },
    select: {
      lessonId: true,
      watchedSeconds: true,
      completed: true,
      lastWatchedAt: true,
    },
  });
}
