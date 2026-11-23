/**
 * Cross-browser media helpers supporting standard HTML5, iOS Safari WebKit fullscreen & presentation modes,
 * and desktop/mobile fallbacks.
 */

export interface FullscreenCapabilities {
  supported: boolean;
  type: "standard" | "webkit-video" | "webkit-element" | "none";
}

export interface PictureInPictureCapabilities {
  supported: boolean;
  type: "standard" | "webkit-presentation" | "none";
}

/**
 * Detect fullscreen capabilities across standard Fullscreen API, WebKit element fullscreen,
 * and iOS Safari video element fullscreen (webkitEnterFullscreen).
 */
export function getFullscreenCapabilities(
  video: HTMLVideoElement | null,
  container: HTMLElement | null
): FullscreenCapabilities {
  if (typeof document !== "undefined") {
    if (
      Boolean(document.fullscreenEnabled) ||
      Boolean((document as any).webkitFullscreenEnabled) ||
      Boolean((document as any).mozFullScreenEnabled) ||
      Boolean((document as any).msFullscreenEnabled)
    ) {
      return { supported: true, type: "standard" };
    }
  }

  // WebKit element fullscreen (iPad, Safari desktop)
  if (container && typeof (container as any).webkitRequestFullscreen === "function") {
    return { supported: true, type: "webkit-element" };
  }

  // iOS Safari iPhone video element fullscreen
  if (
    video &&
    (Boolean((video as any).webkitSupportsFullscreen) ||
      typeof (video as any).webkitEnterFullscreen === "function")
  ) {
    return { supported: true, type: "webkit-video" };
  }

  return { supported: false, type: "none" };
}

/**
 * Requests fullscreen using the optimal supported browser API.
 */
export async function requestCrossBrowserFullscreen(
  video: HTMLVideoElement | null,
  container: HTMLElement | null
): Promise<void> {
  const caps = getFullscreenCapabilities(video, container);

  if (!caps.supported) {
    throw new Error("Fullscreen is not supported in this browser or was blocked.");
  }

  // 1. Standard container fullscreen (Chrome, Edge, Firefox, Android)
  if (container) {
    if (typeof container.requestFullscreen === "function") {
      return await container.requestFullscreen();
    }
    if (typeof (container as any).webkitRequestFullscreen === "function") {
      return (container as any).webkitRequestFullscreen();
    }
    if (typeof (container as any).mozRequestFullScreen === "function") {
      return (container as any).mozRequestFullScreen();
    }
    if (typeof (container as any).msRequestFullscreen === "function") {
      return (container as any).msRequestFullscreen();
    }
  }

  // 2. iOS Safari iPhone fallback on video element
  if (video && typeof (video as any).webkitEnterFullscreen === "function") {
    return (video as any).webkitEnterFullscreen();
  }

  throw new Error("Fullscreen could not be initiated in this browser.");
}

/**
 * Exits fullscreen across standard and WebKit implementations.
 */
export async function exitCrossBrowserFullscreen(
  video: HTMLVideoElement | null
): Promise<void> {
  if (typeof document !== "undefined") {
    if (document.fullscreenElement && typeof document.exitFullscreen === "function") {
      return await document.exitFullscreen();
    }
    if ((document as any).webkitFullscreenElement && typeof (document as any).webkitExitFullscreen === "function") {
      return (document as any).webkitExitFullscreen();
    }
    if ((document as any).mozFullScreenElement && typeof (document as any).mozCancelFullScreen === "function") {
      return (document as any).mozCancelFullScreen();
    }
    if ((document as any).msFullscreenElement && typeof (document as any).msExitFullscreen === "function") {
      return (document as any).msExitFullscreen();
    }
  }

  // iOS Safari video element exit
  if (video && typeof (video as any).webkitExitFullscreen === "function") {
    return (video as any).webkitExitFullscreen();
  }
}

/**
 * Determines whether the video or container is currently in fullscreen mode.
 */
export function isCurrentlyFullscreen(video: HTMLVideoElement | null): boolean {
  if (typeof document !== "undefined") {
    if (
      Boolean(document.fullscreenElement) ||
      Boolean((document as any).webkitFullscreenElement) ||
      Boolean((document as any).mozFullScreenElement) ||
      Boolean((document as any).msFullscreenElement)
    ) {
      return true;
    }
  }

  // iOS Safari native video fullscreen state
  if (video && Boolean((video as any).webkitDisplayingFullscreen)) {
    return true;
  }

  return false;
}

/**
 * Detect Picture-in-Picture capabilities across standard PiP and iOS WebKit presentation modes.
 */
export function getPictureInPictureCapabilities(
  video: HTMLVideoElement | null
): PictureInPictureCapabilities {
  if (typeof document !== "undefined" && Boolean(document.pictureInPictureEnabled)) {
    if (video && typeof video.requestPictureInPicture === "function") {
      return { supported: true, type: "standard" };
    }
  }

  // iOS Safari WebKit presentation mode
  if (
    video &&
    typeof (video as any).webkitSetPresentationMode === "function" &&
    typeof (video as any).webkitSupportsPresentationMode === "function" &&
    Boolean((video as any).webkitSupportsPresentationMode("picture-in-picture"))
  ) {
    return { supported: true, type: "webkit-presentation" };
  }

  return { supported: false, type: "none" };
}

/**
 * Requests Picture-in-Picture using standard API or iOS Safari WebKit presentation mode.
 */
export async function requestCrossBrowserPictureInPicture(
  video: HTMLVideoElement | null
): Promise<void> {
  const caps = getPictureInPictureCapabilities(video);

  if (!caps.supported || !video) {
    throw new Error("Picture-in-picture is not supported in this browser.");
  }

  if (caps.type === "standard" && typeof video.requestPictureInPicture === "function") {
    await video.requestPictureInPicture();
    return;
  }

  if (caps.type === "webkit-presentation" && typeof (video as any).webkitSetPresentationMode === "function") {
    (video as any).webkitSetPresentationMode("picture-in-picture");
    return;
  }

  throw new Error("Picture-in-picture could not be started in this browser.");
}

/**
 * Exits Picture-in-Picture across standard and iOS WebKit modes.
 */
export async function exitCrossBrowserPictureInPicture(
  video: HTMLVideoElement | null
): Promise<void> {
  if (typeof document !== "undefined" && Boolean(document.pictureInPictureElement)) {
    if (typeof document.exitPictureInPicture === "function") {
      await document.exitPictureInPicture();
      return;
    }
  }

  if (video && typeof (video as any).webkitSetPresentationMode === "function") {
    (video as any).webkitSetPresentationMode("inline");
  }
}

/**
 * Determines whether the video is currently displayed in Picture-in-Picture mode.
 */
export function isCurrentlyPictureInPicture(video: HTMLVideoElement | null): boolean {
  if (typeof document !== "undefined" && Boolean(document.pictureInPictureElement)) {
    return document.pictureInPictureElement === video;
  }

  if (video && (video as any).webkitPresentationMode === "picture-in-picture") {
    return true;
  }

  return false;
}

/**
 * Touch gesture resolution for video player interactions.
 * Single tap toggles controls.
 * Double tap on left side (< 40%) seeks backward 10s.
 * Double tap on right side (> 60%) seeks forward 10s.
 * Double tap in center (40-60%) toggles play/pause.
 */
import { getSeekOffset } from "./playbackControls";

export type TouchGestureAction =
  | { type: "seek-backward"; seconds: number }
  | { type: "seek-forward"; seconds: number }
  | { type: "toggle-play" }
  | { type: "toggle-controls" };

export function resolveTouchTapAction(
  relativeX: number,
  isDoubleTap: boolean
): TouchGestureAction {
  if (isDoubleTap) {
    if (relativeX < 0.4) {
      return { type: "seek-backward", seconds: getSeekOffset("backward") };
    }
    if (relativeX > 0.6) {
      return { type: "seek-forward", seconds: getSeekOffset("forward") };
    }
    return { type: "toggle-play" };
  }
  return { type: "toggle-controls" };
}
