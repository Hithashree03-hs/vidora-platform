import { describe, expect, it } from "vitest";
import { readThemePreference, resolveDarkMode, saveThemePreference, THEME_PREFERENCE_KEY } from "./themePreference";

describe("theme preference", () => {
  it("resolves light, dark, and system preferences", () => {
    expect(resolveDarkMode("LIGHT", true)).toBe(false);
    expect(resolveDarkMode("DARK", false)).toBe(true);
    expect(resolveDarkMode("AUTO", true)).toBe(true);
    expect(resolveDarkMode("AUTO", false)).toBe(false);
  });

  it("persists valid preferences across app reloads and ignores invalid stored values", () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    };

    saveThemePreference(storage, "AUTO");
    expect(values.get(THEME_PREFERENCE_KEY)).toBe("AUTO");
    expect(readThemePreference(storage)).toBe("AUTO");
    values.set(THEME_PREFERENCE_KEY, "sepia");
    expect(readThemePreference(storage)).toBeNull();
  });
});
