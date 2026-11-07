
import type { Response } from "express";
import { Readable } from "node:stream";
import type { AuthenticatedRequest } from "../middleware/auth.js";
import {
  DownloadLimitError,
  getAuthorizedDownload,
  getDownloadHistory,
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
    const result = await recordLessonDownload(userId, lessonId.trim(), {
      ipAddress: req.ip,
      browser: browserMatch ? `${browserName} ${browserMatch[2]}` : browserName,
      operatingSystem,
      deviceInfo,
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
    res.json({ success: true, data: await getDownloadHistory(req.userId) });
  } catch (error) {
    console.error("Download history error:", error);
    res.status(500).json({ success: false, message: "Unable to retrieve download history." });
  }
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
    res.setHeader("Content-Type", upstream.headers.get("content-type") ?? "video/mp4");
    res.setHeader("Content-Disposition", `attachment; filename="${title.replace(/[\r\n"\\/]/gu, "_")}.mp4"`);
    res.setHeader("Accept-Ranges", upstream.headers.get("accept-ranges") ?? "bytes");
    res.setHeader("X-Content-Type-Options", "nosniff");
    const contentLength = upstream.headers.get("content-length");
    const contentRange = upstream.headers.get("content-range");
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
      void markDownloadCompleted(downloadId).catch((statusError) => {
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
