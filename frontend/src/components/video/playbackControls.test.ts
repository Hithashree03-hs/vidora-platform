import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  AUDIO_PREFERENCES_KEY,
  DEFAULT_AUDIO_PREFERENCES,
  MAX_RETRY_ATTEMPTS,
  RETRY_DELAYS,
  getPlaybackResolutionLabel,
  getPlaybackSpeedAfterShortcut,
  getPlaybackStateLabel,
  getPlaybackStatusDisplay,
  getRecoveryStreamUrl,
  getClampedSeekTarget,
  getKeyboardSeekOffset,
  getSeekOffset,
  isCtrlSeekShortcut,
  getResumePlaybackPosition,
  getRetryDelayMs,
  getSeekPreviewTime,
  getStoredAudioPreferences,
  isRecoverablePlaybackError,
  parseAudioPreferences,
  playbackSpeeds,
  SEEK_BACKWARD_SECONDS,
  SEEK_FORWARD_SECONDS,
  shouldSeekToSavedPosition,
  storeAudioPreferences,
} from "./playbackControls";

describe("hosted video playback controls", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("maps a timeline pointer to a clamped preview timestamp", () => {
    expect(getSeekPreviewTime(150, 100, 200, 600)).toBe(150);
    expect(getSeekPreviewTime(50, 100, 200, 600)).toBe(0);
    expect(getSeekPreviewTime(400, 100, 200, 600)).toBe(600);
  });

  it("does not calculate a preview for unavailable timeline geometry or duration", () => {
    expect(getSeekPreviewTime(100, 0, 0, 60)).toBeNull();
    expect(getSeekPreviewTime(100, 0, 100, Number.NaN)).toBeNull();
  });

  describe("fixed seek intervals shared by every video source", () => {
    const sourceProfiles = [
      { source: "course MP4", duration: 240 },
      { source: "Cloudinary Auto rendition", duration: 240 },
      { source: "Cloudinary 720p rendition", duration: 240 },
    ];

    it.each(sourceProfiles)("$source uses the same button and keyboard seek offsets", ({ duration }) => {
      expect(SEEK_BACKWARD_SECONDS).toBe(10);
      expect(SEEK_FORWARD_SECONDS).toBe(10);
      expect(getSeekOffset("backward")).toBe(-10);
      expect(getSeekOffset("forward")).toBe(10);
      expect(getKeyboardSeekOffset("ArrowLeft")).toBe(-10);
      expect(getKeyboardSeekOffset("ArrowRight")).toBe(10);
      expect(getKeyboardSeekOffset("ArrowUp")).toBeNull();
      expect(isCtrlSeekShortcut("ArrowLeft", true)).toBe(true);
      expect(isCtrlSeekShortcut("ArrowRight", true)).toBe(true);
      expect(isCtrlSeekShortcut("ArrowLeft", false)).toBe(false);
      expect(isCtrlSeekShortcut("ArrowRight", true, true)).toBe(false);
      expect(isCtrlSeekShortcut("ArrowRight", true, false, true)).toBe(false);
      expect(getClampedSeekTarget(80, getSeekOffset("backward"), duration)).toBe(70);
      expect(getClampedSeekTarget(80, getSeekOffset("forward"), duration)).toBe(90);
      expect(getSeekOffset("forward", true)).toBe(60);
    });

    it("clamps backward and forward seeks to the video duration boundaries", () => {
      expect(getClampedSeekTarget(5, getSeekOffset("backward"), 120)).toBe(0);
      expect(getClampedSeekTarget(118, getSeekOffset("forward"), 120)).toBe(120);
      expect(getClampedSeekTarget(140, getSeekOffset("forward"), 120)).toBe(120);
      expect(getClampedSeekTarget(-5, getSeekOffset("backward"), 120)).toBe(0);
    });

    it("uses the seekable range when the media duration is not available", () => {
      expect(getClampedSeekTarget(12, getSeekOffset("backward"), Number.NaN, { start: 10, end: 60 })).toBe(10);
      expect(getClampedSeekTarget(55, getSeekOffset("forward"), Number.NaN, { start: 10, end: 60 })).toBe(60);
      expect(getClampedSeekTarget(55, getSeekOffset("forward"), Number.NaN)).toBeNull();
    });
  });

  it("reports source resolution without implying a selectable quality tier", () => {
    expect(getPlaybackResolutionLabel(1920, 1080)).toBe("1920×1080");
    expect(getPlaybackResolutionLabel(0, 0)).toBe("unavailable");
  });

  it("supports exactly the seven required playback speeds", () => {
    expect(playbackSpeeds).toEqual([0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]);
    expect(playbackSpeeds).toHaveLength(7);
  });

  it("changes speed sequentially through all 7 presets and clamps at both ends", () => {
    // Stepping up from 0.5 to 2
    expect(getPlaybackSpeedAfterShortcut(0.5, 1)).toBe(0.75);
    expect(getPlaybackSpeedAfterShortcut(0.75, 1)).toBe(1);
    expect(getPlaybackSpeedAfterShortcut(1, 1)).toBe(1.25);
    expect(getPlaybackSpeedAfterShortcut(1.25, 1)).toBe(1.5);
    expect(getPlaybackSpeedAfterShortcut(1.5, 1)).toBe(1.75);
    expect(getPlaybackSpeedAfterShortcut(1.75, 1)).toBe(2);
    // Clamping at maximum (2)
    expect(getPlaybackSpeedAfterShortcut(2, 1)).toBe(2);

    // Stepping down from 2 to 0.5
    expect(getPlaybackSpeedAfterShortcut(2, -1)).toBe(1.75);
    expect(getPlaybackSpeedAfterShortcut(1.75, -1)).toBe(1.5);
    expect(getPlaybackSpeedAfterShortcut(1.5, -1)).toBe(1.25);
    expect(getPlaybackSpeedAfterShortcut(1.25, -1)).toBe(1);
    expect(getPlaybackSpeedAfterShortcut(1, -1)).toBe(0.75);
    expect(getPlaybackSpeedAfterShortcut(0.75, -1)).toBe(0.5);
    // Clamping at minimum (0.5)
    expect(getPlaybackSpeedAfterShortcut(0.5, -1)).toBe(0.5);

    // Unrecognized speed defaults to 1 as starting point
    expect(getPlaybackSpeedAfterShortcut(0.9, 1)).toBe(1.25);
    expect(getPlaybackSpeedAfterShortcut(0.9, -1)).toBe(0.75);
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

    // Never seek if lesson is marked completed (prevents looping or immediate completion)
    expect(shouldSeekToSavedPosition(45, 120, true)).toBe(false);
    expect(shouldSeekToSavedPosition(115, 120, true)).toBe(false);
  });

  it("calculates safe resume playback position handling completed and invalid values", () => {
    expect(getResumePlaybackPosition(45)).toBe(45);
    expect(getResumePlaybackPosition(45, false)).toBe(45);
    // Reset to 0 when completed
    expect(getResumePlaybackPosition(45, true)).toBe(0);
    expect(getResumePlaybackPosition(120, true)).toBe(0);
    // Reset to 0 for invalid/missing values
    expect(getResumePlaybackPosition(0)).toBe(0);
    expect(getResumePlaybackPosition(-10)).toBe(0);
    expect(getResumePlaybackPosition(null)).toBe(0);
    expect(getResumePlaybackPosition(undefined)).toBe(0);
    expect(getResumePlaybackPosition(Number.NaN)).toBe(0);
  });

  it("never reports Playing when resolution is unavailable or video is errored", () => {
    // When resolution is unavailable, should not report Playing even if play state is true
    expect(getPlaybackStateLabel({
      playbackError: false,
      isBuffering: false,
      resolution: "unavailable",
      duration: 0,
      playing: true,
    })).toBe("· Loading…");

    // When there is an error
    expect(getPlaybackStateLabel({
      playbackError: true,
      isBuffering: false,
      resolution: "1920×1080",
      duration: 305,
      playing: true,
    })).toBe("· Error");

    // When paused
    expect(getPlaybackStateLabel({
      playbackError: false,
      isBuffering: false,
      resolution: "1920×1080",
      duration: 305,
      playing: false,
    })).toBe("· Paused");

    // When legitimately playing with valid duration and resolution
    expect(getPlaybackStateLabel({
      playbackError: false,
      isBuffering: false,
      resolution: "1920×1080",
      duration: 305,
      playing: true,
    })).toBe("· Playing");
  });

  it("prefers active playback over a stale connecting status and reports real waiting as buffering", () => {
    expect(getPlaybackStateLabel({
      playbackError: false,
      isBuffering: false,
      resolution: "1920x1080",
      duration: 100,
      playing: true,
      networkStatus: "connecting",
    })).toContain("Playing");

    expect(getPlaybackStateLabel({
      playbackError: false,
      isBuffering: true,
      resolution: "1920x1080",
      duration: 100,
      playing: true,
      networkStatus: "buffering",
    })).toContain("Buffering");
  });

  it("reports Paused after metadata is ready even if the status began as Connecting", () => {
    expect(getPlaybackStateLabel({
      playbackError: false,
      isBuffering: false,
      resolution: "1920×1080",
      duration: 4,
      playing: false,
      networkStatus: "connecting",
    })).toBe("· Paused");

    expect(getPlaybackStateLabel({
      playbackError: false,
      isBuffering: true,
      resolution: "unavailable",
      duration: 0,
      playing: false,
      networkStatus: "connecting",
    })).toBe("· Connecting");
  });

  describe("Task 3 Phase 3: network problem detection and recovery states", () => {
    it("reports exact status display strings for all 8 states", () => {
      expect(getPlaybackStatusDisplay("connecting")).toBe("Connecting.");
      expect(getPlaybackStatusDisplay("buffering")).toBe("Buffering.");
      expect(getPlaybackStatusDisplay("connection-lost")).toBe("Connection lost.");
      expect(getPlaybackStatusDisplay("playback-interrupted")).toBe("Playback interrupted.");
      expect(getPlaybackStatusDisplay("retrying")).toBe("Retrying.");
      expect(getPlaybackStatusDisplay("playback-failed")).toBe("Playback failed.");
      expect(getPlaybackStatusDisplay("playing")).toBe("Playing.");
      expect(getPlaybackStatusDisplay("paused")).toBe("Paused.");
    });

    it("displays Connection lost when browser is offline or status is connection-lost", () => {
      expect(getPlaybackStateLabel({
        playbackError: false,
        isBuffering: false,
        resolution: "1920×1080",
        duration: 300,
        playing: true,
        isOnline: false,
      })).toBe("· Connection lost");

      expect(getPlaybackStateLabel({
        playbackError: false,
        isBuffering: false,
        resolution: "1920×1080",
        duration: 300,
        playing: false,
        networkStatus: "connection-lost",
      })).toBe("· Connection lost");
    });

    it("displays Retrying when retry attempt is in progress", () => {
      expect(getPlaybackStateLabel({
        playbackError: false,
        isBuffering: true,
        resolution: "1920×1080",
        duration: 300,
        playing: false,
        networkStatus: "retrying",
      })).toBe("· Retrying");

      expect(getPlaybackStateLabel({
        playbackError: false,
        isBuffering: true,
        resolution: "1920×1080",
        duration: 300,
        playing: false,
        retryAttempt: 2,
      })).toBe("· Retrying");
    });

    it("displays Playback interrupted when stream encounters a transient stall", () => {
      expect(getPlaybackStateLabel({
        playbackError: false,
        isBuffering: true,
        resolution: "1920×1080",
        duration: 300,
        playing: true,
        networkStatus: "playback-interrupted",
      })).toBe("· Playback interrupted");
    });

    it("displays Playback failed when maximum retries are exhausted", () => {
      expect(getPlaybackStateLabel({
        playbackError: false,
        isBuffering: false,
        resolution: "1920×1080",
        duration: 300,
        playing: false,
        networkStatus: "playback-failed",
      })).toBe("· Playback failed");
    });
  });

  describe("exponential backoff and retry policy", () => {
    it("enforces maximum 3 attempts and exactly 1s, 2s, 4s delay intervals", () => {
      expect(MAX_RETRY_ATTEMPTS).toBe(3);
      expect(RETRY_DELAYS).toEqual([1000, 2000, 4000]);

      expect(getRetryDelayMs(1)).toBe(1000); // 1st retry: 1s
      expect(getRetryDelayMs(2)).toBe(2000); // 2nd retry: 2s
      expect(getRetryDelayMs(3)).toBe(4000); // 3rd retry: 4s

      // Exceeded or invalid attempts return null to halt retries
      expect(getRetryDelayMs(0)).toBeNull();
      expect(getRetryDelayMs(4)).toBeNull();
      expect(getRetryDelayMs(-1)).toBeNull();
      expect(getRetryDelayMs(Number.NaN)).toBeNull();
    });

    it("identifies permanent non-recoverable errors and rejects infinite retries", () => {
      // 401 Unauthorized
      expect(isRecoverablePlaybackError("401 Unauthorized stream request")).toBe(false);
      expect(isRecoverablePlaybackError("User session unauthorized")).toBe(false);

      // 403 Forbidden / Subscription required
      expect(isRecoverablePlaybackError("403 Forbidden: subscription required")).toBe(false);
      expect(isRecoverablePlaybackError("Access denied to premium course lesson")).toBe(false);

      // 404 Not Found
      expect(isRecoverablePlaybackError("404 Not Found")).toBe(false);
      expect(isRecoverablePlaybackError("Invalid lesson resource")).toBe(false);

      // Unsupported media format (code 4)
      expect(isRecoverablePlaybackError({ code: 4, message: "Media format not supported" })).toBe(false);
    });

    it("identifies recoverable transient errors", () => {
      // Network drop / abort / timeout
      expect(isRecoverablePlaybackError("NetworkError: fetch failed")).toBe(true);
      expect(isRecoverablePlaybackError({ code: 2, message: "Network connection lost" })).toBe(true);
      expect(isRecoverablePlaybackError({ code: 3, message: "Transient chunk decode stall" })).toBe(true);

      // When offline, it is always recoverable once connection is restored
      expect(isRecoverablePlaybackError("Offline", false)).toBe(true);
    });

    it("constructs recovery stream URL with timestamped retry query parameter", () => {
      const original = "https://example.com/video/stream.mp4";
      const recoveryUrl = getRecoveryStreamUrl(original, 1);
      expect(recoveryUrl).toContain("https://example.com/video/stream.mp4?_vidora_retry=1_");

      // Appends correctly with existing query parameters
      const withParams = "https://example.com/stream?token=abc";
      const recoveryWithParams = getRecoveryStreamUrl(withParams, 2);
      expect(recoveryWithParams).toContain("&_vidora_retry=2_");

      // Attempt <= 0 returns original source
      expect(getRecoveryStreamUrl(original, 0)).toBe(original);
    });
  });

  describe("audio preferences persistence", () => {
    it("uses vidora_player_audio_prefs storage key and default values", () => {
      expect(AUDIO_PREFERENCES_KEY).toBe("vidora_player_audio_prefs");
      expect(DEFAULT_AUDIO_PREFERENCES).toEqual({ volume: 1, muted: false });
    });

    it("parses valid audio preferences JSON", () => {
      const parsed = parseAudioPreferences('{"volume":0.65,"muted":true}');
      expect(parsed).toEqual({ volume: 0.65, muted: true });
    });

    it("accepts boundary volume values 0 and 1", () => {
      expect(parseAudioPreferences('{"volume":0,"muted":true}')).toEqual({ volume: 0, muted: true });
      expect(parseAudioPreferences('{"volume":1,"muted":false}')).toEqual({ volume: 1, muted: false });
    });

    it("falls back to default volume when stored volume is invalid or out of range", () => {
      // Out of range (< 0 or > 1)
      expect(parseAudioPreferences('{"volume":-0.2,"muted":false}')).toEqual({ volume: 1, muted: false });
      expect(parseAudioPreferences('{"volume":1.5,"muted":false}')).toEqual({ volume: 1, muted: false });
      // Non-numeric or non-finite
      expect(parseAudioPreferences('{"volume":"high","muted":false}')).toEqual({ volume: 1, muted: false });
      expect(parseAudioPreferences('{"volume":null,"muted":false}')).toEqual({ volume: 1, muted: false });
      expect(parseAudioPreferences('{"volume":NaN,"muted":false}')).toEqual({ volume: 1, muted: false });
    });

    it("falls back to default muted state when muted is not boolean", () => {
      expect(parseAudioPreferences('{"volume":0.5,"muted":"yes"}')).toEqual({ volume: 0.5, muted: false });
      expect(parseAudioPreferences('{"volume":0.5,"muted":1}')).toEqual({ volume: 0.5, muted: false });
      expect(parseAudioPreferences('{"volume":0.5,"muted":null}')).toEqual({ volume: 0.5, muted: false });
    });

    it("handles null, empty, malformed, or array input gracefully", () => {
      expect(parseAudioPreferences(null)).toEqual({ volume: 1, muted: false });
      expect(parseAudioPreferences("")).toEqual({ volume: 1, muted: false });
      expect(parseAudioPreferences("not-json")).toEqual({ volume: 1, muted: false });
      expect(parseAudioPreferences("[]")).toEqual({ volume: 1, muted: false });
      expect(parseAudioPreferences('"string"')).toEqual({ volume: 1, muted: false });
      expect(parseAudioPreferences("123")).toEqual({ volume: 1, muted: false });
    });

    it("reads stored audio preferences from storage adapter", () => {
      const mockStorage: Record<string, string> = {
        [AUDIO_PREFERENCES_KEY]: JSON.stringify({ volume: 0.42, muted: true }),
      };
      const storageAdapter = {
        getItem: vi.fn((key: string) => mockStorage[key] ?? null),
        setItem: vi.fn((key: string, val: string) => { mockStorage[key] = val; }),
      };

      const prefs = getStoredAudioPreferences(storageAdapter);
      expect(prefs).toEqual({ volume: 0.42, muted: true });
      expect(storageAdapter.getItem).toHaveBeenCalledWith(AUDIO_PREFERENCES_KEY);
    });

    it("writes clamped and validated audio preferences to storage adapter", () => {
      const mockStorage: Record<string, string> = {};
      const storageAdapter = {
        getItem: vi.fn((key: string) => mockStorage[key] ?? null),
        setItem: vi.fn((key: string, val: string) => { mockStorage[key] = val; }),
      };

      storeAudioPreferences({ volume: 0.8, muted: false }, storageAdapter);
      expect(storageAdapter.setItem).toHaveBeenCalledWith(
        AUDIO_PREFERENCES_KEY,
        JSON.stringify({ volume: 0.8, muted: false })
      );

      // Clamping volume > 1 to 1
      storeAudioPreferences({ volume: 1.5, muted: true }, storageAdapter);
      expect(storageAdapter.setItem).toHaveBeenCalledWith(
        AUDIO_PREFERENCES_KEY,
        JSON.stringify({ volume: 1, muted: true })
      );

      // Clamping volume < 0 to 0
      storeAudioPreferences({ volume: -0.5, muted: true }, storageAdapter);
      expect(storageAdapter.setItem).toHaveBeenCalledWith(
        AUDIO_PREFERENCES_KEY,
        JSON.stringify({ volume: 0, muted: true })
      );
    });

    it("safely handles storage throwing errors without crashing", () => {
      const failingStorage = {
        getItem: vi.fn(() => { throw new Error("QuotaExceededError or security block"); }),
        setItem: vi.fn(() => { throw new Error("QuotaExceededError or security block"); }),
      };

      // Does not throw
      expect(getStoredAudioPreferences(failingStorage)).toEqual({ volume: 1, muted: false });
      expect(() => storeAudioPreferences({ volume: 0.5, muted: true }, failingStorage)).not.toThrow();
    });

    it("returns default preferences when no storage is available (e.g. SSR)", () => {
      expect(getStoredAudioPreferences(null)).toEqual({ volume: 1, muted: false });
      expect(() => storeAudioPreferences({ volume: 0.5, muted: false }, null)).not.toThrow();
    });
  });
});
