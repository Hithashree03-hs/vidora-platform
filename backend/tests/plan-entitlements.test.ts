import { afterEach, describe, expect, it } from "vitest";
import { getPlanEntitlements, isQualityAllowedForPlan } from "../src/services/plan-entitlements.js";

const watchEnvKeys = [
  "DAILY_WATCH_MINUTES_FREE",
  "DAILY_WATCH_MINUTES_BRONZE",
  "DAILY_WATCH_MINUTES_SILVER",
  "DAILY_WATCH_MINUTES_GOLD",
];
const previousEnv = Object.fromEntries(watchEnvKeys.map((key) => [key, process.env[key]]));

afterEach(() => {
  for (const key of watchEnvKeys) {
    const previous = previousEnv[key];
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  }
});

describe("subscription plan entitlements", () => {
  it("provides progressive daily viewing and quality limits", () => {
    expect(getPlanEntitlements("FREE")).toMatchObject({ maxStreamingQuality: "480p", dailyWatchMinutes: 120, dailyWatchSeconds: 7200 });
    expect(getPlanEntitlements("BRONZE")).toMatchObject({ maxStreamingQuality: "720p", dailyWatchMinutes: 240 });
    expect(getPlanEntitlements("SILVER")).toMatchObject({ maxStreamingQuality: "1080p", dailyWatchMinutes: 480 });
    expect(getPlanEntitlements("GOLD")).toMatchObject({ maxStreamingQuality: "1080p", dailyWatchMinutes: null, dailyWatchSeconds: null });
  });

  it("allows auto quality and rejects explicit quality above the plan ceiling", () => {
    expect(isQualityAllowedForPlan("FREE", "auto")).toBe(true);
    expect(isQualityAllowedForPlan("FREE", "480p")).toBe(true);
    expect(isQualityAllowedForPlan("FREE", "720p")).toBe(false);
    expect(isQualityAllowedForPlan("BRONZE", "720p")).toBe(true);
    expect(isQualityAllowedForPlan("SILVER", "1080p")).toBe(true);
  });

  it("accepts environment-configured allowances and unlimited values", () => {
    process.env.DAILY_WATCH_MINUTES_FREE = "90";
    process.env.DAILY_WATCH_MINUTES_GOLD = "unlimited";
    expect(getPlanEntitlements("FREE").dailyWatchSeconds).toBe(5400);
    expect(getPlanEntitlements("GOLD").dailyWatchSeconds).toBeNull();
  });
});
