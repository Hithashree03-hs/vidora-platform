import { getKeyboardSeekOffset, isCtrlSeekShortcut, seekVideoElement } from "./playbackControls";

export function handlePlayerSeekKeydown(
  event: KeyboardEvent,
  video: Pick<HTMLMediaElement, "currentTime" | "duration" | "seekable"> | null,
  playerFocused: boolean,
  fallbackDuration = 0,
): boolean {
  if (!video || !playerFocused || event.defaultPrevented) return false;

  const target = event.target as HTMLElement | null;
  const tag = target?.tagName?.toUpperCase() ?? "";
  const closestMatch = target && typeof target.closest === "function"
    ? target.closest('[contenteditable="true"], [role="textbox"], [role="slider"]')
    : null;
  const typingOrSliderTarget =
    ["INPUT", "TEXTAREA", "SELECT"].includes(tag) ||
    target?.isContentEditable ||
    Boolean(closestMatch);
  if (typingOrSliderTarget) return false;

  const offset = getKeyboardSeekOffset(event.key, event.shiftKey);
  if (offset === null) return false;

  const isCtrlSeek = isCtrlSeekShortcut(event.key, event.ctrlKey, event.metaKey, event.altKey);
  if ((event.ctrlKey || event.metaKey || event.altKey) && !isCtrlSeek) return false;

  // Suppress browser scrolling even if duration metadata is not ready yet.
  event.preventDefault();
  seekVideoElement(video, offset, fallbackDuration);
  return true;
}

export function registerPlayerKeyboardListener(
  target: EventTarget,
  listener: (event: KeyboardEvent) => void,
): () => void {
  const eventListener = listener as EventListener;
  // Capture the shortcut before native media controls or nested player controls
  // can consume the arrow key event during bubbling.
  const captureOptions = { capture: true };
  target.addEventListener("keydown", eventListener, captureOptions);
  return () => target.removeEventListener("keydown", eventListener, captureOptions);
}
