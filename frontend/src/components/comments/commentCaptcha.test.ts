import { afterEach, describe, expect, it, vi } from "vitest";
import { loadTurnstileWidget, type TurnstileApi } from "./commentCaptcha";

type ScriptListener = (event: Event) => void;

function makeScript() {
  const listeners = new Map<string, Set<ScriptListener>>();
  return {
    src: "",
    async: false,
    dataset: {} as DOMStringMap,
    addEventListener(type: string, listener: EventListenerOrEventListenerObject) {
      const callback = typeof listener === "function"
        ? listener as ScriptListener
        : (event: Event) => listener.handleEvent(event);
      const callbacks = listeners.get(type) ?? new Set<ScriptListener>();
      callbacks.add(callback);
      listeners.set(type, callbacks);
    },
    removeEventListener(type: string, listener: EventListenerOrEventListenerObject) {
      const callback = typeof listener === "function"
        ? listener as ScriptListener
        : (event: Event) => listener.handleEvent(event);
      listeners.get(type)?.delete(callback);
    },
    dispatch(type: "load" | "error") {
      for (const listener of [...(listeners.get(type) ?? [])]) listener(new Event(type));
    },
    listenerCount(type: string) { return listeners.get(type)?.size ?? 0; },
  } as unknown as HTMLScriptElement & { dispatch: (type: "load" | "error") => void; listenerCount: (type: string) => number };
}

function makeEnvironment(existingScript: HTMLScriptElement | null) {
  const appended: HTMLScriptElement[] = [];
  const createdScript = makeScript();
  const browserDocument = {
    querySelector: vi.fn(() => existingScript),
    createElement: vi.fn(() => createdScript),
    head: { appendChild: vi.fn((script: HTMLScriptElement) => appended.push(script)) },
  } as unknown as Document;
  const browserWindow = { turnstile: undefined } as unknown as Window;
  return { browserDocument, browserWindow, appended, createdScript };
}

describe("Turnstile comment challenge loading", () => {
  afterEach(() => vi.useRealTimers());

  it("joins an existing loading script and mounts when its load event fires", () => {
    const script = makeScript();
    const { browserDocument, browserWindow, appended } = makeEnvironment(script);
    const onToken = vi.fn();
    const onExpired = vi.fn();
    const onWidget = vi.fn();
    const onUnavailable = vi.fn();
    const render = vi.fn((_element: HTMLElement, options: Parameters<TurnstileApi["render"]>[1]) => {
      options.callback("turnstile-token");
      options["expired-callback"]?.();
      return "widget-1";
    });
    const remove = vi.fn();

    const cleanup = loadTurnstileWidget({
      browserWindow,
      browserDocument,
      container: {} as HTMLElement,
      siteKey: "test-site-key",
      onToken,
      onExpired,
      onWidget,
      onUnavailable,
    });

    expect(browserDocument.querySelector).toHaveBeenCalledWith('script[data-turnstile="true"]');
    expect(appended).toHaveLength(0);
    expect(render).not.toHaveBeenCalled();
    expect(script.listenerCount("load")).toBe(1);
    browserWindow.turnstile = { render, remove, reset: vi.fn() };
    script.dispatch("load");
    expect(render).toHaveBeenCalledOnce();
    expect(onToken).toHaveBeenCalledWith("turnstile-token");
    expect(onExpired).toHaveBeenCalledOnce();
    expect(onWidget).toHaveBeenCalledWith("widget-1");
    expect(onUnavailable).not.toHaveBeenCalled();

    cleanup();
    expect(remove).toHaveBeenCalledWith("widget-1");
    expect(onWidget).toHaveBeenLastCalledWith(null);
  });

  it("creates the shared script once when no script exists yet", () => {
    const { browserDocument, browserWindow, appended, createdScript } = makeEnvironment(null);
    const onWidget = vi.fn();
    const render = vi.fn(() => "widget-new");
    const cleanup = loadTurnstileWidget({
      browserWindow,
      browserDocument,
      container: {} as HTMLElement,
      siteKey: "test-site-key",
      onToken: vi.fn(),
      onExpired: vi.fn(),
      onWidget,
      onUnavailable: vi.fn(),
    });

    expect(browserDocument.createElement).toHaveBeenCalledWith("script");
    expect(appended).toEqual([createdScript]);
    expect(createdScript.async).toBe(true);
    expect(createdScript.dataset.turnstile).toBe("true");
    browserWindow.turnstile = { render, remove: vi.fn(), reset: vi.fn() };
    createdScript.dispatch("load");
    expect(render).toHaveBeenCalledOnce();
    expect(onWidget).toHaveBeenCalledWith("widget-new");
    cleanup();
  });

  it("falls back when the script errors or does not finish loading", () => {
    const errorScript = makeScript();
    const errorEnvironment = makeEnvironment(errorScript);
    const onErrorFallback = vi.fn();
    const cleanupError = loadTurnstileWidget({
      ...errorEnvironment,
      container: {} as HTMLElement,
      siteKey: "test-site-key",
      onToken: vi.fn(),
      onExpired: vi.fn(),
      onWidget: vi.fn(),
      onUnavailable: onErrorFallback,
    });
    errorScript.dispatch("error");
    expect(onErrorFallback).toHaveBeenCalledOnce();
    cleanupError();

    vi.useFakeTimers();
    const stalledScript = makeScript();
    const stalledEnvironment = makeEnvironment(stalledScript);
    const onTimeoutFallback = vi.fn();
    const cleanupTimeout = loadTurnstileWidget({
      ...stalledEnvironment,
      container: {} as HTMLElement,
      siteKey: "test-site-key",
      onToken: vi.fn(),
      onExpired: vi.fn(),
      onWidget: vi.fn(),
      onUnavailable: onTimeoutFallback,
    });
    vi.advanceTimersByTime(8000);
    expect(onTimeoutFallback).toHaveBeenCalledOnce();
    cleanupTimeout();
  });
});
