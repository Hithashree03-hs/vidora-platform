
import type { Prisma } from "@prisma/client";
import fs from "node:fs";
import jwt from "jsonwebtoken";
import prisma from "../config/prisma.js";
import { getAllowedVideoHosts, inspectDownloadableLessonUrl } from "./lesson-media-config.service.js";
import { getLocalVideoPathForLesson, createLocalFileStreamResponse } from "./local-video-stream.service.js";
import { hasCurrentPaidSubscriptionAccess } from "./subscription-access.js";
import { getPlanRank, PLAN_CATALOG, type PlanCatalogKey } from "./plan-catalog.js";

type DownloadDb = typeof prisma | Prisma.TransactionClient;

type Plan = PlanCatalogKey;

export const DAILY_DOWNLOAD_LIMITS: Record<Plan, number> = Object.fromEntries(
  (Object.keys(PLAN_CATALOG) as Plan[]).map((plan) => [plan, PLAN_CATALOG[plan].downloadsPerDay ?? Infinity]),
) as Record<Plan, number>;

export const MONTHLY_DOWNLOAD_LIMITS: Record<Plan, number> = Object.fromEntries(
  (Object.keys(PLAN_CATALOG) as Plan[]).map((plan) => [plan, PLAN_CATALOG[plan].downloadsPerMonth ?? Infinity]),
) as Record<Plan, number>;

export const SIMULTANEOUS_DOWNLOAD_LIMITS = {
  FREE: 1,
  BRONZE: 2,
  SILVER: 3,
  GOLD: 5,
} as const;

const INTERNAL_TEST_COURSE_TITLE = "Vidora Download Test - Cloudinary Sample MP4";

export function getDailyDownloadLimit(plan: Plan): number {
  const envKey = `DOWNLOAD_LIMIT_${plan}`;
  const envVal = process.env[envKey];
  if (envVal !== undefined) {
    if (envVal.toLowerCase() === "unlimited" || envVal === "null" || envVal === "") return Infinity;
    const parsed = Number(envVal);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return DAILY_DOWNLOAD_LIMITS[plan];
}

export function getMonthlyDownloadLimit(plan: Plan): number {
  const envKey = `DOWNLOAD_MONTHLY_LIMIT_${plan}`;
  const envVal = process.env[envKey];
  if (envVal !== undefined) {
    if (envVal.toLowerCase() === "unlimited" || envVal === "null" || envVal === "") return Infinity;
    const parsed = Number(envVal);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return MONTHLY_DOWNLOAD_LIMITS[plan];
}

export function getSimultaneousDownloadLimit(plan: Plan): number | null {
  const globalEnv = process.env.MAX_SIMULTANEOUS_DOWNLOADS;
  if (globalEnv !== undefined) {
    if (globalEnv.toLowerCase() === "unlimited" || globalEnv === "null" || globalEnv === "") return null;
    const parsed = Number(globalEnv);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  const planEnv = process.env[`DOWNLOAD_SIMULTANEOUS_LIMIT_${plan}`];
  if (planEnv !== undefined) {
    if (planEnv.toLowerCase() === "unlimited" || planEnv === "null" || planEnv === "") return null;
    const parsed = Number(planEnv);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return SIMULTANEOUS_DOWNLOAD_LIMITS[plan];
}

export function getDuplicatePreventionWindowHours(): number {
  const envVal = Number(process.env.DOWNLOAD_DUPLICATE_WINDOW_HOURS);
  if (Number.isFinite(envVal) && envVal > 0) return envVal;
  return 24;
}

export class DownloadLimitError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
  ) {
    super(message);
    this.name = "DownloadLimitError";
  }
}

function validateCourseDownloadUrl(value: string): URL {
  const validation = inspectDownloadableLessonUrl(value, getAllowedVideoHosts(process.env.DOWNLOAD_ALLOWED_HOSTS));
  if ("reason" in validation && validation.reason === "invalid-url") {
    throw new DownloadLimitError("This lesson does not have a valid downloadable video URL.", 409);
  }
  if ("reason" in validation && validation.reason === "unsupported-media") {
    throw new DownloadLimitError("This lesson requires a direct HTTPS MP4 URL for downloads.", 409);
  }
  if ("reason" in validation && validation.reason === "host-not-allowed") {
    throw new DownloadLimitError(
      "The lesson media host is not configured for downloads. Add its exact hostname to DOWNLOAD_ALLOWED_HOSTS.",
      502,
    );
  }
  if (!validation.valid) {
    throw new DownloadLimitError("This lesson does not have a valid downloadable video URL.", 409);
  }
  return validation.url;
}

export interface DownloadAuditMetadata {
  ipAddress?: string;
  browser?: string;
  operatingSystem?: string;
  deviceInfo?: string;
  courseId?: string;
  expectedTitle?: string;
}

export interface QuotaBreakdown {
  allowed: number | null;
  consumed: number;
  remaining: number | null;
}

export interface DownloadUsageInfo {
  plan: Plan;
  used: number;
  limit: number | null;
  remaining: number | null;
  expiresAt: Date | null;
  totalAllowed: number | null;
  consumed: number;
  dailyQuota: QuotaBreakdown;
  monthlyQuota: QuotaBreakdown;
  nextResetTime: string;
  currentSubscriptionStatus: string;
  subscriptionStatus: string;
  subscriptionExpiry: Date | null;
}

export function getDayStart(): Date {
  const istOffsetMs = 5.5 * 60 * 60 * 1000;
  const nowInIst = new Date(Date.now() + istOffsetMs);
  nowInIst.setUTCHours(0, 0, 0, 0);
  return new Date(nowInIst.getTime() - istOffsetMs);
}

export function getMonthStart(): Date {
  const istOffsetMs = 5.5 * 60 * 60 * 1000;
  const nowInIst = new Date(Date.now() + istOffsetMs);
  nowInIst.setUTCDate(1);
  nowInIst.setUTCHours(0, 0, 0, 0);
  return new Date(nowInIst.getTime() - istOffsetMs);
}

export function getNextQuotaResetTime(): Date {
  const dayStart = getDayStart();
  return new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);
}

export function getDuplicateWindowStart(): Date {
  const windowHours = getDuplicatePreventionWindowHours();
  const windowStart = new Date(Date.now() - windowHours * 60 * 60 * 1000);
  const dayStart = getDayStart();
  return windowStart.getTime() < dayStart.getTime() ? windowStart : dayStart;
}

export async function getDownloadUsage(
  userId: string,
  db: DownloadDb = prisma,
): Promise<DownloadUsageInfo> {
  const now = new Date();

  // A signed download link is valid for five minutes. Resolve unused
  // authorizations before quota counting so stale links do not consume a slot.
  await db.download.updateMany({
    where: {
      userId,
      status: "AUTHORIZED",
      createdAt: { lt: new Date(now.getTime() - 5 * 60_000) },
    },
    data: { status: "EXPIRED" },
  });

  const [user, subscriptions, downloadsToday, downloadsThisMonth] =
    await Promise.all([
      db.user.findUnique({
        where: { id: userId },
        select: { id: true, plan: true },
      }),
      db.subscription.findMany({
        where: {
          userId,
          status: { in: ["ACTIVE", "CANCELLED"] },
          plan: { not: "FREE" },
          expiresAt: { gt: now },
        },
        orderBy: [{ startedAt: "desc" }, { createdAt: "desc" }],
        select: {
          plan: true,
          expiresAt: true,
          status: true,
          razorpayOrderId: true,
          razorpayPaymentId: true,
          invoiceNumber: true,
        },
      }),
      db.download.count({
        where: {
          userId,
          status: { in: ["AUTHORIZED", "STREAMING", "COMPLETED"] },
          createdAt: { gte: getDayStart() },
        },
      }),
      db.download.count({
        where: {
          userId,
          status: { in: ["AUTHORIZED", "STREAMING", "COMPLETED"] },
          createdAt: { gte: getMonthStart() },
        },
      }),
    ]);

  if (!user) {
    throw new DownloadLimitError("User not found.", 404);
  }

  // Never trust User.plan alone for paid access.
  const activeSubscription = subscriptions.find((subscription) => hasCurrentPaidSubscriptionAccess(subscription, now));
  const plan: Plan = activeSubscription
    ? activeSubscription.plan
    : "FREE";

  const dailyLimit = getDailyDownloadLimit(plan);
  const monthlyLimit = getMonthlyDownloadLimit(plan);

  const dailyRemaining = Number.isFinite(dailyLimit)
    ? Math.max(0, dailyLimit - downloadsToday)
    : null;

  const monthlyRemaining = Number.isFinite(monthlyLimit)
    ? Math.max(0, monthlyLimit - downloadsThisMonth)
    : null;

  const subscriptionStatus = activeSubscription ? activeSubscription.status : "FREE";
  const subscriptionExpiry = activeSubscription?.expiresAt ?? null;

  return {
    plan,
    used: downloadsToday,
    limit: Number.isFinite(dailyLimit) ? dailyLimit : null,
    remaining: dailyRemaining,
    expiresAt: subscriptionExpiry,
    totalAllowed: Number.isFinite(dailyLimit) ? dailyLimit : null,
    consumed: downloadsToday,
    dailyQuota: {
      allowed: Number.isFinite(dailyLimit) ? dailyLimit : null,
      consumed: downloadsToday,
      remaining: dailyRemaining,
    },
    monthlyQuota: {
      allowed: Number.isFinite(monthlyLimit) ? monthlyLimit : null,
      consumed: downloadsThisMonth,
      remaining: monthlyRemaining,
    },
    nextResetTime: getNextQuotaResetTime().toISOString(),
    currentSubscriptionStatus: subscriptionStatus,
    subscriptionStatus,
    subscriptionExpiry,
  };
}

export async function recordLessonDownload(
  userId: string,
  lessonId: string,
  metadata: DownloadAuditMetadata = {},
) {
  const { courseId, expectedTitle, ...auditFields } = metadata;
  const writeFailure = async () => {
    const usage = await getDownloadUsage(userId).catch(() => ({ plan: "FREE" as Plan }));
    await prisma.download.create({
      data: { userId, lessonId, plan: usage.plan, status: "FAILED", ...auditFields },
    }).catch(() => undefined);
  };
  const lesson = await prisma.lesson.findUnique({
    where: { id: lessonId },
    select: {
      id: true,
      title: true,
      videoUrl: true,
      course: { select: { id: true, title: true, published: true, minimumPlan: true } },
    },
  });

  if (!lesson || !lesson.course.published || lesson.course.title === INTERNAL_TEST_COURSE_TITLE) {
    throw new DownloadLimitError(
      "Lesson not found or not available.",
      404,
    );
  }

  if (courseId && lesson.course.id !== courseId) {
    throw new DownloadLimitError(
      "The requested lesson does not belong to this course.",
      400,
    );
  }

  if (expectedTitle && lesson.title !== expectedTitle) {
    throw new DownloadLimitError(
      "The requested lesson title does not match this lesson.",
      409,
    );
  }

  const enrollment = await prisma.enrollment.findUnique({
    where: { userId_courseId: { userId, courseId: lesson.course.id } },
    select: { id: true },
  });

  if (!enrollment) {
    await writeFailure();
    throw new DownloadLimitError(
      "Enroll in this course before downloading its lessons.",
      403,
    );
  }

  const localVideoPath = getLocalVideoPathForLesson(lessonId);
  if (!lesson.videoUrl && !localVideoPath) {
    await writeFailure();
    throw new DownloadLimitError(
      "This lesson does not have a downloadable video URL.",
      409,
    );
  }

  if (lesson.videoUrl && !localVideoPath) {
    try {
      validateCourseDownloadUrl(lesson.videoUrl);
    } catch (error) {
      await writeFailure();
      throw error;
    }
  }

  const currentUsage = await getDownloadUsage(userId);
  if ((getPlanRank(currentUsage.plan) ?? 0) < (getPlanRank(lesson.course.minimumPlan) ?? Number.MAX_SAFE_INTEGER)) {
    await writeFailure();
    throw new DownloadLimitError(`This lesson requires the ${lesson.course.minimumPlan} plan.`, 403);
  }

  // Serialize each user's daily quota check and write so concurrent requests
  // cannot all observe the same remaining slot.
  let duplicate = false;
  let downloadRecordId = "";
  try {
    await prisma.$transaction(async (tx) => {
    const dayKey = getDayStart().toISOString();
    await tx.$queryRaw`
      SELECT pg_advisory_xact_lock(hashtext(${userId}), hashtext(${dayKey}))::text
    `;

    const duplicateWindowStart = getDuplicateWindowStart();
    const existingWithinWindow = await tx.download.findFirst({
      where: { userId, lessonId, createdAt: { gte: duplicateWindowStart }, status: { in: ["AUTHORIZED", "STREAMING", "COMPLETED", "FAILED"] } },
      orderBy: { createdAt: "desc" },
      select: { id: true, status: true },
    });
    if (existingWithinWindow) {
      duplicate = true;
      downloadRecordId = existingWithinWindow.id;
      if (existingWithinWindow.status === "FAILED") {
        const usage = await getDownloadUsage(userId, tx);
        if (usage.remaining !== null && usage.remaining <= 0) {
          throw new DownloadLimitError(
            `Your ${usage.plan} plan allows ${usage.limit} download(s) per day. Try again tomorrow or upgrade your plan.`,
            429,
          );
        }
        if (usage.monthlyQuota.remaining !== null && usage.monthlyQuota.remaining <= 0) {
          throw new DownloadLimitError(
            `Your ${usage.plan} plan allows ${usage.monthlyQuota.allowed} download(s) per month. Try again next month or upgrade your plan.`,
            429,
          );
        }
        await tx.download.updateMany({
          where: { id: existingWithinWindow.id, status: "FAILED" },
          data: { status: "AUTHORIZED", plan: usage.plan, ...auditFields },
        });
      }
      return;
    }

    const usage = await getDownloadUsage(userId, tx);
    if (usage.remaining !== null && usage.remaining <= 0) {
      throw new DownloadLimitError(
        `Your ${usage.plan} plan allows ${usage.limit} download(s) per day. Try again tomorrow or upgrade your plan.`,
        429,
      );
    }
    if (usage.monthlyQuota.remaining !== null && usage.monthlyQuota.remaining <= 0) {
      throw new DownloadLimitError(
        `Your ${usage.plan} plan allows ${usage.monthlyQuota.allowed} download(s) per month. Try again next month or upgrade your plan.`,
        429,
      );
    }

    if ((getPlanRank(usage.plan) ?? 0) < (getPlanRank(lesson.course.minimumPlan) ?? Number.MAX_SAFE_INTEGER)) {
      throw new DownloadLimitError(`This lesson requires the ${lesson.course.minimumPlan} plan.`, 403);
    }

    let initialFileSize: bigint | null = null;
    const localVideo = getLocalVideoPathForLesson(lessonId);
    if (localVideo && fs.existsSync(localVideo)) {
      try {
        initialFileSize = BigInt(fs.statSync(localVideo).size);
      } catch {
        // ignore
      }
    }
    if (initialFileSize === null) {
      const prev = await tx.download.findFirst({
        where: { lessonId, fileSizeBytes: { not: null } },
        select: { fileSizeBytes: true },
      });
      if (prev?.fileSizeBytes) initialFileSize = prev.fileSizeBytes;
    }

    const created = await tx.download.create({
      data: {
        userId,
        lessonId,
        plan: usage.plan,
        status: "AUTHORIZED",
        fileSizeBytes: initialFileSize,
        ...auditFields,
      },
      select: { id: true },
    });
    downloadRecordId = created.id;
    });
  } catch (error) {
    if (error instanceof DownloadLimitError && !duplicate) await writeFailure();
    throw error;
  }

  const token = jwt.sign(
    { kind: "lesson-download", downloadId: downloadRecordId, userId, lessonId },
    process.env.JWT_SECRET ?? "",
    { expiresIn: "5m" },
  );
  const apiRoot = (process.env.API_PUBLIC_URL ?? "http://localhost:5000").replace(/\/$/u, "");

  const previousDownload = await prisma.download.findFirst({
    where: { lessonId, fileSizeBytes: { not: null } },
    select: { fileSizeBytes: true },
  });

  return {
    lessonId: lesson.id,
    courseId: lesson.course.id,
    title: lesson.title,
    downloadUrl: `${apiRoot}/api/v1/downloads/file/${encodeURIComponent(token)}`,
    duplicate,
    usage: await getDownloadUsage(userId),
    fileSizeBytes: previousDownload?.fileSizeBytes ? Number(previousDownload.fileSizeBytes) : null,
  };
}

export async function getAuthorizedDownload(
  token: string,
  rangeHeader?: string,
) {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) throw new DownloadLimitError("Download authorization is not configured.", 503);
  let payload: { kind?: string; downloadId?: string; userId?: string; lessonId?: string };
  try {
    const decoded = jwt.verify(token, secret, { algorithms: ["HS256"] });
    if (typeof decoded === "string") throw new Error("Invalid token");
    payload = decoded as typeof payload;
  } catch {
    throw new DownloadLimitError("This download link is invalid or expired. Request a new download.", 401);
  }
  if (payload.kind !== "lesson-download" ||
    typeof payload.downloadId !== "string" || !payload.downloadId || payload.downloadId.length > 100 ||
    typeof payload.userId !== "string" || !payload.userId || payload.userId.length > 100 ||
    typeof payload.lessonId !== "string" || !payload.lessonId || payload.lessonId.length > 100) {
    throw new DownloadLimitError("This download link is invalid.", 401);
  }

  const record = await prisma.download.findFirst({
    where: { id: payload.downloadId, userId: payload.userId, lessonId: payload.lessonId, status: { in: ["AUTHORIZED", "STREAMING", "COMPLETED", "FAILED"] } },
    select: {
      id: true,
      userId: true,
      lessonId: true,
      createdAt: true,
      plan: true,
      lesson: { select: { videoUrl: true, title: true, courseId: true, course: { select: { title: true, published: true, minimumPlan: true } } } },
    },
  });
  if (!record) {
    throw new DownloadLimitError("This download authorization is no longer valid.", 401);
  }
  const localPath = getLocalVideoPathForLesson(record.lessonId);
  if (!record.lesson.course.published || record.lesson.course.title === INTERNAL_TEST_COURSE_TITLE || (!record.lesson.videoUrl && !localPath)) {
    throw new DownloadLimitError("This course content is unavailable.", 404);
  }
  const enrollment = await prisma.enrollment.findUnique({
    where: { userId_courseId: { userId: record.userId, courseId: record.lesson.courseId } },
    select: { id: true },
  });
  if (!enrollment) throw new DownloadLimitError("Course enrollment is required.", 403);
  const usage = await getDownloadUsage(record.userId);
  if ((getPlanRank(usage.plan) ?? 0) < (getPlanRank(record.lesson.course.minimumPlan) ?? Number.MAX_SAFE_INTEGER)) {
    throw new DownloadLimitError("Your subscription no longer includes this download.", 403);
  }

  const maxSimultaneous = getSimultaneousDownloadLimit(usage.plan);
  if (maxSimultaneous !== null) {
    const activeStreams = await prisma.download.count({
      where: {
        userId: record.userId,
        status: "STREAMING",
        id: { not: record.id },
        createdAt: { gte: new Date(Date.now() - 15 * 60 * 1000) },
      },
    });
    if (activeStreams >= maxSimultaneous) {
      throw new DownloadLimitError(
        `You have reached your limit of ${maxSimultaneous} simultaneous active download(s). Please wait for an existing download to finish.`,
        429,
      );
    }
  }

  if (localPath) {
    try {
      const stat = fs.statSync(localPath);
      await prisma.download.update({ where: { id: record.id }, data: { fileSizeBytes: BigInt(stat.size) } }).catch(() => undefined);
    } catch {
      // ignore stat error
    }
    const upstream = createLocalFileStreamResponse(localPath, rangeHeader);
    return { upstream: upstream as unknown as globalThis.Response, title: record.lesson.title, downloadId: record.id };
  }

  if (!record.lesson.videoUrl) {
    throw new DownloadLimitError("This course content is unavailable.", 404);
  }
  const source = validateCourseDownloadUrl(record.lesson.videoUrl);
  let upstream: globalThis.Response;
  try {
    upstream = await fetch(source, {
      headers: rangeHeader ? { Range: rangeHeader } : {},
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    await markDownloadFailed(record.id).catch((statusError) => {
      console.error("Unable to mark unavailable download as failed:", statusError);
    });
    throw new DownloadLimitError("The course video is temporarily unavailable.", 502);
  }
  if (!upstream.ok || !upstream.body) {
    await markDownloadFailed(record.id).catch((statusError) => {
      console.error("Unable to mark unavailable download as failed:", statusError);
    });
    throw new DownloadLimitError("The course video is temporarily unavailable.", 502);
  }
  const contentLength = upstream.headers.get("content-length");
  const contentRange = upstream.headers.get("content-range");
  const totalBytes = contentRange?.match(/\/(\d+)$/u)?.[1] ?? (upstream.status === 206 ? null : contentLength);
  if (totalBytes && /^\d+$/u.test(totalBytes)) {
    await prisma.download.update({ where: { id: record.id }, data: { fileSizeBytes: BigInt(totalBytes) } }).catch(() => undefined);
  }
  return { upstream, title: record.lesson.title, downloadId: record.id };
}

export async function markDownloadStreaming(downloadId: string) {
  await prisma.download.updateMany({
    where: { id: downloadId, status: { in: ["AUTHORIZED", "FAILED"] } },
    data: { status: "STREAMING" },
  });
}

export async function markDownloadCompleted(downloadId: string, measuredFullFileSize?: number) {
  const fileSizeBytes = Number.isSafeInteger(measuredFullFileSize) && measuredFullFileSize! > 0
    ? BigInt(measuredFullFileSize!)
    : undefined;
  await prisma.download.updateMany({
    where: { id: downloadId, status: { in: ["AUTHORIZED", "STREAMING"] } },
    data: { status: "COMPLETED", ...(fileSizeBytes === undefined ? {} : { fileSizeBytes }) },
  });
}

export async function markDownloadFailed(downloadId: string) {
  await prisma.download.updateMany({
    where: { id: downloadId, status: { in: ["AUTHORIZED", "STREAMING"] } },
    data: { status: "FAILED" },
  });
}

async function lookupRemoteFileSize(videoUrl: string): Promise<bigint | null> {
  try {
    const source = validateCourseDownloadUrl(videoUrl);
    const response = await fetch(source, {
      method: "HEAD",
      redirect: "error",
      signal: AbortSignal.timeout(2_500),
    });
    const contentLength = response.headers.get("content-length");
    if (!response.ok || !contentLength || !/^\d+$/u.test(contentLength)) return null;
    const fileSize = BigInt(contentLength);
    return fileSize > 0n ? fileSize : null;
  } catch {
    return null;
  }
}

type DownloadHistoryCursor = { id: string; createdAt: Date };

function encodeDownloadHistoryCursor(value: DownloadHistoryCursor): string {
  return Buffer.from(JSON.stringify({ id: value.id, createdAt: value.createdAt.toISOString() }), "utf8").toString("base64url");
}

function decodeDownloadHistoryCursor(cursor: string): DownloadHistoryCursor {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as { id?: unknown; createdAt?: unknown };
    const date = typeof parsed.createdAt === "string" ? new Date(parsed.createdAt) : null;
    if (typeof parsed.id !== "string" || !parsed.id.trim() || !date || Number.isNaN(date.getTime())) throw new Error("Invalid cursor");
    return { id: parsed.id.trim(), createdAt: date };
  } catch {
    throw new DownloadLimitError("Download history cursor is invalid.", 400);
  }
}

export async function getDownloadHistoryPage(
  userId: string,
  options: { cursor?: string; limit?: number } = {},
) {
  const limit = Math.min(Math.max(Math.trunc(options.limit ?? 50), 1), 100);
  const decodedCursor = options.cursor ? decodeDownloadHistoryCursor(options.cursor) : null;
  if (decodedCursor) {
    const cursorRecord = await prisma.download.findFirst({
      where: { id: decodedCursor.id, userId },
      select: { id: true },
    });
    if (!cursorRecord) throw new DownloadLimitError("Download history cursor is invalid.", 400);
  }
  // Download links expire after five minutes. Move unused authorizations to a
  // final, non-counting state once their signed link can no longer be used.
  const staleThreshold = new Date(Date.now() - 5 * 60_000);
  const records = await prisma.download.findMany({
    where: {
      userId,
      ...(decodedCursor ? {
        OR: [
          { createdAt: { lt: decodedCursor.createdAt } },
          { createdAt: decodedCursor.createdAt, id: { lt: decodedCursor.id } },
        ],
      } : {}),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit + 1,
    select: {
      id: true,
      createdAt: true,
      status: true,
      plan: true,
      fileSizeBytes: true,
      lesson: {
        select: {
          id: true,
          title: true,
          videoUrl: true,
          downloads: {
            where: { fileSizeBytes: { not: null } },
            orderBy: { createdAt: "desc" },
            take: 1,
            select: { fileSizeBytes: true },
          },
          course: { select: { title: true, thumbnail: true } },
        },
      },
    },
  });
  const hasMore = records.length > limit;
  const pageRecords = records.slice(0, limit);
  const nextCursor = hasMore && pageRecords.length
    ? encodeDownloadHistoryCursor({ id: pageRecords[pageRecords.length - 1].id, createdAt: pageRecords[pageRecords.length - 1].createdAt })
    : null;
  const expiredAuthorizationIds = pageRecords
    .filter((record) => record.status === "AUTHORIZED" && record.createdAt < staleThreshold)
    .map((record) => record.id);
  if (expiredAuthorizationIds.length) {
    await prisma.download.updateMany({
      where: { userId, id: { in: expiredAuthorizationIds }, status: "AUTHORIZED" },
      data: { status: "EXPIRED" },
    }).catch(() => undefined);
  }
  const visibleRecords = pageRecords.filter((record) => record.lesson.course.title !== INTERNAL_TEST_COURSE_TITLE);
  const fileSizesByLesson = new Map<string, bigint>();
  const unknownCompletedLessons = new Map<string, string>();
  for (const record of visibleRecords) {
    const size = record.fileSizeBytes ?? record.lesson.downloads[0]?.fileSizeBytes ?? null;
    if (size !== null) {
      fileSizesByLesson.set(record.lesson.id, size);
    } else if (record.status === "COMPLETED") {
      const localVideo = getLocalVideoPathForLesson(record.lesson.id);
      if (localVideo && fs.existsSync(localVideo)) {
        try {
          fileSizesByLesson.set(record.lesson.id, BigInt(fs.statSync(localVideo).size));
          continue;
        } catch {
          // Try the configured remote asset if the local file cannot be read.
        }
      }
      if (record.lesson.videoUrl) unknownCompletedLessons.set(record.lesson.id, record.lesson.videoUrl);
    }
  }
  // Legacy rows may predate byte counting. Probe a small number of distinct,
  // allow-listed media URLs once and persist the discovered size for reuse.
  await Promise.all([...unknownCompletedLessons.entries()].slice(0, 8).map(async ([lessonId, videoUrl]) => {
    const size = await lookupRemoteFileSize(videoUrl);
    if (size === null) return;
    fileSizesByLesson.set(lessonId, size);
    await prisma.download.updateMany({
      where: { lessonId, status: "COMPLETED", fileSizeBytes: null },
      data: { fileSizeBytes: size },
    }).catch(() => undefined);
  }));

  const items = visibleRecords.map((record) => {
    let size = fileSizesByLesson.has(record.lesson.id)
      ? Number(fileSizesByLesson.get(record.lesson.id))
      : null;
    const lesson = {
      id: record.lesson.id,
      title: record.lesson.title,
      course: record.lesson.course,
    };
    if (size === null) {
      const localVideo = getLocalVideoPathForLesson(lesson.id);
      if (localVideo && fs.existsSync(localVideo)) {
        try {
          size = fs.statSync(localVideo).size;
        } catch {
          // ignore
        }
      }
    }
    return {
      ...record,
      status: expiredAuthorizationIds.includes(record.id) ? "EXPIRED" : record.status,
      lesson,
      fileSizeBytes: size,
    };
  });
  return { items, nextCursor, hasMore, limit };
}

export async function getDownloadHistory(userId: string) {
  return (await getDownloadHistoryPage(userId, { limit: 100 })).items;
}
