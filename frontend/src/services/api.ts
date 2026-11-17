import type { VideoQualityOption } from "../components/video/playbackControls";

const configuredApiBaseUrl = import.meta.env.VITE_API_BASE_URL?.trim();
export const API_BASE_URL = (configuredApiBaseUrl || "http://localhost:5000/api/v1").replace(/\/+$/u, "");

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
