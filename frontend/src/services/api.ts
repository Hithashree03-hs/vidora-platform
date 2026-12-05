import type { VideoQualityOption } from "../components/video/playbackControls";

const DEFAULT_DEVELOPMENT_API_BASE_URL = "http://localhost:5000/api/v1";
const DEFAULT_PRODUCTION_API_BASE_URL = "https://vidora-platform.onrender.com/api/v1";
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

function normalizeHost(hostname: string): string {
  return hostname.replace(/^\[|\]$/gu, "").toLowerCase();
}

function isLoopbackHost(hostname: string): boolean {
  const host = normalizeHost(hostname);
  return LOOPBACK_HOSTS.has(host) || host.endsWith(".localhost") || /^127(?:\.\d{1,3}){3}$/u.test(host);
}

function parseApiBaseUrl(value: string): URL | null {
  try {
    const parsed = new URL(value);
    if (
      !["http:", "https:"].includes(parsed.protocol) ||
      parsed.username.length > 0 || parsed.password.length > 0 || parsed.search.length > 0 || parsed.hash.length > 0
    ) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function resolveApiBaseUrl(
  configuredApiBaseUrl: string | undefined = import.meta.env.VITE_API_BASE_URL,
  runtime?: {
    isDev?: boolean;
    origin?: string;
    hostname?: string;
  },
): string {
  const configured = configuredApiBaseUrl?.trim();
  const isDev = runtime?.isDev ?? Boolean(import.meta.env.DEV);
  const runtimeOrigin = runtime?.origin
    ?? (typeof window !== "undefined" ? window.location.origin : undefined);
  const runtimeHostname = runtime?.hostname
    ?? (typeof window !== "undefined" ? window.location.hostname : undefined);

  if (configured?.startsWith("/")) {
    const trimmedPath = configured.replace(/\/+$/u, "");
    if (runtimeOrigin && runtimeOrigin !== "null") {
      const parsedOrigin = parseApiBaseUrl(runtimeOrigin);
      if (!parsedOrigin || (!isDev && (parsedOrigin.protocol !== "https:" || isLoopbackHost(parsedOrigin.hostname)))) {
        return isDev ? DEFAULT_DEVELOPMENT_API_BASE_URL : DEFAULT_PRODUCTION_API_BASE_URL;
      }
      return `${parsedOrigin.origin}${trimmedPath}`;
    }
    return isDev ? trimmedPath || "/api/v1" : DEFAULT_PRODUCTION_API_BASE_URL;
  }

  const candidate = (
    configured || (isDev ? DEFAULT_DEVELOPMENT_API_BASE_URL : DEFAULT_PRODUCTION_API_BASE_URL)
  ).replace(/\/+$/u, "");
  const parsedCandidate = parseApiBaseUrl(candidate);
  if (!parsedCandidate) return isDev ? DEFAULT_DEVELOPMENT_API_BASE_URL : DEFAULT_PRODUCTION_API_BASE_URL;
  const configuredHost = normalizeHost(parsedCandidate.hostname);
  if (!isDev && (parsedCandidate.protocol !== "https:" || isLoopbackHost(configuredHost))) {
    return DEFAULT_PRODUCTION_API_BASE_URL;
  }
  if (isDev && runtimeOrigin && runtimeOrigin !== "null" && runtimeHostname) {
    const currentHost = normalizeHost(runtimeHostname);
    if (isLoopbackHost(configuredHost) && configuredHost !== currentHost) {
      const parsedOrigin = parseApiBaseUrl(runtimeOrigin);
      const apiPath = parsedCandidate.pathname.replace(/\/+$/u, "") || "/api/v1";
      if (parsedOrigin) return `${parsedOrigin.origin}${apiPath}`;
    }
  }

  return candidate;
}

export function resolveApiWebSocketUrl(
  path: string,
  apiBaseUrl: string = API_BASE_URL,
  runtimeOrigin: string | undefined = typeof window !== "undefined" ? window.location.origin : undefined,
  isDev: boolean = Boolean(import.meta.env.DEV),
): string {
  const hostname = runtimeOrigin && runtimeOrigin !== "null" ? parseApiBaseUrl(runtimeOrigin)?.hostname : undefined;
  const normalizedBase = resolveApiBaseUrl(apiBaseUrl, { isDev, origin: runtimeOrigin, hostname });
  const fallbackBase = runtimeOrigin && runtimeOrigin !== "null"
    ? runtimeOrigin
    : isDev ? "http://localhost:5173" : DEFAULT_PRODUCTION_API_BASE_URL;
  const parsedApi = new URL(normalizedBase, fallbackBase);
  const wsProtocol = parsedApi.protocol === "https:" ? "wss:" : "ws:";
  const basePath = parsedApi.pathname.replace(/\/+$/u, "");
  const suffixPath = path.startsWith("/") ? path : `/${path}`;
  return `${wsProtocol}//${parsedApi.host}${basePath}${suffixPath}`;
}

export const API_BASE_URL = resolveApiBaseUrl();

export interface CourseLesson {
  id: string;
  title: string;
  description: string | null;
  durationSec: number;
  position: number;
  videoUrl?: string | null;
  qualities?: VideoQualityOption[];
  previewThumbnailUrlTemplate?: string | null;
  hasStaticThumbnails?: boolean;
  downloadAvailable?: boolean;
  youtubeVideoId?: string | null;
  youtubeVerified?: boolean;
  externalLearningUrl?: string | null;
  fileSizeBytes?: number | null;
}

export interface Course {
  id: string;
  title: string;
  description: string;
  category: string;
  thumbnail: string | null;
  published: boolean;
  lessons: CourseLesson[];
  _count: {
    enrollments: number;
  };
}

export function resolveApiToken(
  explicitToken: string | undefined,
  sessionAuth: string | null,
  legacyToken: string | null,
  legacyAuthToken: string | null,
): string {
  if (explicitToken) return explicitToken;
  try {
    const parsed = sessionAuth ? JSON.parse(sessionAuth) as { token?: unknown } : null;
    if (typeof parsed?.token === "string" && parsed.token) return parsed.token;
  } catch {
    // Ignore malformed session data and try the legacy token keys.
  }
  return legacyToken || legacyAuthToken || "";
}

export async function checkBackendHealth() {
  const response = await fetch(`${API_BASE_URL}/health`);

  if (!response.ok) {
    throw new Error(`Backend request failed: ${response.status}`);
  }

  return response.json();
}

export async function getCourses(): Promise<Course[]> {
  const response = await fetch(`${API_BASE_URL}/courses`);

  if (!response.ok) {
    throw new Error(`Could not load courses: ${response.status}`);
  }

  const result: { success: boolean; data: Course[] } =
    await response.json();

  return result.data;
}


export function apiFetch(
  path: string,
  token: string,
  options?: RequestInit,
): Promise<unknown>;
export function apiFetch(
  path: string,
  options?: RequestInit,
): Promise<unknown>;
export async function apiFetch(
  path: string,
  tokenOrOptions: string | RequestInit = {},
  requestOptions: RequestInit = {},
) {
  const token = typeof tokenOrOptions === "string"
    ? tokenOrOptions
    : resolveApiToken(
      undefined,
      typeof window === "undefined" ? null : window.sessionStorage.getItem("vidora-auth"),
      typeof window === "undefined" ? null : window.localStorage.getItem("token"),
      typeof window === "undefined" ? null : window.localStorage.getItem("authToken"),
    );
  const options =
    typeof tokenOrOptions === "string" ? requestOptions : tokenOrOptions;
  const headers = new Headers(options.headers);

  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }

  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...options,
    headers,
  });

  const result = await response.json();

  if (!response.ok || result.success === false) {
    throw new Error(result.message || `Request failed: ${response.status}`);
  }

  return result;
}
