export interface ReactionState {
  likes: number;
  dislikes: number;
  myReaction: "LIKE" | "DISLIKE" | null;
}

export type ReactionType = "LIKE" | "DISLIKE";

export interface OptimisticReactionResult {
  nextState: ReactionState;
  action: "PUT" | "DELETE";
}

/**
 * Computes the optimistic next state when a user reacts or un-reacts to a comment.
 * Guarantee: likes and dislikes will NEVER be negative.
 */
export function computeOptimisticReaction(
  current: ReactionState,
  type: ReactionType,
): OptimisticReactionResult {
  const isToggle = current.myReaction === type;

  if (isToggle) {
    return {
      action: "DELETE",
      nextState: {
        likes: type === "LIKE" ? Math.max(0, current.likes - 1) : current.likes,
        dislikes: type === "DISLIKE" ? Math.max(0, current.dislikes - 1) : current.dislikes,
        myReaction: null,
      },
    };
  }

  // Switching or new reaction
  let nextLikes = current.likes;
  let nextDislikes = current.dislikes;

  if (type === "LIKE") {
    nextLikes = current.likes + 1;
    if (current.myReaction === "DISLIKE") {
      nextDislikes = Math.max(0, current.dislikes - 1);
    }
  } else {
    nextDislikes = current.dislikes + 1;
    if (current.myReaction === "LIKE") {
      nextLikes = Math.max(0, current.likes - 1);
    }
  }

  return {
    action: "PUT",
    nextState: {
      likes: Math.max(0, nextLikes),
      dislikes: Math.max(0, nextDislikes),
      myReaction: type,
    },
  };
}

/**
 * Formats accessible aria-labels for like and dislike buttons.
 */
export function formatReactionAriaLabel(
  type: ReactionType,
  count: number,
  isPressed: boolean,
): string {
  const noun = type === "LIKE" ? "like" : "dislike";
  const pluralNoun = count === 1 ? noun : `${noun}s`;
  const actionPrefix = isPressed
    ? `Remove ${noun} from`
    : `${type === "LIKE" ? "Like" : "Dislike"}`;

  return `${actionPrefix} this comment. ${count} ${pluralNoun}`;
}

export const ALLOWED_REPORT_REASONS = [
  "SPAM",
  "HARASSMENT",
  "HATE_SPEECH",
  "OFFENSIVE",
  "IMPERSONATION",
  "MISINFORMATION",
  "OTHER",
] as const;

export type ReportReason = (typeof ALLOWED_REPORT_REASONS)[number];

export const REPORT_REASON_LABELS: Record<ReportReason, string> = {
  SPAM: "Spam",
  HARASSMENT: "Harassment or bullying",
  HATE_SPEECH: "Hate speech",
  OFFENSIVE: "Inappropriate or abusive content",
  IMPERSONATION: "Impersonation",
  MISINFORMATION: "Misinformation",
  OTHER: "Other",
};

export function isValidReportReason(reason: string): reason is ReportReason {
  return (ALLOWED_REPORT_REASONS as readonly string[]).includes(reason);
}

export function getReportReasonLabel(reason: string): string {
  return isValidReportReason(reason) ? REPORT_REASON_LABELS[reason] : REPORT_REASON_LABELS.OTHER;
}

export function sanitizeReportDetails(details: string | null | undefined): string | undefined {
  if (!details) return undefined;
  const trimmed = details.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, 500);
}

/**
 * Determines if a report button should be visible to a user for a given comment.
 */
export function shouldShowReportButton(
  commentUserId: string,
  currentUserId: string,
  hasReported?: boolean,
): boolean {
  if (commentUserId === currentUserId) return false;
  return !hasReported;
}

/** Only an account with the ADMIN role receives moderation controls. */
export function isUserModerator(role?: "USER" | "ADMIN" | null): boolean {
  return role === "ADMIN";
}
