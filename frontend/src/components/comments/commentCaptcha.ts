export interface TurnstileApi {
  render: (
    element: HTMLElement,
    options: { sitekey: string; callback: (token: string) => void; "expired-callback"?: () => void },
  ) => string;
  remove: (widgetId: string) => void;
  reset: (widgetId: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

interface LoadTurnstileOptions {
  browserWindow: Window;
  browserDocument: Document;
  container: HTMLElement;
  siteKey: string;
  onToken: (token: string) => void;
  onExpired: () => void;
  onWidget: (widgetId: string | null) => void;
  onUnavailable: () => void;
  timeoutMs?: number;
}

/**
 * Loads or joins the shared Turnstile script and mounts its widget. Existing
 * script tags may still be loading, so both paths listen for load and error.
 * A stalled or blocked external script falls back to the server-backed check.
 */
export function loadTurnstileWidget({
  browserWindow,
  browserDocument,
  container,
  siteKey,
  onToken,
  onExpired,
  onWidget,
  onUnavailable,
  timeoutMs = 8000,
}: LoadTurnstileOptions): () => void {
  let disposed = false;
  let settled = false;
  let widgetId: string | null = null;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let script: HTMLScriptElement | null = null;

  const removeLoadHandlers = () => {
    if (timeout !== undefined) clearTimeout(timeout);
    timeout = undefined;
    script?.removeEventListener("load", handleLoad);
    script?.removeEventListener("error", handleError);
  };

  const useFallback = () => {
    if (disposed || settled) return;
    settled = true;
    removeLoadHandlers();
    onWidget(null);
    onUnavailable();
  };

  const mount = (): boolean => {
    const turnstile = browserWindow.turnstile;
    if (!turnstile || disposed || settled) return false;
    try {
      widgetId = turnstile.render(container, {
        sitekey: siteKey,
        callback: (token) => { if (!disposed) onToken(token); },
        "expired-callback": () => { if (!disposed) onExpired(); },
      });
      settled = true;
      onWidget(widgetId);
      removeLoadHandlers();
      return true;
    } catch {
      useFallback();
      return false;
    }
  };

  function handleLoad() {
    if (!mount()) useFallback();
  }

  function handleError() {
    useFallback();
  }

  if (!mount()) {
    if (!settled) {
      script = browserDocument.querySelector<HTMLScriptElement>('script[data-turnstile="true"]');
      const shouldAppend = !script;
      if (!script) {
        script = browserDocument.createElement("script");
        script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
        script.async = true;
        script.dataset.turnstile = "true";
      }
      script.addEventListener("load", handleLoad, { once: true });
      script.addEventListener("error", handleError, { once: true });
      timeout = setTimeout(useFallback, timeoutMs);
      if (shouldAppend) {
        try {
          browserDocument.head.appendChild(script);
        } catch {
          useFallback();
        }
      }
    }
  }

  return () => {
    if (disposed) return;
    disposed = true;
    removeLoadHandlers();
    if (widgetId && browserWindow.turnstile) {
      try { browserWindow.turnstile.remove(widgetId); } catch { /* widget may already have been removed */ }
    }
    widgetId = null;
    onWidget(null);
  };
}
