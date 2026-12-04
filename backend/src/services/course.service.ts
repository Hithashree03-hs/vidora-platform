
import prisma from "../config/prisma.js";
import jwt from "jsonwebtoken";
import { Readable } from "node:stream";
import { getAllowedVideoHosts, isDownloadableLessonUrl } from "./lesson-media-config.service.js";
import { getSafeExternalLearningUrl } from "./external-learning.service.js";
import { getSafeYouTubeVideoId, isVerifiedMatchingYouTubeVideo } from "./youtube-video.service.js";
import { getLessonCompletionThresholdPercent, hasReachedLessonCompletionThreshold, lessonProgressCoverage } from "./lesson-progress-coverage.js";
import {
  getLocalVideoPathForLesson,
  getLocalVideoPathAtMaxHeight,
  getLocalVideoRenditionsForLesson,
  createLocalFileStreamResponse,
} from "./local-video-stream.service.js";
import { hasCurrentPaidSubscriptionAccess } from "./subscription-access.js";
import { loadLessonSubtitleOptions } from "./subtitle.service.js";
import { getPlanEntitlements, isQualityAllowedForPlan } from "./plan-entitlements.js";
import { getWatchUsageForUser, recordWatchActivity } from "./watch-usage.service.js";
import { getPlanRank } from "./plan-catalog.js";

export class CourseAccessError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
  ) {
    super(message);
    this.name = "CourseAccessError";
  }
}

const INTERNAL_TEST_COURSE_TITLE = "Vidora Download Test - Cloudinary Sample MP4";

function isInternalTestCourse(title: string): boolean {
  return title === INTERNAL_TEST_COURSE_TITLE;
}

export async function getEffectiveUserPlan(userId: string) {
  const subscriptions = await prisma.subscription.findMany({
    where: {
      userId,
      plan: { not: "FREE" },
      status: { in: ["ACTIVE", "CANCELLED"] },
      expiresAt: { gt: new Date() },
    },
    orderBy: [{ startedAt: "desc" }, { createdAt: "desc" }],
    select: {
      plan: true,
      status: true,
      expiresAt: true,
      razorpayOrderId: true,
      razorpayPaymentId: true,
      invoiceNumber: true,
    },
  });
  const active = subscriptions.find((subscription) => hasCurrentPaidSubscriptionAccess(subscription));
  return active?.plan ?? "FREE";
}

function hasPlanAccess(userPlan: string, minimumPlan: string) {
  return (getPlanRank(userPlan) ?? 0) >= (getPlanRank(minimumPlan) ?? Number.MAX_SAFE_INTEGER);
}

export function isMultiRenditionCloudinaryUrl(videoUrl: string | null): boolean {
  if (!videoUrl || typeof videoUrl !== "string") return false;
  if (!videoUrl.includes("res.cloudinary.com")) return false;
  // Specific known 404 / sample assets on Cloudinary
  if (videoUrl.includes("01-introduction-to-ui-ux.mp4")) return false;
  if (videoUrl.includes("Introduction_to_UI_UX.mp4")) return false;
  if (videoUrl.includes("flower.mp4")) return false;
  return true;
}

export interface VideoQualityOption {
  id: "auto" | "1080p" | "720p" | "480p" | "360p";
  label: string;
  resolution?: string;
  src: string;
}

export function createLessonStreamUrl(userId: string, lessonId: string, quality?: string) {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) throw new CourseAccessError("Media access is not configured.", 503);
  const payload: { kind: string; userId: string; lessonId: string; quality?: string } = {
    kind: "lesson-stream",
    userId,
    lessonId,
  };
  if (quality) {
    payload.quality = quality;
  }
  const token = jwt.sign(payload, secret, { expiresIn: "1h" });
  const apiRoot = (process.env.API_PUBLIC_URL ?? "http://localhost:5000").replace(/\/$/u, "");
  const baseStreamUrl = `${apiRoot}/api/v1/courses/stream/${encodeURIComponent(token)}`;
  return quality ? `${baseStreamUrl}?quality=${encodeURIComponent(quality)}` : baseStreamUrl;
}

export function createLessonPreviewUrlTemplate(userId: string, lessonId: string) {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) return null;
  const token = jwt.sign({ kind: "lesson-stream", userId, lessonId }, secret, { expiresIn: "1h" });
  const apiRoot = (process.env.API_PUBLIC_URL ?? "http://localhost:5000").replace(/\/$/u, "");
  return `${apiRoot}/api/v1/courses/preview/${encodeURIComponent(token)}?time={time}`;
}

export function getAvailableQualitiesForLesson(
  userId: string,
  lessonId: string,
  videoUrl: string | null,
  plan = "GOLD",
): VideoQualityOption[] {
  if (!videoUrl) return [];

  if (isMultiRenditionCloudinaryUrl(videoUrl) && !(process.env.VIDORA_PREFER_LOCAL_MEDIA === "1" && getLocalVideoRenditionsForLesson(lessonId).length > 0)) {
    const available: VideoQualityOption[] = [
      { id: "auto", label: "Auto", src: createLessonStreamUrl(userId, lessonId, "auto") },
      { id: "1080p", label: "1080p", resolution: "1920x1080", src: createLessonStreamUrl(userId, lessonId, "1080p") },
      { id: "720p", label: "720p", resolution: "1280x720", src: createLessonStreamUrl(userId, lessonId, "720p") },
      { id: "480p", label: "480p", resolution: "854x480", src: createLessonStreamUrl(userId, lessonId, "480p") },
      { id: "360p", label: "360p", resolution: "640x360", src: createLessonStreamUrl(userId, lessonId, "360p") },
    ];
    return available.filter((quality) => isQualityAllowedForPlan(plan, quality.id));
  }

  const localRenditions = getLocalVideoRenditionsForLesson(lessonId);
  const entitlements = getPlanEntitlements(plan);
  const qualities: VideoQualityOption[] = [];
  if (getLocalVideoPathAtMaxHeight(lessonId, entitlements.maxStreamingHeight)) {
    qualities.push({ id: "auto", label: "Auto", src: createLessonStreamUrl(userId, lessonId, "auto") });
  }
  for (const quality of ["1080p", "720p", "480p", "360p"] as const) {
    const height = Number(quality.slice(0, -1));
    if (localRenditions.some((rendition) => rendition.height === height) && isQualityAllowedForPlan(plan, quality)) {
      const width = Math.round((height * 16 / 9) / 2) * 2;
      qualities.push({ id: quality, label: quality, resolution: `${width}x${height}`, src: createLessonStreamUrl(userId, lessonId, quality) });
    }
  }
  if (qualities.length > 0) return qualities;

  // Non-local fixed sources cannot be safely downscaled by this service.
  return entitlements.maxStreamingHeight >= 1080
    ? [
        { id: "auto", label: "Auto", src: createLessonStreamUrl(userId, lessonId, "auto") },
        { id: "1080p", label: "1080p", resolution: "1920x1080", src: createLessonStreamUrl(userId, lessonId, "1080p") },
      ]
    : [];
}

export async function getPublishedCourses() {
  const courses = await prisma.course.findMany({
    where: { published: true, title: { not: INTERNAL_TEST_COURSE_TITLE } },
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
          youtubeVideoId: true,
          externalLearningUrl: true,
          downloads: {
            where: { fileSizeBytes: { not: null } },
            take: 1,
            select: { fileSizeBytes: true },
          },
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
    lessons: course.lessons.map(({ videoUrl, youtubeVideoId, externalLearningUrl, downloads, ...lesson }) => ({
      ...lesson,
      downloadAvailable: isDownloadableLessonUrl(videoUrl),
      youtubeVideoId: getSafeYouTubeVideoId(youtubeVideoId),
      youtubeVerified: isVerifiedMatchingYouTubeVideo(lesson.id, youtubeVideoId),
      externalLearningUrl: getSafeExternalLearningUrl(externalLearningUrl),
      fileSizeBytes: downloads?.[0]?.fileSizeBytes ? Number(downloads[0].fileSizeBytes) : null,
    })),
  }));
}

export async function enrollUserInCourse(userId: string, courseId: string) {
  const course = await prisma.course.findFirst({
    where: { id: courseId, published: true, title: { not: INTERNAL_TEST_COURSE_TITLE } },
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
              downloads: {
                where: { fileSizeBytes: { not: null } },
                take: 1,
                select: { fileSizeBytes: true },
              },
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

  if (!enrollment || !enrollment.course.published || isInternalTestCourse(enrollment.course.title)) {
    throw new CourseAccessError(
      "Enroll in this course to access its lessons.",
      403,
    );
  }

  const userPlan = await getEffectiveUserPlan(userId);
  if (!hasPlanAccess(userPlan, enrollment.course.minimumPlan)) {
    throw new CourseAccessError(`This course requires the ${enrollment.course.minimumPlan} plan.`, 403);
  }

  const subtitleOptions = await loadLessonSubtitleOptions(enrollment.course.lessons);

  return {
    enrollment: {
      id: enrollment.id,
      createdAt: enrollment.createdAt,
    },
    course: {
      ...enrollment.course,
      lessons: enrollment.course.lessons.map(({ progress, downloads, ...lesson }) => ({
        ...lesson,
        subtitles: subtitleOptions.get(lesson.id) ?? [],
        downloadAvailable: isDownloadableLessonUrl(lesson.videoUrl),
        videoUrl: lesson.videoUrl ? createLessonStreamUrl(userId, lesson.id) : null,
        qualities: getAvailableQualitiesForLesson(userId, lesson.id, lesson.videoUrl, userPlan),
        previewThumbnailUrlTemplate: isMultiRenditionCloudinaryUrl(lesson.videoUrl)
          ? createLessonPreviewUrlTemplate(userId, lesson.id)
          : null,
        hasStaticThumbnails: isMultiRenditionCloudinaryUrl(lesson.videoUrl),
        youtubeVideoId: getSafeYouTubeVideoId(lesson.youtubeVideoId),
        youtubeVerified: isVerifiedMatchingYouTubeVideo(lesson.id, lesson.youtubeVideoId),
        externalLearningUrl: getSafeExternalLearningUrl(lesson.externalLearningUrl),
        fileSizeBytes: downloads?.[0]?.fileSizeBytes ? Number(downloads[0].fileSizeBytes) : null,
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
              downloads: {
                where: { fileSizeBytes: { not: null } },
                take: 1,
                select: { fileSizeBytes: true },
              },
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

  const subtitleOptions = await loadLessonSubtitleOptions(
    enrollments.flatMap((enrollment) => enrollment.course.lessons),
  );

  return enrollments
    .filter((enrollment) => enrollment.course.published && !isInternalTestCourse(enrollment.course.title) && hasPlanAccess(userPlan, enrollment.course.minimumPlan))
    .map((enrollment) => ({
      enrollment: {
        id: enrollment.id,
        createdAt: enrollment.createdAt,
      },
      course: {
        ...enrollment.course,
        lessons: enrollment.course.lessons.map(({ progress, downloads, ...lesson }) => ({
          ...lesson,
          subtitles: subtitleOptions.get(lesson.id) ?? [],
          downloadAvailable: isDownloadableLessonUrl(lesson.videoUrl),
          videoUrl: lesson.videoUrl ? createLessonStreamUrl(userId, lesson.id) : null,
          qualities: getAvailableQualitiesForLesson(userId, lesson.id, lesson.videoUrl, userPlan),
          previewThumbnailUrlTemplate: isMultiRenditionCloudinaryUrl(lesson.videoUrl)
            ? createLessonPreviewUrlTemplate(userId, lesson.id)
            : null,
          hasStaticThumbnails: isMultiRenditionCloudinaryUrl(lesson.videoUrl),
          youtubeVideoId: getSafeYouTubeVideoId(lesson.youtubeVideoId),
          youtubeVerified: isVerifiedMatchingYouTubeVideo(lesson.id, lesson.youtubeVideoId),
          externalLearningUrl: getSafeExternalLearningUrl(lesson.externalLearningUrl),
          fileSizeBytes: downloads?.[0]?.fileSizeBytes ? Number(downloads[0].fileSizeBytes) : null,
          progress: progress[0] ?? {
            watchedSeconds: 0,
            completed: false,
            lastWatchedAt: null,
          },
        })),
      },
    }));
}

export async function getAuthorizedLessonStream(
  token: string,
  rangeHeader?: string,
  requestedQuality?: string,
) {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) throw new CourseAccessError("Media access is not configured.", 503);
  let payload: { kind?: string; userId?: string; lessonId?: string; quality?: string };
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
    where: { id: payload.lessonId, course: { published: true, title: { not: INTERNAL_TEST_COURSE_TITLE } } },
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
  const watchQuota = await getWatchUsageForUser(payload.userId, plan);
  if (watchQuota.remainingSeconds === 0) {
    const limitMinutes = watchQuota.limitSeconds === null ? 0 : Math.floor(watchQuota.limitSeconds / 60);
    throw new CourseAccessError(`You've reached your ${limitMinutes}-minute daily watch limit. Your allowance resets at midnight IST.`, 429);
  }

  const rawQuality = (requestedQuality || payload.quality || "auto").toLowerCase();
  const quality = ["auto", "1080p", "720p", "480p", "360p"].includes(rawQuality) ? rawQuality : "auto";
  if (quality !== "auto" && !isQualityAllowedForPlan(plan, quality)) {
    throw new CourseAccessError(`Your ${plan} plan supports video quality up to ${getPlanEntitlements(plan).maxStreamingQuality}.`, 403);
  }
  const localPath = getLocalVideoPathForLesson(lesson.id);
  const entitlements = getPlanEntitlements(plan);
  const requestedHeight = quality === "auto" ? entitlements.maxStreamingHeight : Number(quality.slice(0, -1));
  const preferLocalMedia = process.env.VIDORA_PREFER_LOCAL_MEDIA === "1";

  if ((!isMultiRenditionCloudinaryUrl(lesson.videoUrl) || preferLocalMedia) && localPath) {
    const renditionPath = getLocalVideoPathAtMaxHeight(lesson.id, requestedHeight);
    if (!renditionPath) {
      throw new CourseAccessError(
        quality === "auto"
          ? "A video rendition at or below your plan's resolution limit is not available yet."
          : `Requested video quality (${quality}) is unavailable for this lesson.`,
        503,
      );
    }
    return { upstream: createLocalFileStreamResponse(renditionPath, rangeHeader), title: lesson.title };
  }
  if (!isMultiRenditionCloudinaryUrl(lesson.videoUrl) && !localPath && requestedHeight < 1080) {
    throw new CourseAccessError("This fixed-source video needs a plan-compatible rendition before it can stream on your plan.", 503);
  }

  // Construct target URL for Cloudinary rendition
  let streamTargetUrl = lesson.videoUrl;
  if (isMultiRenditionCloudinaryUrl(lesson.videoUrl)) {
    const targetHeight = quality === "auto"
      ? `h_${entitlements.maxStreamingHeight},c_limit,q_auto:good`
      :
      quality === "720p" ? "h_720,c_limit,q_auto:good" :
      quality === "480p" ? "h_480,c_limit,q_auto:good" :
      quality === "360p" ? "h_360,c_limit,q_auto:good" :
      quality === "1080p" ? "h_1080,c_limit,q_auto:good" :
      null;

    if (targetHeight) {
      if (lesson.videoUrl.includes("/video/upload/")) {
        streamTargetUrl = lesson.videoUrl.replace("/video/upload/", `/video/upload/${targetHeight.includes(",") ? targetHeight : `${targetHeight},c_limit`}/`);
      } else if (lesson.videoUrl.includes("/upload/")) {
        streamTargetUrl = lesson.videoUrl.replace("/upload/", `/upload/${targetHeight.includes(",") ? targetHeight : `${targetHeight},c_limit`}/`);
      }
    }
  }

  const source = new URL(streamTargetUrl);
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
    if (localPath) {
      const renditionPath = getLocalVideoPathAtMaxHeight(lesson.id, requestedHeight);
      if (!renditionPath) {
        throw new CourseAccessError(
          quality === "auto"
            ? "A video rendition at or below your plan's resolution limit is not available yet."
            : `Requested video quality (${quality}) is unavailable locally.`,
          503,
        );
      }
      const upstream = createLocalFileStreamResponse(renditionPath, rangeHeader);
      return { upstream, title: lesson.title };
    }
    throw new CourseAccessError(
      "Video stream is temporarily unavailable.",
      502,
    );
  }
}

export async function getAuthorizedLessonThumbnail(token: string, timeSeconds: number) {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) throw new CourseAccessError("Media access is not configured.", 503);
  let payload: { kind?: string; userId?: string; lessonId?: string };
  try {
    const decoded = jwt.verify(token, secret);
    if (typeof decoded === "string") throw new Error("invalid");
    payload = decoded as typeof payload;
  } catch {
    throw new CourseAccessError("This thumbnail link is invalid or expired.", 401);
  }
  if (payload.kind !== "lesson-stream" || !payload.userId || !payload.lessonId) {
    throw new CourseAccessError("This thumbnail link is invalid.", 401);
  }
  const lesson = await prisma.lesson.findFirst({
    where: { id: payload.lessonId, course: { published: true, title: { not: INTERNAL_TEST_COURSE_TITLE } } },
    select: { id: true, videoUrl: true, courseId: true, course: { select: { minimumPlan: true } } },
  });
  if (!lesson?.videoUrl || !isMultiRenditionCloudinaryUrl(lesson.videoUrl)) {
    throw new CourseAccessError("Static thumbnail preview is unavailable.", 404);
  }
  const enrollment = await prisma.enrollment.findUnique({
    where: { userId_courseId: { userId: payload.userId, courseId: lesson.courseId } },
    select: { id: true },
  });
  if (!enrollment) throw new CourseAccessError("Course enrollment is required.", 403);
  const plan = await getEffectiveUserPlan(payload.userId);
  if (!hasPlanAccess(plan, lesson.course.minimumPlan)) throw new CourseAccessError(`This course requires the ${lesson.course.minimumPlan} plan.`, 403);

  const safeSec = Math.max(0, Math.floor(timeSeconds));
  const thumbUrl = lesson.videoUrl
    .replace("/video/upload/", `/video/upload/w_160,h_90,c_fill,so_${safeSec}/`)
    .replace("/upload/", `/upload/w_160,h_90,c_fill,so_${safeSec}/`)
    .replace(/\.mp4$/u, ".jpg");

  const upstream = await fetch(thumbUrl, {
    method: "GET",
    signal: AbortSignal.timeout(10_000),
  });
  if (!upstream.ok || !upstream.body) {
    throw new CourseAccessError("Thumbnail upstream returned error.", upstream.status === 404 ? 404 : 502);
  }

  return {
    stream: Readable.fromWeb(upstream.body as import("node:stream/web").ReadableStream),
    contentType: upstream.headers.get("content-type") || "image/jpeg",
  };
}

const progressWriteQueues = new Map<string, Promise<unknown>>();

function serializeLessonProgressWrite<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = progressWriteQueues.get(key) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(task);
  const cleanup = next.catch(() => undefined).then(() => {
    if (progressWriteQueues.get(key) === cleanup) {
      progressWriteQueues.delete(key);
    }
  });
  progressWriteQueues.set(key, cleanup);
  return next;
}

export async function saveLessonProgress(
  userId: string,
  lessonId: string,
  watchedSeconds: number,
  mediaDurationSeconds?: number,
) {
  return serializeLessonProgressWrite(`${userId}\u0000${lessonId}`, async () => {
    const lesson = await prisma.lesson.findUnique({
      where: { id: lessonId },
      select: {
        id: true,
        courseId: true,
        durationSec: true,
        course: { select: { published: true, title: true } },
      },
    });

    if (!lesson || !lesson.course.published || isInternalTestCourse(lesson.course.title)) {
      throw new CourseAccessError("Lesson not found or unavailable.", 404);
    }

    const enrollment = await prisma.enrollment.findUnique({
      where: { userId_courseId: { userId, courseId: lesson.courseId } },
      select: { id: true },
    });

    if (!enrollment) {
      throw new CourseAccessError("Enroll in this course to save lesson progress.", 403);
    }

    const clampedClientDuration = Number.isFinite(mediaDurationSeconds) && (mediaDurationSeconds ?? 0) > 0
      ? Math.min(Math.floor(mediaDurationSeconds!), 86_400)
      : 0;
    const progressDuration = lesson.durationSec > 0
      ? Math.max(lesson.durationSec, clampedClientDuration)
      : clampedClientDuration;
    const position = Math.max(
      0,
      Math.min(
        Math.floor(watchedSeconds),
        progressDuration > 0 ? progressDuration : Math.floor(watchedSeconds),
      ),
    );
    const plan = await getEffectiveUserPlan(userId);
    const watchQuota = await recordWatchActivity(userId, plan, position);

    const runUpsert = async (db: typeof prisma | Parameters<Parameters<typeof prisma.$transaction>[0]>[0]) => {
      const previousProgress = await db.lessonProgress.findUnique({
        where: { userId_lessonId: { userId, lessonId } },
        select: { watchedSeconds: true, completed: true },
      });

      const coveredSeconds = lessonProgressCoverage.record(
        userId,
        lessonId,
        position,
        progressDuration,
      );
      const completionReached = hasReachedLessonCompletionThreshold(
        coveredSeconds,
        progressDuration,
        getLessonCompletionThresholdPercent(),
      );
      const now = new Date();

      return db.lessonProgress.upsert({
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
    };

    const progress = typeof prisma.$transaction === "function"
      ? await prisma.$transaction(async (tx) => {
          if (typeof tx.$queryRaw === "function") {
            await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${userId}), hashtext(${lessonId}))::text`;
          }
          return runUpsert(tx);
        })
      : await runUpsert(prisma);

    return { ...progress, watchQuota };
  });
}
