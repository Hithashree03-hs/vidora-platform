import { describe, expect, it } from "vitest";
import { getSafeYouTubeVideoId, validateYouTubeVideoId } from "../src/services/youtube-video.service.js";

describe("YouTube lesson video IDs", () => {
  it("accepts valid 11-character IDs", () => {
    expect(validateYouTubeVideoId("2QQQtiFwXjU")).toBe("2QQQtiFwXjU");
    expect(getSafeYouTubeVideoId("I5u2QOH18W8")).toBe("I5u2QOH18W8");
  });

  it.each(["short", "not_an_id_!", "2QQQtiFwXjU/embed", ""])("rejects invalid ID %s", (value) => {
    expect(() => validateYouTubeVideoId(value)).toThrow("11-character YouTube video ID");
    expect(getSafeYouTubeVideoId(value)).toBeNull();
  });
});
