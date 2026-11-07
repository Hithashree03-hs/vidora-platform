export type ThemePreference = "AUTO" | "LIGHT" | "DARK";

export const THEME_PREFERENCE_KEY = "vidora-theme-preference";

export function normalizeThemePreference(value: unknown): ThemePreference | null {
  return value === "AUTO" || value === "LIGHT" || value === "DARK" ? value : null;
}

export function readThemePreference(storage: Pick<Storage, "getItem">): ThemePreference | null {
  try {
    return normalizeThemePreference(storage.getItem(THEME_PREFERENCE_KEY));
  } catch {
    return null;
  }
}

export function saveThemePreference(storage: Pick<Storage, "setItem">, preference: ThemePreference): void {
  try {
    storage.setItem(THEME_PREFERENCE_KEY, preference);
  } catch {
    // The backend remains the durable preference store for authenticated users.
  }
}

export function resolveDarkMode(preference: ThemePreference, systemPrefersDark: boolean): boolean {
  return preference === "DARK" || (preference === "AUTO" && systemPrefersDark);
}
