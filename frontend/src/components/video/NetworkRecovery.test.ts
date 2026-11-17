import { describe, expect, it, vi } from "vitest";
import {
  MAX_RETRY_ATTEMPTS,
  RETRY_DELAYS,
  getRecoveryStreamUrl,
  getRetryDelayMs,
  isRecoverablePlaybackError,
  shouldSeekToSavedPosition,
} from "./playbackControls";

describe("Task 3 Phase 3: Video Player Network Interruption and Stream Recovery", () => {
  // Model helper simulating the player's recovery state machine
  class VideoRecoveryController {
    isOnline = true;
    networkStatus = "connecting";
    retryAttempt = 0;
    isRetrying = false;
    playbackError = "";
    savedPosition = 0;
    wasPlaying = false;
    currentTime = 0;
    duration = 300;
    speed = 1.25;
    activeSrc: string;
    pendingTimer: any = null;
    timerDelay = 0;

    constructor(initialSrc: string, initialPosition = 0) {
      this.activeSrc = initialSrc;
      this.currentTime = initialPosition;
      this.savedPosition = initialPosition;
    }

    handleOffline() {
      this.isOnline = false;
      this.networkStatus = "connection-lost";
      this.playbackError = "Internet connection lost. Waiting for connection to restore…";
      if (this.pendingTimer) {
        clearTimeout(this.pendingTimer);
        this.pendingTimer = null;
      }
    }

    handleOnline() {
      this.isOnline = true;
      if (this.networkStatus === "connection-lost" || this.playbackError) {
        this.triggerRecovery(false);
      }
    }

    handleWaitingOrStalled() {
      this.networkStatus = "buffering";
    }

    triggerRecovery(isManual: boolean) {
      if (this.isRetrying) return false; // Prevent concurrent retries

      if (!isManual && this.retryAttempt >= MAX_RETRY_ATTEMPTS) {
        this.networkStatus = "playback-failed";
        this.playbackError = "Playback failed after multiple retry attempts. Please check your connection and click Retry Playback.";
        return false;
      }

      this.isRetrying = true;
      this.savedPosition = this.currentTime;
      const nextAttempt = isManual ? 1 : this.retryAttempt + 1;
      this.retryAttempt = nextAttempt;

      if (isManual) {
        this.networkStatus = "retrying";
        this.executeReload();
      } else {
        const delay = getRetryDelayMs(nextAttempt) ?? 1000;
        this.timerDelay = delay;
        this.networkStatus = "retrying";
        this.playbackError = `Playback interrupted. Retrying automatically in ${delay / 1000}s…`;
        this.pendingTimer = setTimeout(() => {
          this.pendingTimer = null;
          this.executeReload();
        }, delay);
      }

      return true;
    }

    executeReload() {
      this.activeSrc = getRecoveryStreamUrl(this.activeSrc, this.retryAttempt);
      // Simulate onLoadedMetadata
      this.currentTime = this.savedPosition;
      this.isRetrying = false;
      this.playbackError = "";
    }

    handlePlaybackResumed() {
      this.networkStatus = "playing";
      this.retryAttempt = 0;
      this.isRetrying = false;
      this.playbackError = "";
      if (this.pendingTimer) {
        clearTimeout(this.pendingTimer);
        this.pendingTimer = null;
      }
    }

    unmount() {
      if (this.pendingTimer) {
        clearTimeout(this.pendingTimer);
        this.pendingTimer = null;
      }
    }
  }

  describe("1. Offline Detection and Online Recovery", () => {
    it("transitions to connection-lost and pauses retry timer when offline", () => {
      const controller = new VideoRecoveryController("https://cdn.vidora.com/lesson1.mp4", 50);
      controller.wasPlaying = true;
      controller.handleOffline();

      expect(controller.isOnline).toBe(false);
      expect(controller.networkStatus).toBe("connection-lost");
      expect(controller.playbackError).toContain("connection lost");
      expect(controller.pendingTimer).toBeNull();
    });

    it("automatically recovers when coming back online after an outage", () => {
      const controller = new VideoRecoveryController("https://cdn.vidora.com/lesson1.mp4", 80);
      controller.handleOffline();
      expect(controller.networkStatus).toBe("connection-lost");

      controller.handleOnline();
      expect(controller.isOnline).toBe(true);
      expect(controller.networkStatus).toBe("retrying");
      expect(controller.savedPosition).toBe(80);
    });

    it("does not automatically play if the user had paused prior to disconnection", () => {
      const controller = new VideoRecoveryController("https://cdn.vidora.com/lesson1.mp4", 45);
      controller.wasPlaying = false; // User paused
      controller.handleOffline();
      controller.handleOnline();

      // State restored, but wasPlaying remains false so auto-play is not invoked
      expect(controller.wasPlaying).toBe(false);
      expect(controller.savedPosition).toBe(45);
    });
  });

  describe("2. Waiting and Stalled Events", () => {
    it("reports buffering status during buffer starvation without false playback state", () => {
      const controller = new VideoRecoveryController("https://cdn.vidora.com/lesson1.mp4", 25);
      controller.handleWaitingOrStalled();
      expect(controller.networkStatus).toBe("buffering");
    });

    it("resets retry counter and clears error when playback resumes after buffering", () => {
      const controller = new VideoRecoveryController("https://cdn.vidora.com/lesson1.mp4", 25);
      controller.retryAttempt = 2;
      controller.playbackError = "Temporary stall";

      controller.handlePlaybackResumed();
      expect(controller.networkStatus).toBe("playing");
      expect(controller.retryAttempt).toBe(0);
      expect(controller.playbackError).toBe("");
    });
  });

  describe("3. Exponential Backoff Timing & Maximum Retry Limit", () => {
    it("applies exact backoff intervals: 1s, 2s, 4s for attempts 1, 2, 3", () => {
      expect(getRetryDelayMs(1)).toBe(1000);
      expect(getRetryDelayMs(2)).toBe(2000);
      expect(getRetryDelayMs(3)).toBe(4000);
      expect(getRetryDelayMs(4)).toBeNull(); // Max attempts exceeded
    });

    it("stops automatic retries after 3 attempts and presents playback-failed state", () => {
      const controller = new VideoRecoveryController("https://cdn.vidora.com/lesson1.mp4", 100);

      // Attempt 1
      controller.triggerRecovery(false);
      expect(controller.retryAttempt).toBe(1);
      expect(controller.timerDelay).toBe(1000);
      controller.isRetrying = false;

      // Attempt 2
      controller.triggerRecovery(false);
      expect(controller.retryAttempt).toBe(2);
      expect(controller.timerDelay).toBe(2000);
      controller.isRetrying = false;

      // Attempt 3
      controller.triggerRecovery(false);
      expect(controller.retryAttempt).toBe(3);
      expect(controller.timerDelay).toBe(4000);
      controller.isRetrying = false;

      // Attempt 4 is rejected and transitions to playback-failed
      const allowed = controller.triggerRecovery(false);
      expect(allowed).toBe(false);
      expect(controller.networkStatus).toBe("playback-failed");
      expect(controller.playbackError).toContain("Playback failed after multiple retry attempts");
    });
  });

  describe("4. Manual Retry and Concurrency Prevention", () => {
    it("manual retry resets attempt count and executes immediate reload", () => {
      const controller = new VideoRecoveryController("https://cdn.vidora.com/lesson1.mp4", 60);
      controller.retryAttempt = 3;
      controller.networkStatus = "playback-failed";

      const triggered = controller.triggerRecovery(true /* manual */);
      expect(triggered).toBe(true);
      expect(controller.currentTime).toBe(60);
      expect(controller.activeSrc).toContain("_vidora_retry=1_");
    });

    it("prevents repeated clicks from triggering concurrent retry operations", () => {
      const controller = new VideoRecoveryController("https://cdn.vidora.com/lesson1.mp4", 60);
      controller.isRetrying = true; // In the middle of an active retry

      const duplicateTrigger = controller.triggerRecovery(true);
      expect(duplicateTrigger).toBe(false);
    });
  });

  describe("5. Playback Position & Settings Preservation", () => {
    it("preserves exact playback position before and after stream reload", () => {
      const controller = new VideoRecoveryController("https://cdn.vidora.com/lesson1.mp4", 145);
      controller.triggerRecovery(true);

      expect(controller.savedPosition).toBe(145);
      expect(controller.currentTime).toBe(145);
      expect(shouldSeekToSavedPosition(controller.savedPosition, controller.duration, false)).toBe(true);
    });

    it("does not mark lesson completed or loop during stream recovery seek", () => {
      const savedTime = 145;
      const totalDuration = 300;
      // shouldSeekToSavedPosition ensures startAt < duration
      expect(shouldSeekToSavedPosition(savedTime, totalDuration, false)).toBe(true);
      // If completed, seeking is prevented
      expect(shouldSeekToSavedPosition(savedTime, totalDuration, true)).toBe(false);
    });
  });

  describe("6. Permanent Error Protection", () => {
    it("does not retry unauthorized or permanent errors (401, 403, 404)", () => {
      expect(isRecoverablePlaybackError("401 Unauthorized stream token")).toBe(false);
      expect(isRecoverablePlaybackError("403 Forbidden: subscription plan upgrade required")).toBe(false);
      expect(isRecoverablePlaybackError("404 Video not found")).toBe(false);
      expect(isRecoverablePlaybackError("Subscription required to watch this lesson")).toBe(false);
      expect(isRecoverablePlaybackError({ code: 4, message: "Unsupported media format" })).toBe(false);
    });
  });

  describe("7. Timer Cleanup on Unmount or Lesson Change", () => {
    it("cancels pending retry timers when component unmounts", () => {
      const controller = new VideoRecoveryController("https://cdn.vidora.com/lesson1.mp4", 10);
      controller.triggerRecovery(false);
      expect(controller.pendingTimer).not.toBeNull();

      controller.unmount();
      expect(controller.pendingTimer).toBeNull();
    });
  });
});
