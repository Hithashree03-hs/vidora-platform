import { afterEach, describe, expect, it, vi } from "vitest";

const hookHarness = vi.hoisted(() => {
  type HookSlot = {
    kind: "ref" | "state" | "memo" | "effect";
    value?: any;
    deps?: readonly unknown[];
    callback?: () => void | (() => void);
    pending?: boolean;
  };

  const slots: HookSlot[] = [];
  const pendingEffects = new Set<number>();
  let cursor = 0;

  const depsMatch = (left: readonly unknown[] | undefined, right: readonly unknown[] | undefined) =>
    Boolean(left && right && left.length === right.length && left.every((value, index) => Object.is(value, right[index])));
  const next = () => cursor++;
  const memo = <T,>(factory: () => T, deps: readonly unknown[]): T => {
    const index = next();
    const current = slots[index];
    if (current?.kind === "memo" && depsMatch(current.deps, deps)) return current.value as T;
    const value = factory();
    slots[index] = { kind: "memo", value, deps };
    return value;
  };

  return {
    beginRender() {
      cursor = 0;
      pendingEffects.clear();
    },
    reset() {
      cursor = 0;
      slots.length = 0;
      pendingEffects.clear();
    },
    useRef<T>(initialValue: T) {
      const index = next();
      if (slots[index]?.kind !== "ref") slots[index] = { kind: "ref", value: { current: initialValue } };
      return slots[index].value as { current: T };
    },
    useState<T>(initialValue: T | (() => T)) {
      const index = next();
      if (slots[index]?.kind !== "state") {
        slots[index] = { kind: "state", value: typeof initialValue === "function" ? (initialValue as () => T)() : initialValue };
      }
      const slot = slots[index];
      return [slot.value as T, (nextValue: T | ((value: T) => T)) => {
        slot.value = typeof nextValue === "function" ? (nextValue as (value: T) => T)(slot.value) : nextValue;
      }] as const;
    },
    useMemo: memo,
    useCallback<T extends (...args: any[]) => any>(callback: T, deps: readonly unknown[]) {
      return memo(() => callback, deps);
    },
    useEffect(callback: () => void | (() => void), deps?: readonly unknown[]) {
      const index = next();
      const current = slots[index];
      const changed = current?.kind !== "effect" || !depsMatch(current.deps, deps);
      slots[index] = { kind: "effect", callback, deps, pending: changed };
      if (changed) pendingEffects.add(index);
    },
    getSlots: () => slots,
    getPendingEffects: () => pendingEffects,
  };
});

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useRef: hookHarness.useRef,
    useState: hookHarness.useState,
    useMemo: hookHarness.useMemo,
    useCallback: hookHarness.useCallback,
    useEffect: hookHarness.useEffect,
  };
});

import VideoPlayer from "./VideoPlayer";

type VideoNode = { type: string; props: Record<string, any> };

function findVideo(node: any): VideoNode | null {
  if (!node || typeof node !== "object") return null;
  if (node.type === "video") return node as VideoNode;
  const children = node.props?.children;
  for (const child of Array.isArray(children) ? children : [children]) {
    const match = findVideo(child);
    if (match) return match;
  }
  return null;
}

function sourceResetEffect(source: string) {
  return hookHarness.getSlots().find((slot) =>
    slot?.kind === "effect" && slot.deps?.[0] === source && Array.isArray(slot.deps?.[1]) && slot.deps.length === 3,
  );
}

function makeVideoElement() {
  return {
    paused: true,
    currentTime: 0,
    duration: 120,
    volume: 1,
    muted: false,
    playbackRate: 1,
    videoWidth: 1280,
    videoHeight: 720,
    pause: vi.fn(function (this: { paused: boolean }) { this.paused = true; }),
    play: vi.fn(async function (this: { paused: boolean }) { this.paused = false; }),
    querySelectorAll: () => [],
  };
}

afterEach(() => {
  hookHarness.reset();
  vi.unstubAllGlobals();
});

describe("VideoPlayer saved progress updates", () => {
  it("keeps playback running and resumes a newly keyed lesson at its saved position", () => {
    vi.stubGlobal("window", { setTimeout: vi.fn(() => 1), clearTimeout: vi.fn() });
    const onProgress = vi.fn();
    const sourceA = "https://cdn.example.test/lesson-a.mp4";
    const sourceB = "https://cdn.example.test/lesson-b.mp4";
    const requiredProps = {
      title: "Lesson A",
      onProgress,
      onDurationChange: vi.fn(),
      onEnded: vi.fn(),
    };

    hookHarness.beginRender();
    const firstTree = VideoPlayer({ ...requiredProps, src: sourceA, startAt: 12 });
    const firstVideoNode = findVideo(firstTree);
    expect(firstVideoNode).not.toBeNull();
    const firstVideo = makeVideoElement();
    firstVideoNode!.props.ref.current = firstVideo;
    const initialResetEffect = sourceResetEffect(sourceA);
    expect(initialResetEffect).toBeDefined();
    initialResetEffect?.callback?.();

    firstVideo.paused = false;
    firstVideo.currentTime = 27;
    firstVideoNode!.props.onPlay({ currentTarget: firstVideo });

    hookHarness.beginRender();
    VideoPlayer({ ...requiredProps, src: sourceA, startAt: 27 });
    const progressUpdateReset = sourceResetEffect(sourceA);
    expect(progressUpdateReset).toBeDefined();
    expect(progressUpdateReset?.pending).toBe(false);
    expect(hookHarness.getPendingEffects().has(hookHarness.getSlots().indexOf(progressUpdateReset!))).toBe(false);
    expect(firstVideo.paused).toBe(false);
    expect(firstVideo.currentTime).toBe(27);

    // App.tsx keys VideoPlayer by lesson id. A new key creates fresh player state,
    // and loaded metadata applies that lesson's saved resume position.
    hookHarness.reset();
    hookHarness.beginRender();
    const nextTree = VideoPlayer({
      ...requiredProps,
      title: "Lesson B",
      src: sourceB,
      startAt: 46,
    });
    const nextVideoNode = findVideo(nextTree);
    expect(nextVideoNode).not.toBeNull();
    const nextVideo = makeVideoElement();
    nextVideoNode!.props.ref.current = nextVideo;
    const nextLessonResetEffect = sourceResetEffect(sourceB);
    expect(nextLessonResetEffect).toBeDefined();
    nextLessonResetEffect?.callback?.();
    nextVideoNode!.props.onLoadedMetadata({ currentTarget: nextVideo });

    expect(nextVideo.currentTime).toBe(46);
  });
});
