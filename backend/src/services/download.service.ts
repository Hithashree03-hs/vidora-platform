
import type { Prisma } from "@prisma/client";
import jwt from "jsonwebtoken";
import prisma from "../config/prisma.js";
import { getAllowedVideoHosts, inspectDownloadableLessonUrl } from "./lesson-media-config.service.js";

type DownloadDb = typeof prisma | Prisma.TransactionClient;

const DAILY_DOWNLOAD_LIMITS = {
  FREE: 1,
  BRONZE: 5,
  SILVER: 15,
  GOLD: Infinity,
} as const;

type Plan = keyof typeof DAILY_DOWNLOAD_LIMITS;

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
}

function getDayStart(): Date {
  const istOffsetMs = 5.5 * 60 * 60 * 1000;
  const nowInIst = new Date(Date.now() + istOffsetMs);
  nowInIst.setUTCHours(0, 0, 0, 0);
  return new Date(nowInIst.getTime() - istOffsetMs);
}

export async function getDownloadUsage(
  userId: string,
  db: DownloadDb = prisma,
) {
  const now = new Date();

  const [user, activeSubscription, downloadsToday] =
    await Promise.all([
      db.user.findUnique({
        where: { id: userId },
        select: { id: true, plan: true },
      }),
      db.subscription.findFirst({
        where: {
          userId,
          status: { in: ["ACTIVE", "CANCELLED"] },
          plan: { not: "FREE" },
          expiresAt: { gt: now },
        },
        orderBy: { expiresAt: "desc" },
        select: { plan: true, expiresAt: true },
      }),
      db.download.count({
        where: {
          userId,
          status: { in: ["AUTHORIZED", "STREAMING", "COMPLETED"] },
          createdAt: { gte: getDayStart() },
        },
      }),
    ]);

  if (!user) {
    throw new DownloadLimitError("User not found.", 404);
  }

  // Never trust User.plan alone for paid access.
  const plan: Plan = activeSubscription
    ? activeSubscription.plan
    : "FREE";

  const limit = DAILY_DOWNLOAD_LIMITS[plan];

  return {
    plan,
    used: downloadsToday,
    limit: Number.isFinite(limit) ? limit : null,
    remaining: Number.isFinite(limit)
      ? Math.max(0, limit - downloadsToday)
      : null,
    expiresAt: activeSubscription?.expiresAt ?? null,
  };
}

export async function recordLessonDownload(
  userId: string,
  lessonId: string,
  metadata: DownloadAuditMetadata = {},
) {
  const writeFailure = async () => {
    const usage = await getDownloadUsage(userId).catch(() => ({ plan: "FREE" as Plan }));
    await prisma.download.create({
      data: { userId, lessonId, plan: usage.plan, status: "FAILED", ...metadata },
    }).catch(() => undefined);
  };
  const lesson = await prisma.lesson.findUnique({
    where: { id: lessonId },
    select: {
      id: true,
      title: true,
      videoUrl: true,
      course: { select: { id: true, published: true, minimumPlan: true } },
    },
  });

  if (!lesson || !lesson.course.published) {
    throw new DownloadLimitError(
      "Lesson not found or not available.",
      404,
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

  if (!lesson.videoUrl) {
    await writeFailure();
    throw new DownloadLimitError(
      "This lesson does not have a downloadable video URL.",
      409,
    );
  }

  try {
    validateCourseDownloadUrl(lesson.videoUrl);
  } catch (error) {
    await writeFailure();
    throw error;
  }

  const currentUsage = await getDownloadUsage(userId);
  const planRanks: Record<Plan, number> = { FREE: 0, BRONZE: 1, SILVER: 2, GOLD: 3 };
  if (planRanks[currentUsage.plan] < planRanks[lesson.course.minimumPlan]) {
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

    const existingToday = await tx.download.findFirst({
      where: { userId, lessonId, createdAt: { gte: getDayStart() }, status: { in: ["AUTHORIZED", "STREAMING", "COMPLETED", "FAILED"] } },
      orderBy: { createdAt: "desc" },
      select: { id: true, status: true },
    });
    if (existingToday) {
      duplicate = true;
      downloadRecordId = existingToday.id;
      if (existingToday.status === "FAILED") {
        const usage = await getDownloadUsage(userId, tx);
        if (usage.remaining !== null && usage.remaining <= 0) {
          throw new DownloadLimitError(
            `Your ${usage.plan} plan allows ${usage.limit} download(s) per day. Try again tomorrow or upgrade your plan.`,
            429,
          );
        }
        await tx.download.updateMany({
          where: { id: existingToday.id, status: "FAILED" },
          data: { status: "AUTHORIZED", plan: usage.plan, ...metadata },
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

    if (planRanks[usage.plan] < planRanks[lesson.course.minimumPlan]) {
      throw new DownloadLimitError(`This lesson requires the ${lesson.course.minimumPlan} plan.`, 403);
    }

    const created = await tx.download.create({
      data: {
        userId,
        lessonId,
        plan: usage.plan,
        status: "AUTHORIZED",
        ...metadata,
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

  return {
    lessonId: lesson.id,
    title: lesson.title,
    downloadUrl: `${apiRoot}/api/v1/downloads/file/${encodeURIComponent(token)}`,
    duplicate,
    usage: await getDownloadUsage(userId),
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
      lesson: { select: { videoUrl: true, title: true, courseId: true, course: { select: { published: true, minimumPlan: true } } } },
    },
  });
  if (!record) {
    throw new DownloadLimitError("This download authorization is no longer valid.", 401);
  }
  if (!record.lesson.course.published || !record.lesson.videoUrl) {
    throw new DownloadLimitError("This course content is unavailable.", 404);
  }
  const enrollment = await prisma.enrollment.findUnique({
    where: { userId_courseId: { userId: record.userId, courseId: record.lesson.courseId } },
    select: { id: true },
  });
  if (!enrollment) throw new DownloadLimitError("Course enrollment is required.", 403);
  const usage = await getDownloadUsage(record.userId);
  const ranks: Record<Plan, number> = { FREE: 0, BRONZE: 1, SILVER: 2, GOLD: 3 };
  if (ranks[usage.plan] < ranks[record.lesson.course.minimumPlan]) {
    throw new DownloadLimitError("Your subscription no longer includes this download.", 403);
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
  const totalBytes = contentRange?.match(/\/(\d+)$/u)?.[1] ?? contentLength;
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

export async function markDownloadCompleted(downloadId: string) {
  await prisma.download.updateMany({
    where: { id: downloadId, status: { in: ["AUTHORIZED", "STREAMING"] } },
    data: { status: "COMPLETED" },
  });
}

export async function markDownloadFailed(downloadId: string) {
  await prisma.download.updateMany({
    where: { id: downloadId, status: { in: ["AUTHORIZED", "STREAMING"] } },
    data: { status: "FAILED" },
  });
}

export async function getDownloadHistory(userId: string) {
  const records = await prisma.download.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
    take: 200,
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
          course: { select: { title: true, thumbnail: true } },
        },
      },
    },
  });
  return records.map((record) => ({
    ...record,
    fileSizeBytes: record.fileSizeBytes === null ? null : Number(record.fileSizeBytes),
  }));
}
