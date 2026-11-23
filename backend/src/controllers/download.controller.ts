
import type { Response } from "express";
import { Readable } from "node:stream";
import type { AuthenticatedRequest } from "../middleware/auth.js";
import {
  DownloadLimitError,
  getAuthorizedDownload,
  getDownloadHistoryPage,
  getDownloadUsage,
  markDownloadCompleted,
  markDownloadFailed,
  markDownloadStreaming,
  recordLessonDownload,
} from "../services/download.service.js";

export async function getMyDownloadUsage(
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> {
  try {
    const userId = req.userId;

    if (!userId) {
      res.status(401).json({
        success: false,
        message: "Please log in.",
      });
      return;
    }

    const usage = await getDownloadUsage(userId);

    res.json({ success: true, data: usage });
  } catch (error) {
    if (error instanceof DownloadLimitError) {
      res.status(error.statusCode).json({
        success: false,
        message: error.message,
      });
      return;
    }

    console.error("Download usage error:", error);
    res.status(500).json({
      success: false,
      message: "Unable to retrieve download usage.",
    });
  }
}

export async function downloadLesson(
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> {
  try {
    const userId = req.userId;
    const lessonId = req.params.lessonId;

    if (!userId) {
      res.status(401).json({
        success: false,
        message: "Please log in.",
      });
      return;
    }

    if (typeof lessonId !== "string" || !lessonId.trim()) {
      res.status(400).json({
        success: false,
        message: "Lesson ID is required.",
      });
      return;
    }

    const userAgent = req.get("user-agent") ?? "";
    const browserMatch = userAgent.match(/(Edg|Edge|Firefox|Chrome|CriOS|Safari)\/([\d.]+)/i);
    const browserName = browserMatch?.[1]?.toLowerCase().startsWith("edg")
      ? "Edge"
      : browserMatch?.[1] === "CriOS" ? "Chrome iOS" : browserMatch?.[1] ?? "Unknown";
    const operatingSystem = /Windows/i.test(userAgent) ? "Windows"
      : /Android/i.test(userAgent) ? "Android"
        : /iPhone|iPad|iOS/i.test(userAgent) ? "iOS"
          : /Mac OS/i.test(userAgent) ? "macOS"
            : /Linux/i.test(userAgent) ? "Linux" : "Unknown";
    const deviceInfo = /iPad|Tablet/i.test(userAgent) ? "Tablet"
      : /Mobile|iPhone|Android/i.test(userAgent) ? "Mobile" : "Desktop";
    const courseId = typeof req.body?.courseId === "string" ? req.body.courseId.trim() : undefined;
    const expectedTitle = typeof req.body?.expectedTitle === "string" ? req.body.expectedTitle.trim() : undefined;
    if (!courseId || !expectedTitle) {
      res.status(400).json({
        success: false,
        message: "Course ID and expected lesson title are required.",
      });
      return;
    }
    const result = await recordLessonDownload(userId, lessonId.trim(), {
      ipAddress: req.ip,
      browser: browserMatch ? `${browserName} ${browserMatch[2]}` : browserName,
      operatingSystem,
      deviceInfo,
      courseId,
      expectedTitle,
    });

    res.json({
      success: true,
      message: result.duplicate ? "This lesson was already downloaded today." : "Download recorded successfully.",
      data: result,
    });
  } catch (error) {
    if (error instanceof DownloadLimitError) {
      res.status(error.statusCode).json({
        success: false,
        message: error.message,
      });
      return;
    }

    console.error("Lesson download error:", error);
    res.status(500).json({
      success: false,
      message: "Unable to process the download.",
    });
  }
}

export async function getMyDownloadHistory(
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> {
  if (!req.userId) {
    res.status(401).json({ success: false, message: "Please log in." });
    return;
  }
  try {
    const rawLimit = req.query.limit;
    const limit = rawLimit === undefined ? 50 : Number(rawLimit);
    const cursor = req.query.cursor;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100 || (cursor !== undefined && typeof cursor !== "string")) {
      res.status(400).json({ success: false, message: "Download history page options are invalid." });
      return;
    }
    res.json({ success: true, data: await getDownloadHistoryPage(req.userId, {
      limit,
      ...(typeof cursor === "string" && cursor.trim() ? { cursor: cursor.trim() } : {}),
    }) });
  } catch (error) {
    if (error instanceof DownloadLimitError) {
      res.status(error.statusCode).json({ success: false, message: error.message });
      return;
    }
    console.error("Download history error:", error);
    res.status(500).json({ success: false, message: "Unable to retrieve download history." });
  }
}

function rangeResponseContainsFullFile(status: number, contentRange: string | null, bytesSent: number): boolean {
  if (status !== 206) return true;
  const match = contentRange?.match(/^bytes\s+(\d+)-(\d+)\/(\d+)$/iu);
  if (!match) return false;
  const start = Number(match[1]);
  const end = Number(match[2]);
  const total = Number(match[3]);
  return start === 0 && end === total - 1 && bytesSent === total;
}

export async function streamAuthorizedDownload(req: AuthenticatedRequest, res: Response): Promise<void> {
  const token = req.params.token;
  if (typeof token !== "string" || !token) {
    res.status(400).json({ success: false, message: "Download token is required." });
    return;
  }
  try {
    const { upstream, title, downloadId } = await getAuthorizedDownload(token, req.get("range"));
    try {
      await markDownloadStreaming(downloadId);
    } catch (error) {
      await upstream.body?.cancel().catch((cancelError) => {
        console.error("Unable to cancel video stream after tracking failure:", cancelError);
      });
      throw error;
    }
    res.status(upstream.status === 206 ? 206 : 200);
    const rawType = upstream.headers.get("content-type") ?? "video/mp4";
    const contentType = rawType.toLowerCase().includes("video/mp4") ? "video/mp4" : rawType;
    res.setHeader("Content-Type", contentType);
    res.setHeader("Content-Disposition", `attachment; filename="${title.replace(/[\r\n"\\/]/gu, "_")}.mp4"`);
    res.setHeader("Accept-Ranges", upstream.headers.get("accept-ranges") ?? "bytes");
    res.setHeader("Access-Control-Expose-Headers", "Content-Range, Content-Length, Accept-Ranges");
    res.setHeader("X-Content-Type-Options", "nosniff");
    const contentLength = upstream.headers.get("content-length");
    const contentRange = upstream.headers.get("content-range");
    const hasKnownTotalSize = Boolean(
      contentRange?.match(/\/(\d+)$/u) ||
      (upstream.status !== 206 && contentLength && /^\d+$/u.test(contentLength)),
    );
    if (contentLength) res.setHeader("Content-Length", contentLength);
    if (contentRange) res.setHeader("Content-Range", contentRange);
    const videoStream = Readable.fromWeb(upstream.body as import("node:stream/web").ReadableStream);
    let finalized = false;
    let bytesSent = 0;
    const expectedBytes = contentLength && /^\d+$/u.test(contentLength) ? Number(contentLength) : null;
    const markFailed = (error?: Error) => {
      if (finalized) return;
      finalized = true;
      void markDownloadFailed(downloadId).catch((statusError) => {
        console.error("Unable to mark interrupted download as failed:", statusError);
      });
      if (!res.destroyed) res.destroy(error);
    };

    videoStream.on("data", (chunk: Buffer | string) => {
      bytesSent += Buffer.byteLength(chunk);
    });
    videoStream.once("end", () => {
      if (expectedBytes !== null && bytesSent !== expectedBytes) {
        markFailed(new Error("Upstream video ended before the declared content length."));
      }
    });
    videoStream.once("error", (error) => markFailed(error));
    res.once("error", (error) => markFailed(error));
    res.once("close", () => {
      if (!res.writableFinished) markFailed(new Error("Client disconnected during download."));
    });
    res.once("finish", () => {
      if (finalized) return;
      finalized = true;
      // A successful partial-range response only proves that this range was
      // delivered; it does not prove the browser has the complete file.
      if (!rangeResponseContainsFullFile(upstream.status, contentRange, bytesSent)) return;
      const measuredFullFileSize = !hasKnownTotalSize && upstream.status !== 206 ? bytesSent : undefined;
      void markDownloadCompleted(downloadId, measuredFullFileSize).catch((statusError) => {
        console.error("Unable to mark completed download:", statusError);
      });
    });
    videoStream.pipe(res);
  } catch (error) {
    if (error instanceof DownloadLimitError) {
      res.status(error.statusCode).json({ success: false, message: error.message });
      return;
    }
    console.error("Download streaming error:", error);
    res.status(500).json({ success: false, message: "Unable to stream this download." });
  }
}
