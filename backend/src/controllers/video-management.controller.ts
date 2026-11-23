import type { Response } from "express";
import type { AuthenticatedRequest } from "../middleware/auth.js";
import {
  attachLessonMedia,
  detachLessonMedia,
  getCourseMediaAudit,
  getLessonMediaStatus,
  VideoManagementError,
} from "../services/video-management.service.js";
import { LessonSubtitleError, replaceLessonSubtitles } from "../services/subtitle.service.js";

export async function attachMedia(
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> {
  try {
    const lessonId = req.params.lessonId;
    const { videoUrl, durationSec, overwrite } = req.body as {
      videoUrl?: unknown;
      durationSec?: unknown;
      overwrite?: unknown;
    };

    if (!lessonId || typeof lessonId !== "string") {
      res.status(400).json({ success: false, message: "Lesson ID is required." });
      return;
    }

    if (!videoUrl || typeof videoUrl !== "string") {
      res.status(400).json({
        success: false,
        message: "videoUrl is required and must be a valid HTTPS MP4 URL.",
      });
      return;
    }

    const duration = typeof durationSec === "number" ? durationSec : undefined;
    const result = await attachLessonMedia(lessonId.trim(), videoUrl.trim(), {
      durationSec: duration,
      overwrite: Boolean(overwrite),
    });

    res.json(result);
  } catch (error) {
    if (error instanceof VideoManagementError) {
      res.status(error.statusCode).json({ success: false, message: error.message });
      return;
    }
    console.error("attachMedia error:", error);
    res.status(500).json({
      success: false,
      message: "Internal server error while attaching lesson media.",
    });
  }
}

export async function detachMedia(
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> {
  try {
    const lessonId = req.params.lessonId;
    if (!lessonId || typeof lessonId !== "string") {
      res.status(400).json({ success: false, message: "Lesson ID is required." });
      return;
    }

    const result = await detachLessonMedia(lessonId.trim());
    res.json(result);
  } catch (error) {
    if (error instanceof VideoManagementError) {
      res.status(error.statusCode).json({ success: false, message: error.message });
      return;
    }
    console.error("detachMedia error:", error);
    res.status(500).json({
      success: false,
      message: "Internal server error while removing lesson media.",
    });
  }
}

export async function getMediaStatus(
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> {
  try {
    const lessonId = req.params.lessonId;
    if (!lessonId || typeof lessonId !== "string") {
      res.status(400).json({ success: false, message: "Lesson ID is required." });
      return;
    }

    const result = await getLessonMediaStatus(lessonId.trim());
    res.json({ success: true, data: result });
  } catch (error) {
    if (error instanceof VideoManagementError) {
      res.status(error.statusCode).json({ success: false, message: error.message });
      return;
    }
    console.error("getMediaStatus error:", error);
    res.status(500).json({
      success: false,
      message: "Internal server error while fetching lesson media status.",
    });
  }
}

export async function getCourseAudit(
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> {
  try {
    const courseId = req.params.courseId;
    if (!courseId || typeof courseId !== "string") {
      res.status(400).json({ success: false, message: "Course ID is required." });
      return;
    }

    const result = await getCourseMediaAudit(courseId.trim());
    res.json({ success: true, data: result });
  } catch (error) {
    if (error instanceof VideoManagementError) {
      res.status(error.statusCode).json({ success: false, message: error.message });
      return;
    }
    console.error("getCourseAudit error:", error);
    res.status(500).json({
      success: false,
      message: "Internal server error while auditing course media.",
    });
  }
}

export async function configureSubtitles(
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> {
  try {
    const lessonId = req.params.lessonId;
    if (!lessonId || typeof lessonId !== "string") {
      res.status(400).json({ success: false, message: "Lesson ID is required." });
      return;
    }

    const subtitles = await replaceLessonSubtitles(lessonId.trim(), req.body?.subtitles);
    res.json({ success: true, data: { lessonId: lessonId.trim(), subtitles } });
  } catch (error) {
    if (error instanceof LessonSubtitleError) {
      res.status(error.statusCode).json({ success: false, message: error.message });
      return;
    }
    console.error("configureSubtitles error:", error);
    res.status(500).json({
      success: false,
      message: "Internal server error while configuring lesson subtitles.",
    });
  }
}
