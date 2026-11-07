import { describe, expect, it } from "vitest";
import { getAllowedVideoHosts, inspectDownloadableLessonUrl, validateLessonMediaInput } from "../src/services/lesson-media-config.service.js";

describe("lesson media configuration", () => {
  it("accepts an HTTPS MP4 only when its exact host is allowlisted", () => {
    expect(validateLessonMediaInput(
      "https://media.example.test/ui-intro.mp4?signature=test",
      "600",
      ["media.example.test"],
    )).toEqual({
      videoUrl: "https://media.example.test/ui-intro.mp4?signature=test",
      durationSec: 600,
    });
  });

  it("treats duration as unknown when omitted", () => {
    expect(validateLessonMediaInput(
      "https://media.example.test/ui-intro.mp4",
      undefined,
      ["media.example.test"],
    ).durationSec).toBe(0);
  });

  it.each([
    "http://media.example.test/ui-intro.mp4",
    "https://media.example.test/ui-intro.m3u8",
    "https://user:password@media.example.test/ui-intro.mp4",
    "https://media.example.test:8443/ui-intro.mp4",
  ])("rejects unsupported or unsafe source %s", (url) => {
    expect(() => validateLessonMediaInput(url, undefined, ["media.example.test"]))
      .toThrow();
  });

  it("rejects hosts that are not explicitly configured", () => {
    expect(() => validateLessonMediaInput(
      "https://media.example.test/ui-intro.mp4",
      undefined,
      [],
    )).toThrow("DOWNLOAD_ALLOWED_HOSTS");
  });

  it.each(["0", "-5", "1.5", "86401", "NaN"])("rejects invalid duration %s", (duration) => {
    expect(() => validateLessonMediaInput(
      "https://media.example.test/ui-intro.mp4",
      duration,
      ["media.example.test"],
    )).toThrow("Duration");
  });

  it("parses the allowed host list without allowing wildcard matching", () => {
    expect(getAllowedVideoHosts(" Media.Example.Test,cdn.example.test "))
      .toEqual(["media.example.test", "cdn.example.test"]);
    expect(() => validateLessonMediaInput(
      "https://sub.media.example.test/ui-intro.mp4",
      undefined,
      getAllowedVideoHosts("media.example.test"),
    )).toThrow("DOWNLOAD_ALLOWED_HOSTS");
  });

  it("marks only an HTTPS MP4 on the exact allowlisted host as downloadable", () => {
    expect(inspectDownloadableLessonUrl("https://res.cloudinary.com/xhrqpyre/video/upload/Introduction_to_UI_UX.mp4", ["res.cloudinary.com"]))
      .toMatchObject({ valid: true });
    expect(inspectDownloadableLessonUrl("https://res.cloudinary.com/xhrqpyre/video/upload/Introduction_to_UI_UX.mp4", ["cloudinary.com"]))
      .toMatchObject({ valid: false, reason: "host-not-allowed" });
    expect(inspectDownloadableLessonUrl("https://youtube.com/watch?v=2QQQtiFwXjU", ["res.cloudinary.com"]))
      .toMatchObject({ valid: false, reason: "unsupported-media" });
    expect(inspectDownloadableLessonUrl(null, ["res.cloudinary.com"]))
      .toMatchObject({ valid: false, reason: "invalid-url" });
  });
});
