import { describe, expect, it } from "vitest";
import {
  getPlaybackResolutionLabel,
  getPlaybackSpeedAfterShortcut,
  getSeekPreviewTime,
  shouldSeekToSavedPosition,
} from "./playbackControls";

describe("hosted video playback controls", () => {
  it("maps a timeline pointer to a clamped preview timestamp", () => {
    expect(getSeekPreviewTime(150, 100, 200, 600)).toBe(150);
    expect(getSeekPreviewTime(50, 100, 200, 600)).toBe(0);
    expect(getSeekPreviewTime(400, 100, 200, 600)).toBe(600);
  });

  it("does not calculate a preview for unavailable timeline geometry or duration", () => {
    expect(getSeekPreviewTime(100, 0, 0, 60)).toBeNull();
    expect(getSeekPreviewTime(100, 0, 100, Number.NaN)).toBeNull();
  });

  it("reports source resolution without implying a selectable quality tier", () => {
    expect(getPlaybackResolutionLabel(1920, 1080)).toBe("1920×1080");
    expect(getPlaybackResolutionLabel(0, 0)).toBe("unavailable");
  });

  it("changes speed through the supported presets and clamps at both ends", () => {
    expect(getPlaybackSpeedAfterShortcut(1, 1)).toBe(1.25);
    expect(getPlaybackSpeedAfterShortcut(1.5, -1)).toBe(1.25);
    expect(getPlaybackSpeedAfterShortcut(2, 1)).toBe(2);
    expect(getPlaybackSpeedAfterShortcut(0.5, -1)).toBe(0.5);
  });

  it("determines whether to seek to a saved playback position upon metadata load", () => {
    expect(shouldSeekToSavedPosition(45, 120)).toBe(true);
    // Do not seek if position is zero or negative
    expect(shouldSeekToSavedPosition(0, 120)).toBe(false);
    expect(shouldSeekToSavedPosition(-5, 120)).toBe(false);
    // Do not seek if position has reached or exceeded video duration
    expect(shouldSeekToSavedPosition(120, 120)).toBe(false);
    expect(shouldSeekToSavedPosition(150, 120)).toBe(false);
    // Handles non-finite or missing durations
    expect(shouldSeekToSavedPosition(45, 0)).toBe(false);
    expect(shouldSeekToSavedPosition(45, Number.NaN)).toBe(false);
    expect(shouldSeekToSavedPosition(Number.NaN, 120)).toBe(false);
  });
});
