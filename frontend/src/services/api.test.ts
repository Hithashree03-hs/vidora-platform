import { describe, expect, it } from "vitest";
import { apiFetch, resolveApiToken } from "./api";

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
