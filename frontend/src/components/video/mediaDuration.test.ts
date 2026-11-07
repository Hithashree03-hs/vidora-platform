import { describe, expect, it } from "vitest";
import { formatMediaDuration, getLessonDurationLabel } from "./mediaDuration";

describe("media duration labels", () => {
  it("formats the duration reported by loaded media precisely", () => {
    expect(formatMediaDuration(305.4)).toBe("5:05");
    expect(getLessonDurationLabel("/signed-stream", 305.4)).toBe("5:05");
  });

  it("does not present an estimated duration when media has not loaded", () => {
    expect(getLessonDurationLabel("/signed-stream", undefined)).toBe("Duration loads when played");
    expect(getLessonDurationLabel(null, 600)).toBe("Video unavailable");
    expect(getLessonDurationLabel(null, undefined, null, "https://provider.example/course")).toBe("External learning page");
    expect(getLessonDurationLabel(null, 305, "2QQQtiFwXjU")).toBe("5:05");
    expect(getLessonDurationLabel(null, undefined, "2QQQtiFwXjU")).toBe("Duration loads when played");
  });

  it("treats missing, invalid, and non-finite durations as unknown", () => {
    expect(formatMediaDuration(0)).toBeNull();
    expect(formatMediaDuration(Number.NaN)).toBeNull();
    expect(formatMediaDuration(Number.POSITIVE_INFINITY)).toBeNull();
  });
});
