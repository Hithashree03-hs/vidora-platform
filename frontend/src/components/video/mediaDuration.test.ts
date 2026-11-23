import { describe, expect, it, vi } from "vitest";
import { formatMediaDuration, getLessonDurationLabel, getMediaProgressPercent, readMediaDuration, resolveLessonMediaDuration, watchMediaDurationChanges } from "./mediaDuration";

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

  it("updates duration when media revises it after metadata and removes its listener on cleanup", () => {
    let duration = 6;
    const media = new EventTarget() as HTMLMediaElement;
    Object.defineProperty(media, "duration", { configurable: true, get: () => duration });
    const onChange = vi.fn();
    const stopWatching = watchMediaDurationChanges(media, onChange);

    media.dispatchEvent(new Event("durationchange"));
    expect(onChange).toHaveBeenLastCalledWith({ durationSeconds: 6, isLive: false });

    duration = 99.88;
    media.dispatchEvent(new Event("durationchange"));
    expect(onChange).toHaveBeenLastCalledWith({ durationSeconds: 99.88, isLive: false });

    stopWatching();
    duration = 120;
    media.dispatchEvent(new Event("durationchange"));
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it("tracks live duration state and clamps timeline percentages to the media duration", () => {
    expect(readMediaDuration(Number.POSITIVE_INFINITY)).toEqual({ durationSeconds: 0, isLive: true });
    expect(readMediaDuration(Number.NaN)).toEqual({ durationSeconds: 0, isLive: false });
    expect(getMediaProgressPercent(8, 6)).toBe(100);
    expect(getMediaProgressPercent(8, 99.88)).toBeCloseTo(8.01, 2);
    expect(getMediaProgressPercent(-1, 99.88)).toBe(0);
  });

  it("uses lesson duration when a loaded stream reports a clearly truncated duration", () => {
    expect(resolveLessonMediaDuration(6, 100, true)).toEqual({ durationSeconds: 100, isLive: false });
    expect(resolveLessonMediaDuration(99.88, 100, true)).toEqual({ durationSeconds: 99.88, isLive: false });
  });

  it("waits for metadata before exposing a seekable duration and keeps live streams live", () => {
    expect(resolveLessonMediaDuration(6, 100, false)).toEqual({ durationSeconds: 0, isLive: false });
    expect(resolveLessonMediaDuration(Number.NaN, 100, true)).toEqual({ durationSeconds: 100, isLive: false });
    expect(resolveLessonMediaDuration(Number.POSITIVE_INFINITY, 100, true)).toEqual({ durationSeconds: 0, isLive: true });
  });
});
