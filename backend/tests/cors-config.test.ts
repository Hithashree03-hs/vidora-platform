import { describe, expect, it } from "vitest";
import { resolveCorsOrigins } from "../src/config/cors.js";

describe("CORS origin configuration", () => {
  it("keeps local frontend origins available outside production", () => {
    expect(resolveCorsOrigins("http://localhost:5173", "development")).toEqual([
      "http://localhost:5173",
      "http://localhost:5174",
    ]);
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
