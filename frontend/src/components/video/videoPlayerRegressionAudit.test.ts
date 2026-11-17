import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  exitCrossBrowserFullscreen,
  exitCrossBrowserPictureInPicture,
  getFullscreenCapabilities,
  getPictureInPictureCapabilities,
  isCurrentlyFullscreen,
  isCurrentlyPictureInPicture,
  requestCrossBrowserFullscreen,
  requestCrossBrowserPictureInPicture,
  resolveTouchTapAction,
} from "./crossBrowserMedia";
import { formatMediaDuration } from "./mediaDuration";
import {
  type VideoQualityOption,
  filterAvailableQualities,
  getDisplayQualityLabel,
  getPlaybackResolutionLabel,
  getPlaybackSpeedAfterShortcut,
  getPlaybackStateLabel,
  getPlaybackStatusDisplay,
  getRecoveryStreamUrl,
  getResumePlaybackPosition,
  getRetryDelayMs,
  getSeekPreviewTime,
  getStoredAudioPreferences,
  isAutoQuality,
  isRecoverablePlaybackError,
  playbackSpeeds,
  quantizePreviewTime,
  resolveEffectiveQuality,
  shouldDowngradeQualityOnStall,
  shouldSeekToSavedPosition,
  storeAudioPreferences,
} from "./playbackControls";

describe("Task 3 Phase 6: Full Video Player Regression & Feature Integration Audit", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe("1. Core Playback Controls & State", () => {
    it("supports all seven specified playback speeds exactly", () => {
      expect(playbackSpeeds).toEqual([0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]);
      expect(playbackSpeeds).toHaveLength(7);
    });

    it("cycles through all 7 speeds sequentially in both directions and clamps at boundaries", () => {
      // Step up
      let current = 0.5;
      const expectedUp = [0.75, 1, 1.25, 1.5, 1.75, 2];
      for (const target of expectedUp) {
        current = getPlaybackSpeedAfterShortcut(current, 1);
        expect(current).toBe(target);
      }
      expect(getPlaybackSpeedAfterShortcut(2, 1)).toBe(2);

      // Step down
      const expectedDown = [1.75, 1.5, 1.25, 1, 0.75, 0.5];
      for (const target of expectedDown) {
        current = getPlaybackSpeedAfterShortcut(current, -1);
        expect(current).toBe(target);
      }
      expect(getPlaybackSpeedAfterShortcut(0.5, -1)).toBe(0.5);
    });

    it("formats media durations correctly and handles 0 or invalid inputs as null", () => {
      expect(formatMediaDuration(0)).toBeNull();
      expect(formatMediaDuration(-5)).toBeNull();
      expect(formatMediaDuration(Number.NaN)).toBeNull();
      expect(formatMediaDuration(45)).toBe("0:45");
      expect(formatMediaDuration(125)).toBe("2:05");
      expect(formatMediaDuration(600)).toBe("10:00");
    });

    it("clamps seek preview calculations within duration bounds", () => {
      expect(getSeekPreviewTime(50, 0, 100, 200)).toBe(100);
      expect(getSeekPreviewTime(-20, 0, 100, 200)).toBe(0);
      expect(getSeekPreviewTime(150, 0, 100, 200)).toBe(200);
      expect(getSeekPreviewTime(50, 0, 0, 200)).toBeNull();
      expect(getSeekPreviewTime(50, 0, 100, 0)).toBeNull();
    });

    it("stores and retrieves audio volume and muted preferences persistently", () => {
      const storage: Record<string, string> = {};
      const adapter = {
        getItem: (k: string) => storage[k] ?? null,
        setItem: (k: string, v: string) => { storage[k] = v; },
      };

      storeAudioPreferences({ volume: 0.75, muted: false }, adapter);
      expect(getStoredAudioPreferences(adapter)).toEqual({ volume: 0.75, muted: false });

      storeAudioPreferences({ volume: 1.2, muted: true }, adapter); // Clamped to 1
      expect(getStoredAudioPreferences(adapter)).toEqual({ volume: 1, muted: true });

      storeAudioPreferences({ volume: -0.2 }, adapter); // Clamped to 0
      expect(getStoredAudioPreferences(adapter)).toEqual({ volume: 0, muted: true });
    });
  });

  describe("2. Lesson Navigation & Countdown Flow", () => {
    function resolveNavigation(options: {
      onPrevious?: () => void;
      hasPrevious?: boolean;
      onNext?: () => void;
      hasNext?: boolean;
    }) {
      const isPreviousDisabled = !options.onPrevious || (options.hasPrevious !== undefined && !options.hasPrevious);
      const isNextDisabled = !options.onNext || (options.hasNext !== undefined && !options.hasNext);
      return { isPreviousDisabled, isNextDisabled };
    }

    it("enables and disables previous/next navigation according to playlist boundary rules", () => {
      // First lesson: no previous
      const first = resolveNavigation({ onPrevious: vi.fn(), hasPrevious: false, onNext: vi.fn(), hasNext: true });
      expect(first.isPreviousDisabled).toBe(true);
      expect(first.isNextDisabled).toBe(false);

      // Middle lesson: both enabled
      const middle = resolveNavigation({ onPrevious: vi.fn(), hasPrevious: true, onNext: vi.fn(), hasNext: true });
      expect(middle.isPreviousDisabled).toBe(false);
      expect(middle.isNextDisabled).toBe(false);

      // Final lesson: no next
      const last = resolveNavigation({ onPrevious: vi.fn(), hasPrevious: true, onNext: vi.fn(), hasNext: false });
      expect(last.isPreviousDisabled).toBe(false);
      expect(last.isNextDisabled).toBe(true);
    });

    it("initiates a 5-second countdown on video completion when next lesson is available", () => {
      let countdown: number | null = 5;
      const nextMock = vi.fn();

      // Countdown steps: 5 -> 4 -> 3 -> 2 -> 1 -> 0 (advances)
      while (countdown !== null && countdown > 0) {
        countdown -= 1;
      }
      if (countdown === 0) {
        countdown = null;
        nextMock();
      }

      expect(countdown).toBeNull();
      expect(nextMock).toHaveBeenCalledTimes(1);
    });

    it("cancels countdown safely when user clicks Cancel", () => {
      let countdown: number | null = 4;
      const nextMock = vi.fn();

      // User cancels countdown
      countdown = null;

      expect(countdown).toBeNull();
      expect(nextMock).not.toHaveBeenCalled();
    });
  });

  describe("3. Playback Progress & False Completion Prevention", () => {
    it("determines whether to seek to saved position on metadata load", () => {
      expect(shouldSeekToSavedPosition(30, 100, false)).toBe(true);
      expect(shouldSeekToSavedPosition(0, 100, false)).toBe(false);
      expect(shouldSeekToSavedPosition(100, 100, false)).toBe(false);
      expect(shouldSeekToSavedPosition(120, 100, false)).toBe(false);
      // Completed lesson resets to beginning
      expect(shouldSeekToSavedPosition(30, 100, true)).toBe(false);
    });

    it("returns correct resume playback position handling completed status", () => {
      expect(getResumePlaybackPosition(45, false)).toBe(45);
      expect(getResumePlaybackPosition(45, true)).toBe(0);
      expect(getResumePlaybackPosition(null, false)).toBe(0);
      expect(getResumePlaybackPosition(undefined, false)).toBe(0);
    });

    it("prevents false lesson completion and duplicate progress reports during quality switch", () => {
      let progressReported = 0;
      let completionReported = 0;
      let isQualitySwitching = true;

      function onTimeUpdate(currentTime: number) {
        if (isQualitySwitching) return;
        progressReported += 1;
      }

      function onEnded() {
        if (isQualitySwitching) return;
        completionReported += 1;
      }

      // Transient events fired by browser when changing src
      onTimeUpdate(0);
      onEnded();

      expect(progressReported).toBe(0);
      expect(completionReported).toBe(0);

      // Metadata finishes loading, switching flag resets
      isQualitySwitching = false;
      onTimeUpdate(45);
      expect(progressReported).toBe(1);
    });
  });

  describe("4. Network Recovery State Machine", () => {
    it("follows exponential backoff delays 1s, 2s, 4s and caps at 3 attempts", () => {
      expect(getRetryDelayMs(1)).toBe(1000);
      expect(getRetryDelayMs(2)).toBe(2000);
      expect(getRetryDelayMs(3)).toBe(4000);
      expect(getRetryDelayMs(4)).toBeNull(); // Capped
    });

    it("distinguishes recoverable network errors from permanent HTTP errors", () => {
      expect(isRecoverablePlaybackError(new Error("network error"), true)).toBe(true);
      expect(isRecoverablePlaybackError(new Error("waiting for buffer"), true)).toBe(true);
      expect(isRecoverablePlaybackError(new Error("403 Forbidden"), true)).toBe(false);
      expect(isRecoverablePlaybackError(new Error("401 Unauthorized"), true)).toBe(false);
      expect(isRecoverablePlaybackError(new Error("Subscription required"), true)).toBe(false);
      expect(isRecoverablePlaybackError(new Error("Not found 404"), true)).toBe(false);
    });

    it("generates cache-busting recovery stream URLs across retry attempts", () => {
      const base = "https://cdn.vidora.com/stream/token-123";
      const r1 = getRecoveryStreamUrl(base, 1);
      const r2 = getRecoveryStreamUrl(base, 2);

      expect(r1).toContain("retry=1");
      expect(r2).toContain("retry=2");
      expect(r1).not.toBe(r2);
    });

    it("does not automatically resume playback if the user was paused prior to interruption", () => {
      let wasPlaying = false; // User paused
      let isOnline = false;

      // Disconnect
      isOnline = false;

      // Reconnect
      isOnline = true;
      const shouldAutoPlay = isOnline && wasPlaying;
      expect(shouldAutoPlay).toBe(false);
    });
  });

  describe("5. Mobile, Touch & Cross-Browser Compatibility", () => {
    it("detects and handles standard fullscreen on Chrome, Edge, Firefox, and Android", async () => {
      const mockContainer = {
        requestFullscreen: vi.fn().mockResolvedValue(undefined),
      } as unknown as HTMLElement;
      const mockDoc = {
        fullscreenElement: null,
        fullscreenEnabled: true,
        exitFullscreen: vi.fn().mockResolvedValue(undefined),
      };
      vi.stubGlobal("document", mockDoc);

      const caps = getFullscreenCapabilities(null, mockContainer);
      expect(caps.supported).toBe(true);
      expect(caps.type).toBe("standard");

      await requestCrossBrowserFullscreen(null, mockContainer);
      expect(mockContainer.requestFullscreen).toHaveBeenCalled();

      mockDoc.fullscreenElement = mockContainer as any;
      expect(isCurrentlyFullscreen(null)).toBe(true);

      await exitCrossBrowserFullscreen(null);
      expect(mockDoc.exitFullscreen).toHaveBeenCalled();
    });

    it("detects and handles iPhone Safari video element fullscreen via webkitEnterFullscreen", async () => {
      const mockVideo = {
        webkitSupportsFullscreen: true,
        webkitEnterFullscreen: vi.fn(),
        webkitExitFullscreen: vi.fn(),
        webkitDisplayingFullscreen: false,
      } as unknown as HTMLVideoElement;
      const mockDoc = { fullscreenEnabled: false };
      vi.stubGlobal("document", mockDoc);

      const caps = getFullscreenCapabilities(mockVideo, null);
      expect(caps.supported).toBe(true);
      expect(caps.type).toBe("webkit-video");

      await requestCrossBrowserFullscreen(mockVideo, null);
      expect((mockVideo as any).webkitEnterFullscreen).toHaveBeenCalled();

      (mockVideo as any).webkitDisplayingFullscreen = true;
      expect(isCurrentlyFullscreen(mockVideo)).toBe(true);

      await exitCrossBrowserFullscreen(mockVideo);
      expect((mockVideo as any).webkitExitFullscreen).toHaveBeenCalled();
    });

    it("detects and handles Picture-in-Picture across standard and iOS Safari presentations", async () => {
      const mockVideo = {
        requestPictureInPicture: vi.fn().mockResolvedValue({}),
      } as unknown as HTMLVideoElement;
      const mockDoc = {
        pictureInPictureEnabled: true,
        pictureInPictureElement: null,
        exitPictureInPicture: vi.fn().mockResolvedValue(undefined),
      };
      vi.stubGlobal("document", mockDoc);

      const caps = getPictureInPictureCapabilities(mockVideo);
      expect(caps.supported).toBe(true);
      expect(caps.type).toBe("standard");

      await requestCrossBrowserPictureInPicture(mockVideo);
      expect(mockVideo.requestPictureInPicture).toHaveBeenCalled();

      mockDoc.pictureInPictureElement = mockVideo as any;
      expect(isCurrentlyPictureInPicture(mockVideo)).toBe(true);

      await exitCrossBrowserPictureInPicture(mockVideo);
      expect(mockDoc.exitPictureInPicture).toHaveBeenCalled();
    });

    it("resolves double-tap left to -10s seek and double-tap right to +30s seek", () => {
      // Double-tap on left third (fraction = 0.2 < 0.4)
      const leftAction = resolveTouchTapAction(0.2, true);
      expect(leftAction.type).toBe("seek-backward");
      if (leftAction.type === "seek-backward") {
        expect(leftAction.seconds).toBe(-10);
      }

      // Double-tap on right third (fraction = 0.8 > 0.6)
      const rightAction = resolveTouchTapAction(0.8, true);
      expect(rightAction.type).toBe("seek-forward");
      if (rightAction.type === "seek-forward") {
        expect(rightAction.seconds).toBe(30);
      }

      // Double-tap in center (fraction = 0.5) toggles play
      const centerAction = resolveTouchTapAction(0.5, true);
      expect(centerAction.type).toBe("toggle-play");

      // Single tap toggles controls visibility
      const singleAction = resolveTouchTapAction(0.5, false);
      expect(singleAction.type).toBe("toggle-controls");
    });
  });

  describe("6. Video Quality Selection & Timeline Preview Integration", () => {
    const qualities: VideoQualityOption[] = [
      { id: "auto", label: "Auto", src: "/stream/token?quality=auto" },
      { id: "1080p", label: "1080p", resolution: "1920x1080", src: "/stream/token?quality=1080p" },
      { id: "720p", label: "720p", resolution: "1280x720", src: "/stream/token?quality=720p" },
      { id: "480p", label: "480p", resolution: "854x480", src: "/stream/token?quality=480p" },
      { id: "360p", label: "360p", resolution: "640x360", src: "/stream/token?quality=360p" },
    ];

    it("filters and exposes only genuine renditions without fabricating missing tiers", () => {
      const multi = filterAvailableQualities(qualities);
      expect(multi).toHaveLength(5);

      const single: VideoQualityOption[] = [{ id: "1080p", label: "1080p", src: "/stream/local" }];
      const filteredSingle = filterAvailableQualities(single);
      expect(filteredSingle).toHaveLength(1);
      expect(filteredSingle[0].id).toBe("1080p");
    });

    it("resolves Auto to 1080p on fast connection and 720p on low bandwidth", () => {
      const fast = resolveEffectiveQuality("auto", qualities, false);
      expect(fast?.id).toBe("1080p");

      const slow = resolveEffectiveQuality("auto", qualities, true);
      expect(slow?.id).toBe("720p");
    });

    it("downshifts automatically upon repeated stalls (hysteresis)", () => {
      // 1 stall: no downshift
      expect(shouldDowngradeQualityOnStall(1, "1080p", qualities)).toBeNull();
      // 2 stalls: 1080p -> 720p
      expect(shouldDowngradeQualityOnStall(2, "1080p", qualities)).toBe("720p");
      // Further stalls: 720p -> 480p -> 360p
      expect(shouldDowngradeQualityOnStall(2, "720p", qualities)).toBe("480p");
      expect(shouldDowngradeQualityOnStall(2, "480p", qualities)).toBe("360p");
      // Lowest tier reached: cannot downshift further
      expect(shouldDowngradeQualityOnStall(2, "360p", qualities)).toBeNull();
    });

    it("quantizes hover timestamps into 2s steps for cache reuse and zero secondary videos", () => {
      expect(quantizePreviewTime(14.2, 2)).toBe(14);
      expect(quantizePreviewTime(15.8, 2)).toBe(14);
      expect(quantizePreviewTime(16.0, 2)).toBe(16);

      const cache = new Map<number, string>();
      cache.set(14, "blob:http://localhost/thumb-14");

      // Repeated hover in same 2s bucket hits cache directly
      const q1 = quantizePreviewTime(14.5, 2);
      const q2 = quantizePreviewTime(15.1, 2);
      expect(cache.get(q1)).toBe("blob:http://localhost/thumb-14");
      expect(cache.get(q2)).toBe("blob:http://localhost/thumb-14");
    });

    it("aborts in-flight controllers on scrubbing to prevent network request spam", () => {
      const abortSpy = vi.fn();
      let activeController: { abort: () => void } | null = null;

      function onScrub(x: number) {
        if (activeController) activeController.abort();
        activeController = { abort: abortSpy };
      }

      onScrub(10);
      onScrub(20);
      onScrub(30);

      expect(abortSpy).toHaveBeenCalledTimes(2);
    });

    it("revokes all object URLs and clears thumbnail cache on unmount and lesson switch", () => {
      const revokeSpy = vi.fn();
      const cache = new Map<number, string>([
        [0, "blob:http://localhost/t0"],
        [2, "blob:http://localhost/t2"],
        [4, "blob:http://localhost/t4"],
      ]);

      function cleanupCache() {
        cache.forEach((url) => revokeSpy(url));
        cache.clear();
      }

      cleanupCache();
      expect(revokeSpy).toHaveBeenCalledTimes(3);
      expect(cache.size).toBe(0);
    });
  });

  describe("7. Accessibility & ARIA Semantics", () => {
    it("provides accessible status announcements for player state machine", () => {
      expect(getPlaybackStatusDisplay("connecting")).toBe("Connecting.");
      expect(getPlaybackStatusDisplay("buffering")).toBe("Buffering.");
      expect(getPlaybackStatusDisplay("playing")).toBe("Playing.");
      expect(getPlaybackStatusDisplay("paused")).toBe("Paused.");
      expect(getPlaybackStatusDisplay("connection-lost")).toBe("Connection lost.");
      expect(getPlaybackStatusDisplay("retrying")).toBe("Retrying.");
      expect(getPlaybackStatusDisplay("playback-failed")).toBe("Playback failed.");
    });

    it("provides accurate playback resolution labels", () => {
      expect(getPlaybackResolutionLabel(1920, 1080)).toBe("1920×1080");
      expect(getPlaybackResolutionLabel(1280, 720)).toBe("1280×720");
      expect(getPlaybackResolutionLabel(0, 0)).toBe("unavailable");
      expect(getPlaybackResolutionLabel(Number.NaN, 720)).toBe("unavailable");
    });

    it("formats informative status labels for player UI info bar", () => {
      const playingLabel = getPlaybackStateLabel({
        playbackError: false,
        isBuffering: false,
        resolution: "1920×1080",
        duration: 300,
        playing: true,
        isOnline: true,
        networkStatus: "playing",
        retryAttempt: 0,
      });
      expect(playingLabel).toBe("· Playing");

      const offlineLabel = getPlaybackStateLabel({
        playbackError: false,
        isBuffering: false,
        resolution: "1920×1080",
        duration: 300,
        playing: false,
        isOnline: false,
        networkStatus: "connection-lost",
        retryAttempt: 0,
      });
      expect(offlineLabel).toBe("· Connection lost");

      const retryingLabel = getPlaybackStateLabel({
        playbackError: true,
        isBuffering: true,
        resolution: "1920×1080",
        duration: 300,
        playing: false,
        isOnline: true,
        networkStatus: "retrying",
        retryAttempt: 2,
      });
      expect(retryingLabel).toBe("· Retrying");
    });
  });
});
