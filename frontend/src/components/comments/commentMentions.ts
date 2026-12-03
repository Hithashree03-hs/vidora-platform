export type CommentMentionUser = {
  id: string;
  username: string;
  name?: string;
};

export type CommentMentionEntry =
  | { user?: CommentMentionUser | null }
  | { id?: string; username?: string; name?: string };

const MENTION_TYPING_REGEX = /(?<![\p{L}\p{N}_])@([\p{L}\p{N}_]{0,32})$/u;
const MENTION_TOKEN_REGEX = /(?<![\p{L}\p{N}_])@([\p{L}\p{N}_]{2,32})/gu;

export function extractMentionQueryAtCursor(text: string, cursorPos: number): string | null {
  const safeCursor = Math.max(0, Math.min(cursorPos, text.length));
  const beforeCursor = text.slice(0, safeCursor);
  const match = beforeCursor.match(MENTION_TYPING_REGEX);
  return match ? match[1] : null;
}

export function replaceMentionQueryAtCursor(
  text: string,
  cursorPos: number,
  username: string,
): { text: string; cursorPosition: number } | null {
  const safeCursor = Math.max(0, Math.min(cursorPos, text.length));
  const beforeCursor = text.slice(0, safeCursor);
  const afterCursor = text.slice(safeCursor);
  const match = beforeCursor.match(MENTION_TYPING_REGEX);
  if (!match) return null;

  const atIndex = match.index ?? beforeCursor.length - match[0].length;
  const needsSeparator = !/^\s/u.test(afterCursor);
  const inserted = `@${username}${needsSeparator ? " " : ""}`;
  return {
    text: beforeCursor.slice(0, atIndex) + inserted + afterCursor,
    cursorPosition: atIndex + inserted.length,
  };
}

export function normalizeVerifiedMentions(entries?: CommentMentionEntry[]): CommentMentionUser[] {
  if (!Array.isArray(entries)) return [];
  const seen = new Set<string>();
  const users: CommentMentionUser[] = [];
  for (const entry of entries) {
    if (!entry) continue;
    const candidate = "user" in entry && entry.user ? entry.user : (entry as Partial<CommentMentionUser>);
    const username = typeof candidate?.username === "string" ? candidate.username.trim() : "";
    const id = typeof candidate?.id === "string" ? candidate.id : username.toLowerCase();
    if (!username || seen.has(username.toLowerCase())) continue;
    seen.add(username.toLowerCase());
    users.push({ id, username, name: candidate?.name });
  }
  return users;
}

export type CommentContentSegment = {
  text: string;
  verifiedUsername?: string;
};

export function tokenizeVerifiedMentions(
  content: string,
  entries?: CommentMentionEntry[],
): CommentContentSegment[] {
  const verifiedByLower = new Map(
    normalizeVerifiedMentions(entries).map((user) => [user.username.toLowerCase(), user.username]),
  );
  if (!verifiedByLower.size || !content.includes("@")) {
    return [{ text: content }];
  }

  const segments: CommentContentSegment[] = [];
  let lastIndex = 0;
  for (const match of content.matchAll(MENTION_TOKEN_REGEX)) {
    const index = match.index ?? 0;
    const rawUsername = match[1];
    const verifiedUsername = verifiedByLower.get(rawUsername.toLowerCase());
    if (!verifiedUsername) continue;

    if (index > lastIndex) {
      segments.push({ text: content.slice(lastIndex, index) });
    }
    segments.push({ text: `@${rawUsername}`, verifiedUsername });
    lastIndex = index + match[0].length;
  }

  if (lastIndex === 0) return [{ text: content }];
  if (lastIndex < content.length) {
    segments.push({ text: content.slice(lastIndex) });
  }
  return segments;
}

export function canInteractWithComment(comment: { status: string; deletedAt: string | null }): boolean {
  return comment.status === "APPROVED" && !comment.deletedAt;
}
