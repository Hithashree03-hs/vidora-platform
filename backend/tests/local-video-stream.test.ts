import { describe, expect, it } from "vitest";
import {
  getLocalVideoPathForLesson,
  getLocalVideoRenditionsForLesson,
  getLocalVideoPathAtMaxHeight,
  createLocalFileStreamResponse,
} from "../src/services/local-video-stream.service.js";

describe("local-video-stream service", () => {
  it("resolves the local production video for UI/UX Introduction", () => {
    const videoPath = getLocalVideoPathForLesson("cmv58nseg000izjyklzcyewtn");
    expect(videoPath).toBeTruthy();
    expect(videoPath).toContain("01-introduction-to-ui-ux.mp4");
  });

  it("returns null for unknown lesson IDs", () => {
    expect(getLocalVideoPathForLesson("non-existent-lesson-id")).toBeNull();
  });

  it("selects the highest local rendition that stays within a requested quality cap", () => {
    const lessonId = "cmv58nseg000izjyklzcyewtn";
    const renditions = getLocalVideoRenditionsForLesson(lessonId);

    expect(renditions.map((rendition) => rendition.height)).toEqual([1080, 720, 480]);
    expect(getLocalVideoPathAtMaxHeight(lessonId, 720)).toContain(".720p.mp4");
    expect(getLocalVideoPathAtMaxHeight(lessonId, 480)).toContain(".480p.mp4");
    expect(getLocalVideoPathAtMaxHeight(lessonId, 360)).toBeNull();
  });

  it("creates a 200 stream response when no range header is supplied", () => {
    const videoPath = getLocalVideoPathForLesson("cmv58nseg000izjyklzcyewtn");
    expect(videoPath).toBeTruthy();
    const upstream = createLocalFileStreamResponse(videoPath!);
    expect(upstream.status).toBe(200);
    expect(upstream.ok).toBe(true);
    expect(upstream.headers.get("content-type")).toBe("video/mp4");
    expect(upstream.headers.get("accept-ranges")).toBe("bytes");
    expect(Number(upstream.headers.get("content-length"))).toBeGreaterThan(1_000_000);
  });

  it("creates a 206 Partial Content response for HTTP Range requests", () => {
    const videoPath = getLocalVideoPathForLesson("cmv58nseg000izjyklzcyewtn");
    expect(videoPath).toBeTruthy();
    const upstream = createLocalFileStreamResponse(videoPath!, "bytes=0-1023");
    expect(upstream.status).toBe(206);
    expect(upstream.ok).toBe(true);
    expect(upstream.headers.get("content-type")).toBe("video/mp4");
    expect(upstream.headers.get("content-length")).toBe("1024");
    expect(upstream.headers.get("content-range")).toMatch(/^bytes 0-1023\/\d+$/);
  });
});
