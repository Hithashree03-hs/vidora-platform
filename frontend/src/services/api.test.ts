import { describe, expect, it } from "vitest";
import { apiFetch, resolveApiBaseUrl, resolveApiToken, resolveApiWebSocketUrl } from "./api";

describe("API URL and WebSocket origin resolution", () => {
  it("defaults production API requests to the deployed backend when no Vite API URL is configured", () => {
    expect(resolveApiBaseUrl("", {
      isDev: false,
      origin: "https://vidora-platform-umber.vercel.app",
      hostname: "vidora-platform-umber.vercel.app",
    })).toBe("https://vidora-platform.onrender.com/api/v1");
  });

  it("routes local loopback dev API config through same-origin Vite proxy on HTTPS tunnels and 127.0.0.1", () => {
    expect(
      resolveApiBaseUrl("http://localhost:5000/api/v1", {
        isDev: true,
        origin: "https://vidora-dev.trycloudflare.com",
        hostname: "vidora-dev.trycloudflare.com",
      }),
    ).toBe("https://vidora-dev.trycloudflare.com/api/v1");

    expect(
      resolveApiBaseUrl("http://localhost:5000/api/v1", {
        isDev: true,
        origin: "http://127.0.0.1:5173",
        hostname: "127.0.0.1",
      }),
    ).toBe("http://127.0.0.1:5173/api/v1");

    expect(
      resolveApiBaseUrl("http://localhost:5000/api/v1", {
        isDev: true,
        origin: "http://localhost:5173",
        hostname: "localhost",
      }),
    ).toBe("http://localhost:5000/api/v1");
  });

  it("preserves explicit remote API origins and production configuration unchanged", () => {
    expect(
      resolveApiBaseUrl("https://api.vidora.example/api/v1/", {
        isDev: false,
        origin: "https://vidora.example",
        hostname: "vidora.example",
      }),
    ).toBe("https://api.vidora.example/api/v1");

    expect(
      resolveApiBaseUrl("https://backend-tunnel.trycloudflare.com/api/v1", {
        isDev: true,
        origin: "https://frontend-tunnel.trycloudflare.com",
        hostname: "frontend-tunnel.trycloudflare.com",
      }),
    ).toBe("https://backend-tunnel.trycloudflare.com/api/v1");
  });

  it("rejects insecure or loopback production API overrides and uses the deployed HTTPS API", () => {
    const productionRuntime = {
      isDev: false,
      origin: "https://vidora-platform-umber.vercel.app",
      hostname: "vidora-platform-umber.vercel.app",
    };
    for (const unsafeBase of [
      "http://localhost:5000/api/v1",
      "http://api.vidora.example/api/v1",
      "https://127.0.0.1/api/v1",
      "https://user:pass@api.vidora.example/api/v1",
      "not-a-url",
    ]) {
      expect(resolveApiBaseUrl(unsafeBase, productionRuntime)).toBe("https://vidora-platform.onrender.com/api/v1");
    }
  });

  it("resolves WebSocket origins matching HTTPS tunnels and HTTP localhost", () => {
    expect(
      resolveApiWebSocketUrl("/calls/ws?roomId=ROOM12", "https://vidora-dev.trycloudflare.com/api/v1"),
    ).toBe("wss://vidora-dev.trycloudflare.com/api/v1/calls/ws?roomId=ROOM12");

    expect(
      resolveApiWebSocketUrl("/calls/ws?roomId=ROOM12", "http://localhost:5000/api/v1"),
    ).toBe("ws://localhost:5000/api/v1/calls/ws?roomId=ROOM12");

    expect(
      resolveApiWebSocketUrl("/calls/ws?roomId=ROOM12", "/api/v1", "https://vidora-dev.trycloudflare.com"),
    ).toBe("wss://vidora-dev.trycloudflare.com/api/v1/calls/ws?roomId=ROOM12");
  });

  it("does not let a production localhost API override create a localhost WebSocket URL", () => {
    expect(
      resolveApiWebSocketUrl(
        "/calls/ws?roomId=ROOM12",
        "http://localhost:5000/api/v1",
        "https://vidora-platform-umber.vercel.app",
        false,
      ),
    ).toBe("wss://vidora-platform.onrender.com/api/v1/calls/ws?roomId=ROOM12");
  });
});

describe("API authentication token resolution", () => {
  it("uses the current session token used by the sign-in flow", () => {
    expect(resolveApiToken(undefined, JSON.stringify({ token: "session-token" }), null, null)).toBe("session-token");
  });

  it("prefers an explicitly supplied token and keeps legacy storage fallbacks", () => {
    expect(resolveApiToken("explicit-token", JSON.stringify({ token: "session-token" }), "legacy-token", null)).toBe("explicit-token");
    expect(resolveApiToken(undefined, null, "legacy-token", "legacy-auth-token")).toBe("legacy-token");
    expect(resolveApiToken(undefined, "invalid-json", null, "legacy-auth-token")).toBe("legacy-auth-token");
  });

  it("preserves the server's actionable message for a stale comment edit conflict", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => new Response(JSON.stringify({
      success: false,
      message: "Comment changed while you were editing. Reload and try again.",
    }), { status: 409, headers: { "Content-Type": "application/json" } });

    try {
      await expect(apiFetch("/comments/comment-1", "token", { method: "PATCH" }))
        .rejects.toThrow("Comment changed while you were editing. Reload and try again.");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
