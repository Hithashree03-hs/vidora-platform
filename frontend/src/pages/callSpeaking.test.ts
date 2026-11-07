import { describe, expect, it, vi } from "vitest";
import { createAudioActivityMonitor, hasAudioActivity, type AudioActivityDependencies } from "./callSpeaking";

function makeMonitor() {
  const callbacks = new Map<number, FrameRequestCallback>();
  const listeners = new Map<string, Set<EventListener>>();
  let frameId = 0;
  let amplitude = 0.12;
  const track = {
    enabled: true,
    muted: false,
    readyState: "live",
    addEventListener: vi.fn((name: string, listener: EventListener) => {
      const group = listeners.get(name) ?? new Set<EventListener>(); group.add(listener); listeners.set(name, group);
    }),
    removeEventListener: vi.fn((name: string, listener: EventListener) => listeners.get(name)?.delete(listener)),
  };
  const analyser = {
    fftSize: 512,
    getFloatTimeDomainData: vi.fn((samples: Float32Array) => samples.fill(amplitude)),
    disconnect: vi.fn(),
  };
  const source = { connect: vi.fn(), disconnect: vi.fn() };
  const context = {
    createMediaStreamSource: vi.fn(() => source),
    createAnalyser: vi.fn(() => analyser),
    close: vi.fn().mockResolvedValue(undefined),
  };
  const dependencies: AudioActivityDependencies = {
    createAudioContext: () => context,
    requestFrame: (callback) => { frameId += 1; callbacks.set(frameId, callback); return frameId; },
    cancelFrame: vi.fn((id: number) => callbacks.delete(id)),
  };
  const onChange = vi.fn();
  const cleanup = createAudioActivityMonitor({ getAudioTracks: () => [track] } as unknown as MediaStream, onChange, dependencies);
  const tick = () => {
    const [id, callback] = [...callbacks.entries()][0] ?? [];
    if (callback) { callbacks.delete(id); callback(0); }
  };
  return { track, analyser, source, context, dependencies, onChange, cleanup, tick, setAmplitude: (value: number) => { amplitude = value; }, listeners, callbacks };
}

describe("call audio activity detection", () => {
  it("detects real audio energy and stops reporting activity when the microphone is muted", () => {
    const monitor = makeMonitor();
    monitor.tick();
    expect(monitor.onChange).toHaveBeenLastCalledWith(true);

    monitor.track.enabled = false;
    monitor.tick();
    expect(monitor.onChange).toHaveBeenLastCalledWith(false);
    expect(monitor.analyser.getFloatTimeDomainData).toHaveBeenCalledOnce();
  });

  it("does not mark silence as speaking and responds when a track ends", () => {
    const monitor = makeMonitor();
    monitor.setAmplitude(0);
    monitor.tick();
    expect(monitor.onChange).not.toHaveBeenCalledWith(true);

    monitor.setAmplitude(0.2);
    monitor.tick();
    expect(monitor.onChange).toHaveBeenLastCalledWith(true);
    monitor.track.readyState = "ended";
    for (const listener of monitor.listeners.get("ended") ?? []) listener(new Event("ended"));
    expect(monitor.onChange).toHaveBeenLastCalledWith(false);
  });

  it("cleans up animation, track listeners, audio nodes, and context", () => {
    const monitor = makeMonitor();
    monitor.tick();
    monitor.cleanup?.();

    expect(monitor.dependencies.cancelFrame).toHaveBeenCalledOnce();
    expect(monitor.track.removeEventListener).toHaveBeenCalledTimes(3);
    expect(monitor.source.disconnect).toHaveBeenCalledOnce();
    expect(monitor.analyser.disconnect).toHaveBeenCalledOnce();
    expect(monitor.context.close).toHaveBeenCalledOnce();
    expect(monitor.callbacks.size).toBe(0);
  });

  it("reports unavailable analysis support and treats missing microphones as silent", () => {
    const missingMicChange = vi.fn();
    const cleanupMissing = createAudioActivityMonitor({ getAudioTracks: () => [] } as unknown as MediaStream, missingMicChange, { createAudioContext: () => null });
    expect(cleanupMissing).toBeTypeOf("function");
    expect(missingMicChange).toHaveBeenCalledWith(false);

    const unsupported = createAudioActivityMonitor({ getAudioTracks: () => [{ enabled: true, muted: false, readyState: "live" }] } as unknown as MediaStream, vi.fn(), { createAudioContext: () => null });
    expect(unsupported).toBeNull();

    expect(hasAudioActivity(new Float32Array(), 0.01)).toBe(false);
    expect(hasAudioActivity(new Float32Array([0, 0, 0]), 0.01)).toBe(false);
  });
});
