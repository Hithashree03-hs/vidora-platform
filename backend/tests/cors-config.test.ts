import { describe, expect, it } from "vitest";
import { isCorsOriginAllowed, resolveCorsOrigins } from "../src/config/cors.js";

describe("CORS origin configuration", () => {
  it("keeps local frontend origins available outside production", () => {
    expect(resolveCorsOrigins("http://localhost:5173", "development")).toEqual([
      "http://localhost:5173",
      "http://localhost:5174",
    ]);
  });

  it("supports comma-separated development origins and additional FRONTEND_URLS without duplicating entries", () => {
    expect(
      resolveCorsOrigins(
        "http://localhost:5173, https://local-host.trycloudflare.com/",
        "development",
        "https://backup-tunnel.ngrok-free.app/",
      ),
    ).toEqual([
      "http://localhost:5173",
      "https://local-host.trycloudflare.com",
      "https://backup-tunnel.ngrok-free.app",
      "http://localhost:5174",
    ]);
  });

  it("allows loopback IPv4/IPv6 origins in development while keeping production origins strict", () => {
    const devOrigins = resolveCorsOrigins("http://localhost:5173", "development");
    expect(isCorsOriginAllowed("http://127.0.0.1:5173", devOrigins, "development")).toBe(true);
    expect(isCorsOriginAllowed("http://[::1]:5173", devOrigins, "development")).toBe(true);
    expect(isCorsOriginAllowed("https://unknown.example", devOrigins, "development")).toBe(false);

    const prodOrigins = resolveCorsOrigins("https://learn.vidora.example/", "production");
    expect(isCorsOriginAllowed("https://learn.vidora.example", prodOrigins, "production")).toBe(true);
    expect(isCorsOriginAllowed("http://127.0.0.1:5173", prodOrigins, "production")).toBe(false);
    expect(isCorsOriginAllowed("https://other.example", prodOrigins, "production")).toBe(false);
  });

  it("allows only the configured public HTTPS frontend origin in production", () => {
    expect(resolveCorsOrigins("https://learn.vidora.example/", "production")).toEqual([
      "https://learn.vidora.example",
    ]);
  });

  it.each([
    [undefined, "production"],
    ["http://learn.vidora.example", "production"],
    ["http://localhost:5173", "production"],
    ["https://learn.vidora.example/app", "production"],
    ["https://user:password@learn.vidora.example", "production"],
  ])("rejects unsafe production frontend origins: %s", (frontendUrl, nodeEnv) => {
    expect(() => resolveCorsOrigins(frontendUrl, nodeEnv)).toThrow(/FRONTEND_URL/u);
  });
});
