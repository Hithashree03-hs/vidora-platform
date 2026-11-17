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

export function getInitialThemePreference(
  storage: Pick<Storage, "getItem">,
  serializedAuth: string | null,
): ThemePreference {
  let accountPreference: ThemePreference | null = null;
  try {
    const authState = serializedAuth
      ? JSON.parse(serializedAuth) as { token?: unknown; themePreference?: unknown; theme?: unknown }
      : null;
    if (typeof authState?.token === "string" && authState.token) {
      accountPreference = normalizeThemePreference(authState.themePreference) ?? normalizeThemePreference(authState.theme);
    }
  } catch {
    // Ignore malformed authentication state and fall back to the local preference.
  }
  return accountPreference ?? readThemePreference(storage) ?? "AUTO";
}

export function saveThemePreference(storage: Pick<Storage, "setItem">, preference: ThemePreference): void {
  try {
    storage.setItem(THEME_PREFERENCE_KEY, preference);
  } catch {
    // The backend remains the durable preference store for authenticated users.
  }
}

export type ThemePreferenceRequest = (path: string, token: string, options?: RequestInit) => Promise<unknown>;

export async function saveAccountThemePreference(
  request: ThemePreferenceRequest,
  token: string,
  preference: ThemePreference,
): Promise<ThemePreference> {
  const result = await request("/security/theme", token, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ theme: preference }),
  }) as { data?: { preference?: unknown } };
  const savedPreference = normalizeThemePreference(result?.data?.preference);
  if (!savedPreference) throw new Error("The server returned an invalid theme preference.");
  return savedPreference;
}

export function applyThemePreferenceToDocument(
  documentRoot: Pick<Document, "documentElement">,
  preference: ThemePreference,
  date: Date = new Date(),
): boolean {
  const dark = resolveDarkMode(preference, date);
  documentRoot.documentElement.dataset.theme = dark ? "dark" : "light";
  return dark;
}

/**
 * Returns true if the given date falls into IST Light Mode:
 * 05:00:00 IST to 11:59:59 IST.
 * IST is fixed at UTC+5:30.
 */
export function isISTLightHours(date: Date = new Date()): boolean {
  // IST offset is UTC + 5 hours 30 minutes
  const istMillis = date.getTime() + (5 * 60 + 30) * 60 * 1000;
  const istDate = new Date(istMillis);
  const istHours = istDate.getUTCHours();
  return istHours >= 5 && istHours < 12;
}

/**
 * Calculates milliseconds from `date` until the next IST theme transition
 * (either 05:00:00 IST or 12:00:00 IST).
 */
export function getMillisecondsUntilNextISTThemeChange(date: Date = new Date()): number {
  const istOffsetMs = (5 * 60 + 30) * 60 * 1000;
  const istMillis = date.getTime() + istOffsetMs;
  const istDate = new Date(istMillis);

  const year = istDate.getUTCFullYear();
  const month = istDate.getUTCMonth();
  const day = istDate.getUTCDate();
  const hours = istDate.getUTCHours();

  let targetIstMillis: number;
  if (hours >= 5 && hours < 12) {
    // Next boundary is today at 12:00:00 IST
    targetIstMillis = Date.UTC(year, month, day, 12, 0, 0, 0);
  } else if (hours < 5) {
    // Next boundary is today at 05:00:00 IST
    targetIstMillis = Date.UTC(year, month, day, 5, 0, 0, 0);
  } else {
    // Next boundary is tomorrow at 05:00:00 IST
    targetIstMillis = Date.UTC(year, month, day + 1, 5, 0, 0, 0);
  }

  const diff = targetIstMillis - istMillis;
  return Math.max(500, diff + 50); // slight buffer to ensure crossing the boundary
}

/**
 * Resolves whether dark mode is active:
 * - "DARK" -> true (Dark mode)
 * - "LIGHT" -> false (Light mode)
 * - "AUTO" -> follows the IST schedule (05:00 to 11:59 IST is Light/false, else Dark/true)
 */
export function resolveDarkMode(
  preference: ThemePreference,
  dateOrFallback?: Date | boolean | { date?: Date },
): boolean {
  if (preference === "DARK") return true;
  if (preference === "LIGHT") return false;

  let date: Date;
  if (dateOrFallback instanceof Date) {
    date = dateOrFallback;
  } else if (typeof dateOrFallback === "object" && dateOrFallback?.date instanceof Date) {
    date = dateOrFallback.date;
  } else {
    date = new Date();
  }

  // In AUTO mode, 05:00:00 - 11:59:59 IST is Light mode (dark = false).
  // 12:00:00 - 04:59:59 IST is Dark mode (dark = true).
  return !isISTLightHours(date);
}
