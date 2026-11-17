import { describe, expect, it } from "vitest";
import { handlePlayerSeekKeydown, registerPlayerKeyboardListener } from "./playerKeyboard";

type TestKeyboardEventOptions = {
  target?: object;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
};

function keyboardEvent(key: string, options: TestKeyboardEventOptions = {}): KeyboardEvent {
  const event = new Event("keydown", { cancelable: true }) as KeyboardEvent;
  Object.defineProperties(event, {
    key: { value: key },
    code: { value: key },
    ctrlKey: { value: options.ctrlKey ?? false },
    metaKey: { value: options.metaKey ?? false },
    altKey: { value: options.altKey ?? false },
    shiftKey: { value: options.shiftKey ?? false },
    target: { value: options.target ?? { tagName: "VIDEO" } },
  });
  return event;
}

function fakeVideo(currentTime: number, duration = 240) {
  return {
    currentTime,
    duration,
    seekable: {
      length: 0,
      start: () => 0,
      end: () => 0,
    },
  } as unknown as HTMLVideoElement;
}

class TrackingEventTarget extends EventTarget {
  registrations = 0;
  activeKeydownListeners = 0;
  addedInCapturePhase = false;
  removedInCapturePhase = false;

  override addEventListener(type: string, callback: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions) {
    if (type === "keydown" && callback) {
      this.registrations += 1;
      this.activeKeydownListeners += 1;
      this.addedInCapturePhase = typeof options === "object" && Boolean(options.capture);
    }
    super.addEventListener(type, callback, options);
  }

  override removeEventListener(type: string, callback: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions) {
    if (type === "keydown" && callback) {
      this.activeKeydownListeners -= 1;
      this.removedInCapturePhase = typeof options === "object" && Boolean(options.capture);
    }
    super.removeEventListener(type, callback, options);
  }
}

describe("shared video player keyboard seeking", () => {
  it.each([
    { source: "course MP4", url: "/media/course-lesson.mp4" },
    { source: "Cloudinary Auto rendition", url: "https://res.cloudinary.com/vidora/video/upload/lesson.mp4" },
    { source: "Cloudinary 720p rendition", url: "https://res.cloudinary.com/vidora/video/upload/lesson-720p.mp4" },
  ])("$source seeks on actual keydown events while a player control has focus", ({ url }) => {
    const listenerTarget = new TrackingEventTarget();
    const media = fakeVideo(75);
    Object.defineProperty(media, "src", { value: url });
    const buttonTarget = { tagName: "BUTTON", isContentEditable: false, closest: () => null };
    const listener = (event: KeyboardEvent) => {
      handlePlayerSeekKeydown(event, media, true);
    };
    const cleanup = registerPlayerKeyboardListener(listenerTarget, listener);
    expect(listenerTarget.addedInCapturePhase).toBe(true);

    const left = keyboardEvent("ArrowLeft", { target: buttonTarget });
    listenerTarget.dispatchEvent(left);
    expect(media.currentTime).toBe(65);
    expect(left.defaultPrevented).toBe(true);

    const right = keyboardEvent("ArrowRight", { target: buttonTarget });
    listenerTarget.dispatchEvent(right);
    expect(media.currentTime).toBe(95);
    expect(right.defaultPrevented).toBe(true);

    cleanup();
    expect(listenerTarget.removedInCapturePhase).toBe(true);
    expect(listenerTarget.activeKeydownListeners).toBe(0);
  });

  it.each([
    { key: "ArrowLeft", ctrlKey: false, shiftKey: false, expected: 65 },
    { key: "ArrowRight", ctrlKey: false, shiftKey: false, expected: 105 },
    { key: "ArrowLeft", ctrlKey: true, shiftKey: false, expected: 65 },
    { key: "ArrowRight", ctrlKey: true, shiftKey: false, expected: 105 },
    { key: "ArrowLeft", ctrlKey: false, shiftKey: true, expected: 45 },
    { key: "ArrowRight", ctrlKey: false, shiftKey: true, expected: 135 },
  ])("$key with ctrlKey=$ctrlKey shiftKey=$shiftKey uses the fixed seek interval", ({ key, ctrlKey, shiftKey, expected }) => {
    const media = fakeVideo(75);
    const event = keyboardEvent(key, { ctrlKey, shiftKey });

    expect(handlePlayerSeekKeydown(event, media, true)).toBe(true);
    expect(media.currentTime).toBe(expected);
    expect(event.defaultPrevented).toBe(true);
  });

  it.each([
    { label: "input", target: { tagName: "INPUT", isContentEditable: false, closest: () => null } },
    { label: "textarea", target: { tagName: "TEXTAREA", isContentEditable: false, closest: () => null } },
    { label: "editable element", target: { tagName: "DIV", isContentEditable: true, closest: () => null } },
    {
      label: "seek slider",
      target: {
        tagName: "DIV",
        isContentEditable: false,
        closest: (selector: string) => selector.includes('[role="slider"]') ? {} : null,
      },
    },
  ])("does not intercept arrow keys from a focused $label", ({ target }) => {
    const media = fakeVideo(75);
    const event = keyboardEvent("ArrowRight", { target });

    expect(handlePlayerSeekKeydown(event, media, true)).toBe(false);
    expect(media.currentTime).toBe(75);
    expect(event.defaultPrevented).toBe(false);
  });

  it("ignores keys when the active element is outside this player", () => {
    const media = fakeVideo(75);
    const event = keyboardEvent("ArrowLeft");

    expect(handlePlayerSeekKeydown(event, media, false)).toBe(false);
    expect(media.currentTime).toBe(75);
    expect(event.defaultPrevented).toBe(false);
  });

  it("uses one registered listener, reads the current video ref, and removes the listener on cleanup", () => {
    const listenerTarget = new TrackingEventTarget();
    const firstVideo = fakeVideo(75);
    const nextVideo = fakeVideo(120);
    let currentVideo = firstVideo;
    const listener = (event: KeyboardEvent) => {
      handlePlayerSeekKeydown(event, currentVideo, true);
    };
    const cleanup = registerPlayerKeyboardListener(listenerTarget, listener);

    expect(listenerTarget.registrations).toBe(1);
    expect(listenerTarget.activeKeydownListeners).toBe(1);

    listenerTarget.dispatchEvent(keyboardEvent("ArrowLeft"));
    expect(firstVideo.currentTime).toBe(65);

    currentVideo = nextVideo;
    listenerTarget.dispatchEvent(keyboardEvent("ArrowRight"));
    expect(nextVideo.currentTime).toBe(150);
    expect(firstVideo.currentTime).toBe(65);
    expect(listenerTarget.registrations).toBe(1);
    expect(listenerTarget.activeKeydownListeners).toBe(1);

    cleanup();
    expect(listenerTarget.activeKeydownListeners).toBe(0);
    listenerTarget.dispatchEvent(keyboardEvent("ArrowLeft"));
    expect(nextVideo.currentTime).toBe(150);
  });
});
