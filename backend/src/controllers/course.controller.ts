
import type { Request, Response, NextFunction } from "express";
import type { AuthenticatedRequest } from "../middleware/auth.js";
import { Readable } from "node:stream";
import {
  CourseAccessError,
  enrollUserInCourse,
  getEnrolledCourse,
  getPublishedCourses,
  getUserEnrolledCourses,
  getAuthorizedLessonStream,
  getAuthorizedLessonThumbnail,
  saveLessonProgress,
  getEffectiveUserPlan,
} from "../services/course.service.js";
import { getWatchUsageForUser } from "../services/watch-usage.service.js";

export async function getWatchUsage(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  if (!req.userId) {
    res.status(401).json({ success: false, message: "Please log in." });
    return;
  }
  try {
    const plan = await getEffectiveUserPlan(req.userId);
    res.status(200).json({ success: true, data: await getWatchUsageForUser(req.userId, plan) });
  } catch (error) {
    next(error);
  }
}

export async function listCourses(
  _req: Request,
  res: Response,
  next: NextFunction,
) {
  try {
    const courses = await getPublishedCourses();
    res.status(200).json({
      success: true,
      data: courses,
    });
  } catch (error) {
    next(error);
  }
}

export async function enrollInCourse(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  if (!req.userId) {
    res.status(401).json({ success: false, message: "Please log in." });
    return;
  }

  const courseId = req.params.courseId;
  if (typeof courseId !== "string" || !courseId) {
    res.status(400).json({ success: false, message: "Course ID is required." });
    return;
  }

  try {
    const data = await enrollUserInCourse(req.userId, courseId);
    res.status(201).json({
      success: true,
      message: "You are enrolled in this course.",
      data,
    });
  } catch (error) {
    if (error instanceof CourseAccessError) {
      res.status(error.statusCode).json({ success: false, message: error.message });
      return;
    }
    next(error);
  }
}

export async function getCourseLearning(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  if (!req.userId) {
    res.status(401).json({ success: false, message: "Please log in." });
    return;
  }

  const courseId = req.params.courseId;
  if (typeof courseId !== "string" || !courseId) {
    res.status(400).json({ success: false, message: "Course ID is required." });
    return;
  }

  try {
    const data = await getEnrolledCourse(req.userId, courseId);
    res.status(200).json({ success: true, data });
  } catch (error) {
    if (error instanceof CourseAccessError) {
      res.status(error.statusCode).json({ success: false, message: error.message });
      return;
    }
    next(error);
  }
}

export async function getMyCourses(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  if (!req.userId) {
    res.status(401).json({ success: false, message: "Please log in." });
    return;
  }

  try {
    const data = await getUserEnrolledCourses(req.userId);
    res.status(200).json({ success: true, data });
  } catch (error) {
    next(error);
  }
}

export async function updateLessonProgress(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  if (!req.userId) {
    res.status(401).json({ success: false, message: "Please log in." });
    return;
  }

  const lessonId = req.params.lessonId;
  const { watchedSeconds, mediaDurationSeconds, completed } = req.body as {
    watchedSeconds?: unknown;
    mediaDurationSeconds?: unknown;
    completed?: unknown;
  };

  if (
    typeof lessonId !== "string" ||
    !lessonId ||
    typeof watchedSeconds !== "number" ||
    !Number.isFinite(watchedSeconds) ||
    watchedSeconds < 0 ||
    (mediaDurationSeconds !== undefined && (
      typeof mediaDurationSeconds !== "number" ||
      !Number.isFinite(mediaDurationSeconds) ||
      mediaDurationSeconds <= 0 ||
      mediaDurationSeconds > 86_400
    )) ||
    (completed !== undefined && typeof completed !== "boolean")
  ) {
    res.status(400).json({
      success: false,
      message: "Valid lesson progress is required.",
    });
    return;
  }

  try {
    const data = mediaDurationSeconds === undefined
      ? await saveLessonProgress(req.userId, lessonId, watchedSeconds)
      : await saveLessonProgress(req.userId, lessonId, watchedSeconds, mediaDurationSeconds as number);
    res.status(200).json({ success: true, data });
  } catch (error) {
    if (error instanceof CourseAccessError) {
      res.status(error.statusCode).json({ success: false, message: error.message });
      return;
    }
    next(error);
  }
}

export async function streamLessonVideo(req: AuthenticatedRequest, res: Response): Promise<void> {
  const token = req.params.token;
  if (typeof token !== "string" || !token) {
    res.status(400).json({ success: false, message: "Video access token is required." });
    return;
  }
  const quality = typeof req.query?.quality === "string" ? req.query.quality : undefined;
  try {
    const { upstream, title } = await getAuthorizedLessonStream(token, req.get("range"), quality);
    res.status(upstream.status === 206 || upstream.status === 416 ? upstream.status : 200);
    const rawType = upstream.headers.get("content-type") ?? "video/mp4";
    const contentType = rawType.toLowerCase().includes("video/mp4") ? "video/mp4" : rawType;
    res.setHeader("Content-Type", contentType);
    res.setHeader("Content-Disposition", `inline; filename="${title.replace(/[\r\n"\\]/gu, "_")}.mp4"`);
    res.setHeader("Accept-Ranges", upstream.headers.get("accept-ranges") ?? "bytes");
    res.setHeader("Access-Control-Expose-Headers", "Content-Range, Content-Length, Accept-Ranges");
    res.setHeader("X-Content-Type-Options", "nosniff");
    const length = upstream.headers.get("content-length");
    const range = upstream.headers.get("content-range");
    if (length) res.setHeader("Content-Length", length);
    if (range) res.setHeader("Content-Range", range);
    const videoStream = Readable.fromWeb(upstream.body as import("node:stream/web").ReadableStream);
    let finalized = false;

    const cleanup = (error?: Error) => {
      if (finalized) return;
      finalized = true;

      if (!videoStream.destroyed) {
        videoStream.destroy();
      }
      void upstream.body?.cancel().catch(() => undefined);

      if (error) {
        if (!res.headersSent) {
          res.removeHeader("Content-Disposition");
          res.removeHeader("Content-Range");
          res.removeHeader("Content-Length");
          res.status(502).json({ success: false, message: "Video stream failed." });
        } else if (!res.destroyed) {
          res.destroy(error);
        }
      } else if (!res.writableFinished && !res.destroyed) {
        res.destroy();
      }
    };

    videoStream.once("error", (error) => {
      cleanup(error instanceof Error ? error : new Error(String(error)));
    });

    res.once("error", (error) => {
      cleanup(error instanceof Error ? error : new Error(String(error)));
    });

    res.once("close", () => {
      if (!res.writableFinished) {
        cleanup(new Error("Client disconnected during playback."));
      }
    });

    res.once("finish", () => {
      finalized = true;
    });

    videoStream.pipe(res);
  } catch (error) {
    if (error instanceof CourseAccessError) {
      res.status(error.statusCode).json({ success: false, message: error.message });
      return;
    }
    console.error("Lesson stream error:", error);
    res.status(500).json({ success: false, message: "Unable to play this lesson." });
  }
}

export async function previewLessonThumbnail(req: Request, res: Response): Promise<void> {
  const token = req.params.token;
  if (typeof token !== "string" || !token) {
    res.status(400).json({ success: false, message: "Thumbnail access token is required." });
    return;
  }
  const time = Math.max(0, Math.floor(Number(req.query.time || 0)));
  try {
    const { stream, contentType } = await getAuthorizedLessonThumbnail(token, time);
    res.setHeader("Content-Type", contentType);
    res.setHeader("Cache-Control", "public, max-age=86400");
    stream.pipe(res);
  } catch (error) {
    if (error instanceof CourseAccessError) {
      res.status(error.statusCode).json({ success: false, message: error.message });
      return;
    }
    res.status(404).json({ success: false, message: "Thumbnail unavailable." });
  }
}
