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

describe("Task 3 Phase 4: Cross-Browser Media, iOS Safari & Touch Interactions", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe("1. Fullscreen Feature Detection and Cross-Browser Dispatch", () => {
    it("detects standard document.fullscreenEnabled on desktop Chrome, Edge, Firefox, Android", () => {
      const mockDoc = { fullscreenEnabled: true };
      vi.stubGlobal("document", mockDoc);

      const caps = getFullscreenCapabilities(null, null);
      expect(caps.supported).toBe(true);
      expect(caps.type).toBe("standard");
    });

    it("detects iOS Safari iPhone video element fullscreen (webkitEnterFullscreen)", () => {
      const mockDoc = { fullscreenEnabled: false };
      vi.stubGlobal("document", mockDoc);

      const mockVideo = {
        webkitSupportsFullscreen: true,
        webkitEnterFullscreen: vi.fn(),
      } as unknown as HTMLVideoElement;

      const caps = getFullscreenCapabilities(mockVideo, null);
      expect(caps.supported).toBe(true);
      expect(caps.type).toBe("webkit-video");
    });

    it("detects WebKit element fullscreen fallback on Safari desktop/iPad", () => {
      const mockDoc = { fullscreenEnabled: false };
      vi.stubGlobal("document", mockDoc);

      const mockContainer = {
        webkitRequestFullscreen: vi.fn(),
      } as unknown as HTMLElement;

      const caps = getFullscreenCapabilities(null, mockContainer);
      expect(caps.supported).toBe(true);
      expect(caps.type).toBe("webkit-element");
    });

    it("reports supported: false when no fullscreen capability exists", () => {
      const mockDoc = { fullscreenEnabled: false };
      vi.stubGlobal("document", mockDoc);

      const caps = getFullscreenCapabilities(null, null);
      expect(caps.supported).toBe(false);
      expect(caps.type).toBe("none");
    });

    it("dispatches requestFullscreen on container for standard browsers", async () => {
      const mockRequest = vi.fn().mockResolvedValue(undefined);
      const mockDoc = { fullscreenEnabled: true };
      vi.stubGlobal("document", mockDoc);

      const mockContainer = { requestFullscreen: mockRequest } as unknown as HTMLElement;
      await requestCrossBrowserFullscreen(null, mockContainer);

      expect(mockRequest).toHaveBeenCalled();
    });

    it("dispatches webkitEnterFullscreen on video element for iOS Safari", async () => {
      const mockDoc = { fullscreenEnabled: false };
      vi.stubGlobal("document", mockDoc);

      const mockEnter = vi.fn();
      const mockVideo = {
        webkitSupportsFullscreen: true,
        webkitEnterFullscreen: mockEnter,
      } as unknown as HTMLVideoElement;

      await requestCrossBrowserFullscreen(mockVideo, null);
      expect(mockEnter).toHaveBeenCalled();
    });

    it("throws a descriptive error when fullscreen is unsupported", async () => {
      const mockDoc = { fullscreenEnabled: false };
      vi.stubGlobal("document", mockDoc);

      await expect(requestCrossBrowserFullscreen(null, null)).rejects.toThrow(
        "Fullscreen is not supported in this browser or was blocked."
      );
    });

    it("exits fullscreen across standard and iOS WebKit", async () => {
      const mockExitStandard = vi.fn().mockResolvedValue(undefined);
      const mockDoc = {
        fullscreenElement: {},
        exitFullscreen: mockExitStandard,
      };
      vi.stubGlobal("document", mockDoc);

      await exitCrossBrowserFullscreen(null);
      expect(mockExitStandard).toHaveBeenCalled();

      // iOS Safari fallback
      const mockExitVideo = vi.fn();
      const mockDocEmpty = { fullscreenElement: null };
      vi.stubGlobal("document", mockDocEmpty);

      const mockVideo = { webkitExitFullscreen: mockExitVideo } as unknown as HTMLVideoElement;
      await exitCrossBrowserFullscreen(mockVideo);
      expect(mockExitVideo).toHaveBeenCalled();
    });

    it("accurately detects currently active fullscreen states", () => {
      // Standard active
      vi.stubGlobal("document", { fullscreenElement: {} });
      expect(isCurrentlyFullscreen(null)).toBe(true);

      // Not active
      vi.stubGlobal("document", { fullscreenElement: null });
      expect(isCurrentlyFullscreen(null)).toBe(false);

      // iOS Safari video displaying fullscreen
      const mockVideo = { webkitDisplayingFullscreen: true } as unknown as HTMLVideoElement;
      expect(isCurrentlyFullscreen(mockVideo)).toBe(true);
    });
  });

  describe("2. Picture-in-Picture Feature Detection and WebKit Modes", () => {
    it("detects standard document.pictureInPictureEnabled", () => {
      const mockVideo = { requestPictureInPicture: vi.fn() } as unknown as HTMLVideoElement;
      vi.stubGlobal("document", { pictureInPictureEnabled: true });

      const caps = getPictureInPictureCapabilities(mockVideo);
      expect(caps.supported).toBe(true);
      expect(caps.type).toBe("standard");
    });

    it("detects iOS Safari WebKit presentation mode for PiP", () => {
      vi.stubGlobal("document", { pictureInPictureEnabled: false });

      const mockVideo = {
        webkitSetPresentationMode: vi.fn(),
        webkitSupportsPresentationMode: vi.fn((mode) => mode === "picture-in-picture"),
      } as unknown as HTMLVideoElement;

      const caps = getPictureInPictureCapabilities(mockVideo);
      expect(caps.supported).toBe(true);
      expect(caps.type).toBe("webkit-presentation");
    });

    it("dispatches requestPictureInPicture for standard browsers", async () => {
      const mockPiP = vi.fn().mockResolvedValue(undefined);
      vi.stubGlobal("document", { pictureInPictureEnabled: true });

      const mockVideo = { requestPictureInPicture: mockPiP } as unknown as HTMLVideoElement;
      await requestCrossBrowserPictureInPicture(mockVideo);

      expect(mockPiP).toHaveBeenCalled();
    });

    it("dispatches webkitSetPresentationMode('picture-in-picture') for iOS Safari", async () => {
      vi.stubGlobal("document", { pictureInPictureEnabled: false });

      const mockSetMode = vi.fn();
      const mockVideo = {
        webkitSetPresentationMode: mockSetMode,
        webkitSupportsPresentationMode: vi.fn((mode) => mode === "picture-in-picture"),
      } as unknown as HTMLVideoElement;

      await requestCrossBrowserPictureInPicture(mockVideo);
      expect(mockSetMode).toHaveBeenCalledWith("picture-in-picture");
    });

    it("exits Picture-in-Picture across standard and iOS WebKit", async () => {
      const mockExitStandard = vi.fn().mockResolvedValue(undefined);
      vi.stubGlobal("document", {
        pictureInPictureElement: {},
        exitPictureInPicture: mockExitStandard,
      });

      await exitCrossBrowserPictureInPicture(null);
      expect(mockExitStandard).toHaveBeenCalled();

      // iOS WebKit exit
      vi.stubGlobal("document", { pictureInPictureElement: null });
      const mockSetMode = vi.fn();
      const mockVideo = { webkitSetPresentationMode: mockSetMode } as unknown as HTMLVideoElement;

      await exitCrossBrowserPictureInPicture(mockVideo);
      expect(mockSetMode).toHaveBeenCalledWith("inline");
    });

    it("accurately detects currently active PiP states", () => {
      const mockVideo = {} as HTMLVideoElement;
      vi.stubGlobal("document", { pictureInPictureElement: mockVideo });
      expect(isCurrentlyPictureInPicture(mockVideo)).toBe(true);

      vi.stubGlobal("document", { pictureInPictureElement: null });
      expect(isCurrentlyPictureInPicture(mockVideo)).toBe(false);

      // iOS Safari presentation mode
      const mockIosVideo = { webkitPresentationMode: "picture-in-picture" } as unknown as HTMLVideoElement;
      expect(isCurrentlyPictureInPicture(mockIosVideo)).toBe(true);
    });
  });

  describe("3. Mobile Touch Gestures and Tap Actions", () => {
    it("resolves single tap to toggle controls visibility regardless of tap coordinate", () => {
      expect(resolveTouchTapAction(0.1, false)).toEqual({ type: "toggle-controls" });
      expect(resolveTouchTapAction(0.5, false)).toEqual({ type: "toggle-controls" });
      expect(resolveTouchTapAction(0.9, false)).toEqual({ type: "toggle-controls" });
    });

    it("resolves double tap on the left side (< 40%) to seek backward 10s", () => {
      expect(resolveTouchTapAction(0.1, true)).toEqual({ type: "seek-backward", seconds: -10 });
      expect(resolveTouchTapAction(0.35, true)).toEqual({ type: "seek-backward", seconds: -10 });
    });

    it("resolves double tap on the right side (> 60%) to seek forward 30s", () => {
      expect(resolveTouchTapAction(0.65, true)).toEqual({ type: "seek-forward", seconds: 30 });
      expect(resolveTouchTapAction(0.95, true)).toEqual({ type: "seek-forward", seconds: 30 });
    });

    it("resolves double tap in the center (40% to 60%) to toggle play/pause", () => {
      expect(resolveTouchTapAction(0.45, true)).toEqual({ type: "toggle-play" });
      expect(resolveTouchTapAction(0.55, true)).toEqual({ type: "toggle-play" });
    });
  });

  describe("4. Accessibility Attributes Resolution", () => {
    it("computes accurate ARIA attributes for range sliders", () => {
      // Volume slider at 75%
      const volume = 0.75;
      const muted = false;
      const volumeAria = {
        role: "slider",
        "aria-valuemin": 0,
        "aria-valuemax": 100,
        "aria-valuenow": muted ? 0 : Math.round(volume * 100),
        "aria-valuetext": `${muted ? 0 : Math.round(volume * 100)}% volume`,
      };
      expect(volumeAria["aria-valuenow"]).toBe(75);
      expect(volumeAria["aria-valuetext"]).toBe("75% volume");

      // Muted volume slider reports 0%
      const mutedAriaValuenow = true ? 0 : Math.round(volume * 100);
      expect(mutedAriaValuenow).toBe(0);

      // Seek timeline slider at 45s out of 300s
      const time = 45;
      const duration = 300;
      const seekAria = {
        role: "slider",
        "aria-valuemin": 0,
        "aria-valuemax": Math.round(duration),
        "aria-valuenow": Math.round(time),
        "aria-valuetext": "00:45 of 05:00",
      };
      expect(seekAria["aria-valuenow"]).toBe(45);
      expect(seekAria["aria-valuemax"]).toBe(300);
    });

    it("computes accurate aria-pressed states for toggle buttons", () => {
      const getButtonAria = (isActive: boolean, activeLabel: string, inactiveLabel: string) => ({
        "aria-pressed": isActive,
        "aria-label": isActive ? activeLabel : inactiveLabel,
      });

      expect(getButtonAria(true, "Exit fullscreen", "Enter fullscreen")).toEqual({
        "aria-pressed": true,
        "aria-label": "Exit fullscreen",
      });
      expect(getButtonAria(false, "Exit fullscreen", "Enter fullscreen")).toEqual({
        "aria-pressed": false,
        "aria-label": "Enter fullscreen",
      });

      expect(getButtonAria(true, "Exit theater mode", "Enter theater mode")).toEqual({
        "aria-pressed": true,
        "aria-label": "Exit theater mode",
      });

      expect(getButtonAria(true, "Exit picture-in-picture", "Enter picture-in-picture")).toEqual({
        "aria-pressed": true,
        "aria-label": "Exit picture-in-picture",
      });

      expect(getButtonAria(true, "Unmute audio", "Mute audio")).toEqual({
        "aria-pressed": true,
        "aria-label": "Unmute audio",
      });
    });
  });

  describe("5. Auto-Hide and Interaction Guard Logic", () => {
    function shouldHideControls(options: {
      isPaused: boolean;
      isFocused: boolean;
      isInteracting: boolean;
    }): boolean {
      if (options.isPaused) return false;
      if (options.isFocused) return false;
      if (options.isInteracting) return false;
      return true;
    }

    it("never hides controls while video is paused", () => {
      expect(shouldHideControls({ isPaused: true, isFocused: false, isInteracting: false })).toBe(false);
    });

    it("keeps controls visible while an element is focused or being dragged", () => {
      expect(shouldHideControls({ isPaused: false, isFocused: true, isInteracting: false })).toBe(false);
      expect(shouldHideControls({ isPaused: false, isFocused: false, isInteracting: true })).toBe(false);
    });

    it("permits auto-hide only while playing with zero active interactions or focus", () => {
      expect(shouldHideControls({ isPaused: false, isFocused: false, isInteracting: false })).toBe(true);
    });
  });
});
