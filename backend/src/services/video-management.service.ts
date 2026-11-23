import prisma from "../config/prisma.js";
import { getAllowedVideoHosts, inspectDownloadableLessonUrl } from "./lesson-media-config.service.js";

export class VideoManagementError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
  ) {
    super(message);
    this.name = "VideoManagementError";
  }
}

export interface UpstreamMediaInfo {
  url: string;
  host: string;
  fileSizeBytes: number;
  contentType: string;
}

export async function validateUpstreamMedia(
  videoUrl: string,
  allowedHosts: string[] = getAllowedVideoHosts(process.env.DOWNLOAD_ALLOWED_HOSTS),
): Promise<UpstreamMediaInfo> {
  const inspection = inspectDownloadableLessonUrl(videoUrl, allowedHosts);
  if (!inspection.valid) {
    if ("reason" in inspection && inspection.reason === "host-not-allowed") {
      throw new VideoManagementError(
        "The lesson media host is not configured for downloads. Add its exact hostname to DOWNLOAD_ALLOWED_HOSTS.",
        400,
      );
    }
    if ("reason" in inspection && inspection.reason === "unsupported-media") {
      throw new VideoManagementError(
        "Media must be a direct HTTPS URL pointing to an .mp4 video file.",
        400,
      );
    }
    throw new VideoManagementError("Invalid downloadable video URL.", 400);
  }

  const targetUrl = inspection.url;
  let upstream: Response;
  try {
    upstream = await fetch(targetUrl.href, {
      method: "HEAD",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    // Fall back to Range GET if HEAD is not supported by upstream
    if (upstream.status === 405 || upstream.status === 501) {
      upstream = await fetch(targetUrl.href, {
        method: "GET",
        headers: { Range: "bytes=0-0" },
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
    }
  } catch (err) {
    throw new VideoManagementError(
      `Unable to reach upstream video source: ${err instanceof Error ? err.message : "Network error"}`,
      502,
    );
  }

  if (!upstream.ok && upstream.status !== 206) {
    throw new VideoManagementError(
      `Upstream storage returned HTTP ${upstream.status}. Ensure the file is uploaded and publicly accessible.`,
      upstream.status === 404 ? 404 : 502,
    );
  }

  const contentType = upstream.headers.get("content-type") || "";
  if (!contentType.toLowerCase().includes("video")) {
    throw new VideoManagementError(
      `Upstream Content-Type is "${contentType}". Expected a video/mp4 stream.`,
      400,
    );
  }

  const contentLength = upstream.headers.get("content-length");
  const contentRange = upstream.headers.get("content-range");
  const totalBytesStr = contentRange?.match(/\/(\d+)$/u)?.[1] ?? contentLength;
  const fileSizeBytes = totalBytesStr && /^\d+$/u.test(totalBytesStr) ? Number(totalBytesStr) : 0;

  if (fileSizeBytes <= 0) {
    throw new VideoManagementError("Upstream video source returned 0 bytes.", 400);
  }

  // Maximum allowed file size: 2 GB
  const MAX_FILE_SIZE = 2 * 1024 * 1024 * 1024;
  if (fileSizeBytes > MAX_FILE_SIZE) {
    throw new VideoManagementError(
      `Video file size (${(fileSizeBytes / 1024 / 1024).toFixed(1)} MB) exceeds the maximum limit of 2 GB.`,
      400,
    );
  }

  return {
    url: targetUrl.href,
    host: targetUrl.hostname,
    fileSizeBytes,
    contentType,
  };
}

export interface AttachLessonMediaOptions {
  durationSec?: number;
  overwrite?: boolean;
}

export async function attachLessonMedia(
  lessonId: string,
  videoUrl: string,
  optionsOrDuration?: number | AttachLessonMediaOptions,
) {
  const options: AttachLessonMediaOptions =
    typeof optionsOrDuration === "number"
      ? { durationSec: optionsOrDuration }
      : optionsOrDuration ?? {};

  const lesson = await prisma.lesson.findUnique({
    where: { id: lessonId },
    include: { course: { select: { id: true, title: true } } },
  });

  if (!lesson) {
    throw new VideoManagementError("Lesson not found.", 404);
  }

  const mediaInfo = await validateUpstreamMedia(videoUrl);

  // Safety Guard: Require explicit overwrite confirmation if lesson already has a different attached video URL
  if (lesson.videoUrl && lesson.videoUrl !== mediaInfo.url && !options.overwrite) {
    throw new VideoManagementError(
      `Lesson "${lesson.title}" already has an attached video URL ('${lesson.videoUrl}'). Pass overwrite: true to explicitly replace it.`,
      409,
    );
  }

  const duration =
    typeof options.durationSec === "number" && options.durationSec > 0
      ? Math.round(options.durationSec)
      : lesson.durationSec;

  // Update videoUrl while explicitly PRESERVING existing youtubeVideoId
  const updatedLesson = await prisma.lesson.update({
    where: { id: lesson.id },
    data: {
      videoUrl: mediaInfo.url,
      durationSec: duration,
      // Note: youtubeVideoId is left untouched so both YouTube playback and MP4 downloads are supported!
    },
    select: {
      id: true,
      title: true,
      videoUrl: true,
      youtubeVideoId: true,
      durationSec: true,
      courseId: true,
      course: { select: { title: true } },
    },
  });

  // Safety rule: Never create or modify any Download table records during video attachment.
  // Download records are exclusively for user downloads, daily quota tracking, and user audit history.

  return {
    success: true,
    message: `Authorized MP4 media attached successfully to "${updatedLesson.title}".`,
    data: {
      lessonId: updatedLesson.id,
      courseTitle: updatedLesson.course.title,
      lessonTitle: updatedLesson.title,
      videoUrl: updatedLesson.videoUrl,
      youtubeVideoId: updatedLesson.youtubeVideoId,
      fileSizeBytes: mediaInfo.fileSizeBytes,
      durationSec: updatedLesson.durationSec,
      hasYouTubePlayback: Boolean(updatedLesson.youtubeVideoId),
      hasDownloadableMp4: true,
    },
  };
}

export async function detachLessonMedia(lessonId: string) {
  const lesson = await prisma.lesson.findUnique({
    where: { id: lessonId },
    select: { id: true, title: true, videoUrl: true, youtubeVideoId: true },
  });

  if (!lesson) {
    throw new VideoManagementError("Lesson not found.", 404);
  }

  await prisma.lesson.update({
    where: { id: lessonId },
    data: { videoUrl: null },
  });

  return {
    success: true,
    message: `Hosted MP4 media removed from "${lesson.title}".`,
    data: {
      lessonId: lesson.id,
      hasYouTubePlayback: Boolean(lesson.youtubeVideoId),
      hasDownloadableMp4: false,
    },
  };
}

export async function getLessonMediaStatus(lessonId: string) {
  const lesson = await prisma.lesson.findUnique({
    where: { id: lessonId },
    select: {
      id: true,
      title: true,
      videoUrl: true,
      youtubeVideoId: true,
      durationSec: true,
      course: { select: { id: true, title: true } },
      downloads: {
        where: { fileSizeBytes: { not: null } },
        take: 1,
        select: { fileSizeBytes: true },
      },
    },
  });

  if (!lesson) {
    throw new VideoManagementError("Lesson not found.", 404);
  }

  const hasHostedMp4 = Boolean(lesson.videoUrl);
  const hasYouTube = Boolean(lesson.youtubeVideoId);
  const fileSizeBytes = lesson.downloads[0]?.fileSizeBytes
    ? Number(lesson.downloads[0].fileSizeBytes)
    : null;

  return {
    lessonId: lesson.id,
    lessonTitle: lesson.title,
    courseTitle: lesson.course.title,
    hasHostedMp4,
    videoUrl: lesson.videoUrl,
    hasYouTube,
    youtubeVideoId: lesson.youtubeVideoId,
    fileSizeBytes,
    durationSec: lesson.durationSec,
    downloadStatus: hasHostedMp4 ? "ready" : hasYouTube ? "needs_upload" : "missing_all",
  };
}

export async function getCourseMediaAudit(courseIdOrTitle: string) {
  const course = await prisma.course.findFirst({
    where: {
      OR: [{ id: courseIdOrTitle }, { title: courseIdOrTitle }],
    },
    include: {
      lessons: {
        orderBy: { position: "asc" },
        include: {
          downloads: {
            where: { fileSizeBytes: { not: null } },
            take: 1,
            select: { fileSizeBytes: true },
          },
        },
      },
    },
  });

  if (!course) {
    throw new VideoManagementError("Course not found.", 404);
  }

  const lessonsAudit = course.lessons.map((lesson) => {
    const hasHostedMp4 = Boolean(lesson.videoUrl);
    const hasYouTube = Boolean(lesson.youtubeVideoId);
    const fileSizeBytes = lesson.downloads[0]?.fileSizeBytes
      ? Number(lesson.downloads[0].fileSizeBytes)
      : null;

    let downloadStatus: "ready" | "needs_upload" | "missing_all";
    if (hasHostedMp4) {
      downloadStatus = "ready";
    } else if (hasYouTube) {
      downloadStatus = "needs_upload";
    } else {
      downloadStatus = "missing_all";
    }

    return {
      lessonId: lesson.id,
      position: lesson.position,
      lessonTitle: lesson.title,
      hasYouTube,
      youtubeVideoId: lesson.youtubeVideoId,
      hasHostedMp4,
      videoUrl: lesson.videoUrl,
      fileSizeBytes,
      downloadStatus,
    };
  });

  const totalLessons = lessonsAudit.length;
  const readyLessons = lessonsAudit.filter((l) => l.downloadStatus === "ready").length;
  const pendingLessons = lessonsAudit.filter((l) => l.downloadStatus === "needs_upload").length;

  return {
    courseId: course.id,
    courseTitle: course.title,
    totalLessons,
    readyLessons,
    pendingLessons,
    isComplete: readyLessons === totalLessons && totalLessons > 0,
    lessons: lessonsAudit,
  };
}
