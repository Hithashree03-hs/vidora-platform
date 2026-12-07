import { apiFetch } from "../../services/api";

export type MentionSuggestion = {
  id: string;
  name: string;
  username: string;
  avatarUrl: string | null;
  isModerator?: boolean;
};

export function createMentionSearchSequence() {
  let sequence = 0;
  return {
    begin: () => ++sequence,
    invalidate: () => { sequence += 1; },
    isCurrent: (request: number) => request === sequence,
  };
}

function isMentionSuggestion(value: unknown): value is MentionSuggestion {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.id === "string" && candidate.id.length > 0 &&
    typeof candidate.name === "string" &&
    typeof candidate.username === "string" && candidate.username.length > 0 &&
    (candidate.avatarUrl === null || typeof candidate.avatarUrl === "string");
}

export async function requestMentionSuggestions(
  lessonId: string,
  query: string,
  token: string,
): Promise<MentionSuggestion[]> {
  const search = new URLSearchParams({ q: query, limit: "20" });
  const path = `/comments/lessons/${encodeURIComponent(lessonId)}/mentions/suggest?${search.toString()}`;
  const response = await apiFetch(path, token) as { data?: unknown };
  if (!Array.isArray(response?.data)) {
    throw new Error("Mention suggestions returned an invalid response.");
  }

  return response.data.filter(isMentionSuggestion).map((candidate) => ({
    id: candidate.id,
    name: candidate.name,
    username: candidate.username,
    avatarUrl: candidate.avatarUrl,
    ...(typeof candidate.isModerator === "boolean" ? { isModerator: candidate.isModerator } : {}),
  }));
}
