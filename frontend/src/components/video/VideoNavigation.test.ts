import { describe, expect, it, vi } from "vitest";
import {
  getPlaybackSpeedAfterShortcut,
  getResumePlaybackPosition,
  playbackSpeeds,
  shouldSeekToSavedPosition,
} from "./playbackControls";

describe("in-player navigation, playback speed, and resume position logic", () => {
  describe("previous and next lesson navigation resolution", () => {
    function resolveNavigationState(options: {
      onPrevious?: () => void;
      hasPrevious?: boolean;
      onNext?: () => void;
      hasNext?: boolean;
    }) {
      const isPreviousDisabled =
        !options.onPrevious ||
        (options.hasPrevious !== undefined && !options.hasPrevious);
      const isNextDisabled =
        !options.onNext || (options.hasNext !== undefined && !options.hasNext);

      return { isPreviousDisabled, isNextDisabled };
    }

    it("disables previous lesson when no previous lesson exists or callback is omitted", () => {
      // Callback present but hasPrevious explicitly false
      const s1 = resolveNavigationState({
        onPrevious: vi.fn(),
        hasPrevious: false,
        onNext: vi.fn(),
        hasNext: true,
      });
      expect(s1.isPreviousDisabled).toBe(true);
      expect(s1.isNextDisabled).toBe(false);

      // Callback omitted entirely
      const s2 = resolveNavigationState({
        onNext: vi.fn(),
        hasNext: true,
      });
      expect(s2.isPreviousDisabled).toBe(true);
      expect(s2.isNextDisabled).toBe(false);
    });

    it("disables next lesson when no next lesson exists or callback is omitted", () => {
      // Callback present but hasNext explicitly false
      const s1 = resolveNavigationState({
        onPrevious: vi.fn(),
        hasPrevious: true,
        onNext: vi.fn(),
        hasNext: false,
      });
      expect(s1.isPreviousDisabled).toBe(false);
      expect(s1.isNextDisabled).toBe(true);

      // Callback omitted entirely
      const s2 = resolveNavigationState({
        onPrevious: vi.fn(),
        hasPrevious: true,
      });
      expect(s2.isPreviousDisabled).toBe(false);
      expect(s2.isNextDisabled).toBe(true);
    });

    it("enables both previous and next when valid lessons and callbacks are present", () => {
      const s = resolveNavigationState({
        onPrevious: vi.fn(),
        hasPrevious: true,
        onNext: vi.fn(),
        hasNext: true,
      });
      expect(s.isPreviousDisabled).toBe(false);
      expect(s.isNextDisabled).toBe(false);
    });

    it("infers availability from callback presence when explicit boolean flags are omitted", () => {
      const prevFn = vi.fn();
      const s = resolveNavigationState({
        onPrevious: prevFn,
        onNext: undefined,
      });
      expect(s.isPreviousDisabled).toBe(false);
      expect(s.isNextDisabled).toBe(true);
    });
  });

  describe("VideoPage resume position and startAt resolution", () => {
    function computeStartAt(lesson: {
      progress?: { watchedSeconds?: number; completed?: boolean } | null;
    }) {
      const isLessonCompleted = Boolean(lesson.progress?.completed);
      return isLessonCompleted ? 0 : (lesson.progress?.watchedSeconds ?? 0);
    }

    it("passes saved watchedSeconds when lesson is in progress", () => {
      const lesson = { progress: { watchedSeconds: 85, completed: false } };
      expect(computeStartAt(lesson)).toBe(85);
      expect(shouldSeekToSavedPosition(computeStartAt(lesson), 300, false)).toBe(true);
    });

    it("resets startAt to 0 when lesson has been completed to prevent looping", () => {
      const completedLesson = { progress: { watchedSeconds: 300, completed: true } };
      expect(computeStartAt(completedLesson)).toBe(0);
      expect(shouldSeekToSavedPosition(computeStartAt(completedLesson), 300, true)).toBe(false);
    });

    it("handles missing progress or non-finite values safely", () => {
      expect(computeStartAt({})).toBe(0);
      expect(computeStartAt({ progress: null })).toBe(0);
      expect(computeStartAt({ progress: { watchedSeconds: undefined, completed: false } })).toBe(0);
      expect(computeStartAt({ progress: { watchedSeconds: -5, completed: false } })).toBe(-5);
      // shouldSeekToSavedPosition clamps negative values
      expect(shouldSeekToSavedPosition(-5, 300)).toBe(false);
      expect(getResumePlaybackPosition(-5)).toBe(0);
    });
  });

  describe("playback speeds enumeration and cycling", () => {
    it("contains all 7 exact speed presets", () => {
      expect(playbackSpeeds).toHaveLength(7);
      expect(playbackSpeeds).toContain(0.5);
      expect(playbackSpeeds).toContain(0.75);
      expect(playbackSpeeds).toContain(1);
      expect(playbackSpeeds).toContain(1.25);
      expect(playbackSpeeds).toContain(1.5);
      expect(playbackSpeeds).toContain(1.75);
      expect(playbackSpeeds).toContain(2);
    });

    it("cycles smoothly through intermediate speeds (0.75x and 1.75x)", () => {
      // 0.5 -> 0.75 -> 1
      expect(getPlaybackSpeedAfterShortcut(0.5, 1)).toBe(0.75);
      expect(getPlaybackSpeedAfterShortcut(0.75, 1)).toBe(1);

      // 1.5 -> 1.75 -> 2
      expect(getPlaybackSpeedAfterShortcut(1.5, 1)).toBe(1.75);
      expect(getPlaybackSpeedAfterShortcut(1.75, 1)).toBe(2);

      // 2 -> 1.75 -> 1.5
      expect(getPlaybackSpeedAfterShortcut(2, -1)).toBe(1.75);
      expect(getPlaybackSpeedAfterShortcut(1.75, -1)).toBe(1.5);

      // 1 -> 0.75 -> 0.5
      expect(getPlaybackSpeedAfterShortcut(1, -1)).toBe(0.75);
      expect(getPlaybackSpeedAfterShortcut(0.75, -1)).toBe(0.5);
    });
  });
});
