import { describe, expect, it } from "vitest";
import {
  getLessonCompletionThresholdPercent,
  hasReachedLessonCompletionThreshold,
  LessonProgressCoverageTracker,
} from "../src/services/lesson-progress-coverage.js";

describe("lesson progress coverage", () => {
  it("uses a documented 90 percent default and validates configuration", () => {
    expect(getLessonCompletionThresholdPercent(undefined)).toBe(90);
    expect(getLessonCompletionThresholdPercent("80")).toBe(80);
    expect(getLessonCompletionThresholdPercent("0")).toBe(90);
    expect(getLessonCompletionThresholdPercent("invalid")).toBe(90);
  });

  it("does not complete below the configured threshold and completes at it", () => {
    const tracker = new LessonProgressCoverageTracker();
    tracker.record("below", "lesson", 0, 100, 0);
    let covered = 0;
    for (let second = 10; second <= 80; second += 10) {
      covered = tracker.record("below", "lesson", second, 100, second * 1_000);
    }
    covered = tracker.record("below", "lesson", 89, 100, 89_000);
    expect(covered).toBe(89);
    expect(hasReachedLessonCompletionThreshold(covered, 100, 90)).toBe(false);
    covered = tracker.record("below", "lesson", 90, 100, 90_000);
    expect(covered).toBe(90);
    expect(hasReachedLessonCompletionThreshold(covered, 100, 90)).toBe(true);
  });

  it("does not count a seek to the end as watched coverage", () => {
    const tracker = new LessonProgressCoverageTracker();
    tracker.record("seek", "lesson", 0, 100, 0);
    expect(tracker.record("seek", "lesson", 95, 100, 5_000)).toBe(0);
    const coveredAfterPlayback = tracker.record("seek", "lesson", 100, 100, 10_000);
    expect(coveredAfterPlayback).toBe(5);
    expect(hasReachedLessonCompletionThreshold(coveredAfterPlayback, 100, 90)).toBe(false);
  });

  it("does not award coverage for unknown duration or invalid positions", () => {
    const tracker = new LessonProgressCoverageTracker();
    expect(tracker.record("unknown", "lesson", 0, 0, 0)).toBe(0);
    expect(tracker.record("unknown", "lesson", 100, 0, 100_000)).toBe(0);
    expect(tracker.record("invalid", "lesson", Number.NaN, 100, 0)).toBe(0);
    expect(hasReachedLessonCompletionThreshold(100, 0, 90)).toBe(false);
  });
});
