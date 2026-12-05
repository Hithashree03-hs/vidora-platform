import { describe, expect, it } from "vitest";
import {
  applyThemePreferenceToDocument,
  getInitialThemePreference,
  getMillisecondsUntilNextISTThemeChange,
  isISTLightHours,
  normalizeThemePreference,
  readThemePreference,
  resolveDarkMode,
  saveAccountThemePreference,
  saveThemePreference,
  THEME_PREFERENCE_KEY,
  type ThemePreference,
} from "./themePreference";

describe("Task 2 Phase 1: IST Automatic Theme Personalization Test Suite", () => {
  // =========================================================================
  // 1. Exact IST Boundaries
  // =========================================================================
  describe("1. Exact IST Schedule Boundaries (05:00 to 11:59:59 Light, 12:00 to 04:59:59 Dark)", () => {
    it("04:59:00 AM and 04:59:59 AM IST resolve to DARK", () => {
      // 04:59:00 IST = 23:29:00 UTC previous day
      const minuteBoundary = new Date("2026-11-08T23:29:00.000Z");
      expect(isISTLightHours(minuteBoundary)).toBe(false);
      expect(resolveDarkMode("AUTO", minuteBoundary)).toBe(true);

      // 04:59:59 IST = 23:29:59 UTC previous day
      const secondBoundary = new Date("2026-11-08T23:29:59.000Z");
      expect(isISTLightHours(secondBoundary)).toBe(false);
      expect(resolveDarkMode("AUTO", secondBoundary)).toBe(true); // Dark mode = true
    });

    it("05:00:00 AM IST resolves to LIGHT", () => {
      // 05:00:00 IST = 23:30:00 UTC previous day
      const date = new Date("2026-11-08T23:30:00.000Z");
      expect(isISTLightHours(date)).toBe(true);
      expect(resolveDarkMode("AUTO", date)).toBe(false); // Light mode = false
    });

    it("11:59:00 AM and 11:59:59 AM IST resolve to LIGHT", () => {
      // 11:59:00 IST = 06:29:00 UTC
      const minuteBoundary = new Date("2026-11-09T06:29:00.000Z");
      expect(isISTLightHours(minuteBoundary)).toBe(true);
      expect(resolveDarkMode("AUTO", minuteBoundary)).toBe(false);

      // 11:59:59 IST = 06:29:59 UTC
      const secondBoundary = new Date("2026-11-09T06:29:59.000Z");
      expect(isISTLightHours(secondBoundary)).toBe(true);
      expect(resolveDarkMode("AUTO", secondBoundary)).toBe(false); // Light mode = false
    });

    it("12:00:00 PM and 12:01:00 PM IST resolve to DARK", () => {
      // 12:00:00 IST = 06:30:00 UTC
      const boundary = new Date("2026-11-09T06:30:00.000Z");
      expect(isISTLightHours(boundary)).toBe(false);
      expect(resolveDarkMode("AUTO", boundary)).toBe(true); // Dark mode = true

      // 12:01:00 IST = 06:31:00 UTC
      const afterBoundary = new Date("2026-11-09T06:31:00.000Z");
      expect(isISTLightHours(afterBoundary)).toBe(false);
      expect(resolveDarkMode("AUTO", afterBoundary)).toBe(true);
    });

    it("Midnight (00:00:00 IST) resolves to DARK", () => {
      // 00:00:00 IST = 18:30:00 UTC previous day
      const date = new Date("2026-11-08T18:30:00.000Z");
      expect(isISTLightHours(date)).toBe(false);
      expect(resolveDarkMode("AUTO", date)).toBe(true);
    });

    it("Mid-morning (09:30:00 IST) resolves to LIGHT", () => {
      // 09:30:00 IST = 04:00:00 UTC
      const date = new Date("2026-11-09T04:00:00.000Z");
      expect(isISTLightHours(date)).toBe(true);
      expect(resolveDarkMode("AUTO", date)).toBe(false);
    });
  });

  // =========================================================================
  // 2. Manual Overrides & AUTO Restoration
  // =========================================================================
  describe("2. Manual Overrides & AUTO Restoration", () => {
    it("Manual LIGHT always resolves to false regardless of time", () => {
      const nightDate = new Date("2026-11-08T18:30:00.000Z"); // Midnight IST
      const dayDate = new Date("2026-11-09T04:00:00.000Z"); // Morning IST

      expect(resolveDarkMode("LIGHT", nightDate)).toBe(false);
      expect(resolveDarkMode("LIGHT", dayDate)).toBe(false);
    });

    it("Manual DARK always resolves to true regardless of time", () => {
      const nightDate = new Date("2026-11-08T18:30:00.000Z"); // Midnight IST
      const dayDate = new Date("2026-11-09T04:00:00.000Z"); // Morning IST

      expect(resolveDarkMode("DARK", nightDate)).toBe(true);
      expect(resolveDarkMode("DARK", dayDate)).toBe(true);
    });

    it("Restoring AUTO immediately reapplies the correct IST theme", () => {
      const morningDate = new Date("2026-11-09T04:00:00.000Z"); // 09:30 IST

      let currentPref: ThemePreference = "DARK"; // User manual override
      expect(resolveDarkMode(currentPref, morningDate)).toBe(true);

      // User restores AUTO
      currentPref = "AUTO";
      expect(resolveDarkMode(currentPref, morningDate)).toBe(false); // Immediately Light
    });
  });

  // =========================================================================
  // 3. Independence from Local Browser Timezone
  // =========================================================================
  describe("3. Local Browser Timezone Independence", () => {
    it("stays independent of local browser timezone and DST transitions", () => {
      const originalTz = process.env.TZ;
      try {
        // Simulate US DST fall-back day (2026-11-01): 01:30 EDT -> EST, yet IST is strictly UTC+05:30
        process.env.TZ = "America/New_York";
        expect(isISTLightHours(new Date("2026-11-01T00:00:00.000Z"))).toBe(true); // 05:30 IST
        expect(isISTLightHours(new Date("2026-11-01T06:29:59.000Z"))).toBe(true); // 11:59:59 IST
        expect(isISTLightHours(new Date("2026-11-01T06:30:00.000Z"))).toBe(false); // 12:00:00 IST

        // Simulate US DST spring-forward day (2026-03-08)
        expect(isISTLightHours(new Date("2026-03-08T23:29:59.000Z"))).toBe(false); // 04:59:59 IST on Mar 9
        expect(isISTLightHours(new Date("2026-03-08T23:30:00.000Z"))).toBe(true); // 05:00:00 IST on Mar 9

        // Simulated European BST timezone
        process.env.TZ = "Europe/London";
        expect(resolveDarkMode("AUTO", new Date("2026-07-01T04:00:00.000Z"))).toBe(false); // 09:30 IST
        expect(resolveDarkMode("AUTO", new Date("2026-07-01T06:31:00.000Z"))).toBe(true); // 12:01 IST
      } finally {
        if (originalTz === undefined) delete process.env.TZ;
        else process.env.TZ = originalTz;
      }
    });

    it("calculates identical IST mode across different global timestamps", () => {
      // At instant 2026-11-09T02:00:00Z:
      // IST is 07:30 AM (Light mode)
      // New York (EST, UTC-5) is 09:00 PM previous day
      // Tokyo (JST, UTC+9) is 11:00 AM
      // London (GMT, UTC+0) is 02:00 AM
      const globalInstant = new Date("2026-11-09T02:00:00.000Z");

      expect(isISTLightHours(globalInstant)).toBe(true);
      expect(resolveDarkMode("AUTO", globalInstant)).toBe(false);

      // At instant 2026-11-09T14:00:00Z:
      // IST is 07:30 PM (Dark mode)
      const eveningInstant = new Date("2026-11-09T14:00:00.000Z");
      expect(isISTLightHours(eveningInstant)).toBe(false);
      expect(resolveDarkMode("AUTO", eveningInstant)).toBe(true);
    });
  });

  // =========================================================================
  // 4. Automatic Transition Without Reload (Timer Boundary Calculation)
  // =========================================================================
  describe("4. Schedule Watcher: Milliseconds Until Next IST Transition", () => {
    it("calculates exact countdown when approaching 05:00 AM IST", () => {
      // 10 seconds before 05:00:00 IST: 04:59:50 IST = 23:29:50 UTC
      const date = new Date("2026-11-08T23:29:50.000Z");
      const ms = getMillisecondsUntilNextISTThemeChange(date);

      // Should be approximately 10,000 ms (+ 50ms safety buffer)
      expect(ms).toBeGreaterThanOrEqual(10000);
      expect(ms).toBeLessThanOrEqual(10100);
    });

    it("calculates exact countdown when approaching 12:00 PM IST", () => {
      // 15 seconds before 12:00:00 IST: 11:59:45 IST = 06:29:45 UTC
      const date = new Date("2026-11-09T06:29:45.000Z");
      const ms = getMillisecondsUntilNextISTThemeChange(date);

      // Should be approximately 15,000 ms (+ 50ms safety buffer)
      expect(ms).toBeGreaterThanOrEqual(15000);
      expect(ms).toBeLessThanOrEqual(15100);
    });

    it("schedules for 12:00 PM IST when starting at 05:00 AM IST", () => {
      // At 05:00:00 IST, next transition is 12:00:00 IST (7 hours = 25,200,000 ms)
      const date = new Date("2026-11-08T23:30:00.000Z");
      const ms = getMillisecondsUntilNextISTThemeChange(date);

      expect(ms).toBeGreaterThanOrEqual(25200000);
      expect(ms).toBeLessThanOrEqual(25200100);
    });

    it("schedules for 05:00 AM IST tomorrow when starting at 12:00 PM IST", () => {
      // At 12:00:00 IST, next transition is 05:00:00 IST tomorrow (17 hours = 61,200,000 ms)
      const date = new Date("2026-11-09T06:30:00.000Z");
      const ms = getMillisecondsUntilNextISTThemeChange(date);

      expect(ms).toBeGreaterThanOrEqual(61200000);
      expect(ms).toBeLessThanOrEqual(61200100);
    });

    it("automatically transitions theme on scheduled timeout at 05:00 IST and 12:00 IST without page reload", () => {
      const documentRoot = { documentElement: { dataset: { theme: "dark" } } } as unknown as Pick<Document, "documentElement">;

      // Step 1: Start at 04:59:55 IST (dark), schedule exact transition -> lands inside Light window (>= 05:00:00 IST)
      const preDawn = new Date("2026-11-08T23:29:55.000Z");
      applyThemePreferenceToDocument(documentRoot, "AUTO", preDawn);
      expect(documentRoot.documentElement.dataset.theme).toBe("dark");
      const waitMorningMs = getMillisecondsUntilNextISTThemeChange(preDawn);
      const afterDawn = new Date(preDawn.getTime() + waitMorningMs);
      applyThemePreferenceToDocument(documentRoot, "AUTO", afterDawn);
      expect(documentRoot.documentElement.dataset.theme).toBe("light");

      // Step 2: Start at 11:59:55 IST (light), schedule exact transition -> lands inside Dark window (>= 12:00:00 IST)
      const preNoon = new Date("2026-11-09T06:29:55.000Z");
      applyThemePreferenceToDocument(documentRoot, "AUTO", preNoon);
      expect(documentRoot.documentElement.dataset.theme).toBe("light");
      const waitNoonMs = getMillisecondsUntilNextISTThemeChange(preNoon);
      const afterNoon = new Date(preNoon.getTime() + waitNoonMs);
      applyThemePreferenceToDocument(documentRoot, "AUTO", afterNoon);
      expect(documentRoot.documentElement.dataset.theme).toBe("dark");
    });
  });

  // =========================================================================
  // 5. Theme Persistence Across Sessions & Reloads
  // =========================================================================
  describe("5. Theme Persistence Across Sessions & Invalid Value Handling", () => {
    it("persists AUTO, LIGHT, DARK into storage", () => {
      const store = new Map<string, string>();
      const storage = {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
      };

      saveThemePreference(storage, "LIGHT");
      expect(readThemePreference(storage)).toBe("LIGHT");

      saveThemePreference(storage, "DARK");
      expect(readThemePreference(storage)).toBe("DARK");

      saveThemePreference(storage, "AUTO");
      expect(readThemePreference(storage)).toBe("AUTO");
    });

    it("saves Automatic → Light → Dark to the account and keeps the latest value for refresh", async () => {
      const storedValues = new Map<string, string>();
      const storage = {
        getItem: (key: string) => storedValues.get(key) ?? null,
        setItem: (key: string, value: string) => storedValues.set(key, value),
      };
      const accountUpdates: string[] = [];
      const request = async (_path: string, _token: string, options?: RequestInit) => {
        const payload = JSON.parse(String(options?.body)) as { theme: ThemePreference };
        accountUpdates.push(payload.theme);
        return { data: { preference: payload.theme } };
      };

      for (const preference of ["AUTO", "LIGHT", "DARK"] as const) {
        const saved = await saveAccountThemePreference(request, "session-token", preference);
        saveThemePreference(storage, saved);
        expect(readThemePreference(storage)).toBe(preference);
      }

      expect(accountUpdates).toEqual(["AUTO", "LIGHT", "DARK"]);
      // A fresh app load reads the latest durable browser snapshot until the account request resolves.
      expect(readThemePreference(storage)).toBe("DARK");
    });

    it("applies manual preferences to the global document theme immediately", () => {
      const documentRoot = { documentElement: { dataset: { theme: "dark" } } } as unknown as Pick<Document, "documentElement">;

      expect(applyThemePreferenceToDocument(documentRoot, "LIGHT", new Date("2026-11-09T18:30:00.000Z"))).toBe(false);
      expect(documentRoot.documentElement.dataset.theme).toBe("light");
      expect(applyThemePreferenceToDocument(documentRoot, "DARK", new Date("2026-11-09T04:00:00.000Z"))).toBe(true);
      expect(documentRoot.documentElement.dataset.theme).toBe("dark");
    });

    it("rehydrates an authenticated account preference before a stale local cache after refresh", () => {
      const storage = { getItem: () => "DARK" };
      const authState = JSON.stringify({ token: "active-session", themePreference: "LIGHT", theme: "LIGHT" });

      expect(getInitialThemePreference(storage, authState)).toBe("LIGHT");
      expect(getInitialThemePreference(storage, null)).toBe("DARK");
    });

    it("safely handles invalid, corrupted, or unsupported stored preferences", () => {
      const store = new Map<string, string>();
      const storage = {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
      };

      store.set(THEME_PREFERENCE_KEY, "solarized");
      expect(readThemePreference(storage)).toBeNull();

      store.set(THEME_PREFERENCE_KEY, "");
      expect(readThemePreference(storage)).toBeNull();

      expect(normalizeThemePreference("LIGHT")).toBe("LIGHT");
      expect(normalizeThemePreference("DARK")).toBe("DARK");
      expect(normalizeThemePreference("AUTO")).toBe("AUTO");
      expect(normalizeThemePreference("UNKNOWN")).toBeNull();
      expect(normalizeThemePreference(null)).toBeNull();
      expect(normalizeThemePreference(undefined)).toBeNull();
    });
  });
});
