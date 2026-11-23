import { apiFetch, API_BASE_URL } from "./api";
import { getAuthorizedDownloadUrl } from "./downloadUrl";

export type DownloadPlan = "FREE" | "BRONZE" | "SILVER" | "GOLD";

export interface QuotaBreakdown {
  allowed: number | null;
  consumed: number;
  remaining: number | null;
}

export interface DownloadUsage {
  plan: DownloadPlan;
  used: number;
  limit: number | null;
  remaining: number | null;
  expiresAt: string | null;
  totalAllowed?: number | null;
  consumed?: number;
  dailyQuota?: QuotaBreakdown;
  monthlyQuota?: QuotaBreakdown;
  nextResetTime?: string;
  currentSubscriptionStatus?: string;
  subscriptionStatus?: string;
  subscriptionExpiry?: string | null;
}

export interface DownloadHistoryItem {
  id: string;
  createdAt: string;
  status: "AUTHORIZED" | "STREAMING" | "COMPLETED" | "FAILED" | "EXPIRED" | string;
  plan: string;
  fileSizeBytes: number | null;
  lesson: {
    id: string;
    title: string;
    course: {
      title: string;
      thumbnail: string | null;
    };
  };
}

export interface DownloadResult {
  lessonId: string;
  courseId: string;
  title: string;
  downloadUrl: string;
  duplicate: boolean;
  usage: DownloadUsage;
  fileSizeBytes?: number | null;
}

export async function fetchDownloadUsage(token: string): Promise<DownloadUsage> {
  const result = (await apiFetch("/downloads/usage", token)) as {
    success: boolean;
    data?: DownloadUsage;
    message?: string;
  };

  if (!result.data) {
    throw new Error(result.message || "Unable to load download usage.");
  }

  return result.data;
}

export async function fetchDownloadHistory(token: string): Promise<DownloadHistoryItem[]> {
  const items: DownloadHistoryItem[] = [];
  const seenCursors = new Set<string>();
  let cursor: string | null = null;
  do {
    const query = new URLSearchParams({ limit: "100" });
    if (cursor) query.set("cursor", cursor);
    const result = (await apiFetch(`/downloads/history?${query.toString()}`, token)) as {
    success: boolean;
    data?: DownloadHistoryItem[] | { items: DownloadHistoryItem[]; nextCursor: string | null };
    message?: string;
    };

    // Accept the old array response during rolling deployments.
    if (Array.isArray(result.data)) return [...items, ...result.data];
    if (!Array.isArray(result.data?.items)) {
      throw new Error(result.message || "Unable to load download history.");
    }
    items.push(...result.data.items);
    cursor = result.data.nextCursor;
    if (cursor && seenCursors.has(cursor)) throw new Error("Download history returned a repeated page cursor.");
    if (cursor) seenCursors.add(cursor);
  } while (cursor);

  return items;
}

export async function requestLessonDownload(
  lessonId: string,
  token: string,
  identity: { courseId: string; expectedTitle: string },
): Promise<DownloadResult> {
  if (!lessonId.trim() || !identity.courseId.trim() || !identity.expectedTitle.trim()) {
    throw new Error("Course and lesson details are required to download this file.");
  }
  const result = (await apiFetch(
    `/downloads/${encodeURIComponent(lessonId)}`,
    token,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(identity),
    },
  )) as {
    success: boolean;
    message?: string;
    data?: DownloadResult;
  };

  if (!result.data?.downloadUrl) {
    throw new Error(result.message || "The server did not return a valid download URL.");
  }
  if (
    result.data.lessonId !== lessonId ||
    result.data.courseId !== identity.courseId ||
    result.data.title !== identity.expectedTitle
  ) {
    throw new Error("The server returned a different lesson than the one you selected. No download was started.");
  }

  return result.data;
}

/**
 * Initiates a native browser download using an authorized streaming URL.
 * Creates a transient hidden anchor element and clicks it, avoiding popup windows
 * and preventing blank browser tabs from opening.
 */
export function triggerBrowserDownload(downloadUrl: string, suggestedFilename?: string): void {
  if (typeof document === "undefined") {
    return;
  }

  const link = document.createElement("a");
  link.href = downloadUrl;
  if (suggestedFilename) {
    link.setAttribute("download", suggestedFilename);
  } else {
    link.setAttribute("download", "");
  }
  link.rel = "noopener noreferrer";
  link.style.display = "none";

  document.body.appendChild(link);
  link.click();

  // Allow the browser event loop to process the click before DOM cleanup
  setTimeout(() => {
    if (link.parentNode) {
      link.parentNode.removeChild(link);
    }
  }, 250);
}

/**
 * Complete workflow for downloading a lesson video:
 * 1. Requests authorized signed download token from the backend.
 * 2. Validates that the returned URL conforms to security boundaries.
 * 3. Sanitizes the suggested filename based on the lesson title.
 * 4. Triggers the browser download directly without opening blank popup tabs.
 */
export async function downloadLesson(
  lessonId: string,
  token: string,
  options?: {
    filename?: string;
    courseId?: string;
  },
): Promise<{
  downloadUrl: string;
  duplicate: boolean;
  usage: DownloadUsage;
  filename: string;
}> {
  const courseId = options?.courseId?.trim();
  const expectedTitle = options?.filename?.trim();
  if (!courseId || !expectedTitle) {
    throw new Error("Course and lesson details are required to download this file.");
  }
  const authResult = await requestLessonDownload(lessonId, token, { courseId, expectedTitle });
  const validatedUrl = getAuthorizedDownloadUrl(authResult.downloadUrl);

  const rawTitle = authResult.title;
  const safeTitle = rawTitle.replace(/[/\\?%*:|"<>]/gu, "_").trim();
  const safeFilename = safeTitle.endsWith(".mp4") ? safeTitle : `${safeTitle}.mp4`;

  triggerBrowserDownload(validatedUrl, safeFilename);

  return {
    downloadUrl: validatedUrl,
    duplicate: authResult.duplicate,
    usage: authResult.usage,
    filename: safeFilename,
  };
}
