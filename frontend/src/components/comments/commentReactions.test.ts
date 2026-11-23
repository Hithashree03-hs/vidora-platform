import { describe, expect, it } from "vitest";
import LessonComments, {
  ConfirmDialog,
  ReportModal,
} from "../LessonComments";
import {
  ALLOWED_REPORT_REASONS,
  computeOptimisticReaction,
  formatReactionAriaLabel,
  isUserModerator,
  isValidReportReason,
  sanitizeReportDetails,
  shouldShowReportButton,
} from "./commentReactions";

describe("computeOptimisticReaction", () => {
  it("computes an initial LIKE on a comment with 0 likes and 0 dislikes", () => {
    const initial = { likes: 0, dislikes: 0, myReaction: null };
    const { nextState, action } = computeOptimisticReaction(initial, "LIKE");
    expect(action).toBe("PUT");
    expect(nextState).toEqual({ likes: 1, dislikes: 0, myReaction: "LIKE" });
  });

  it("computes an initial DISLIKE on a comment with 0 likes and 0 dislikes", () => {
    const initial = { likes: 0, dislikes: 0, myReaction: null };
    const { nextState, action } = computeOptimisticReaction(initial, "DISLIKE");
    expect(action).toBe("PUT");
    expect(nextState).toEqual({ likes: 0, dislikes: 1, myReaction: "DISLIKE" });
  });

  it("toggles off (un-reacts) when clicking the already-selected LIKE", () => {
    const initial = { likes: 5, dislikes: 1, myReaction: "LIKE" as const };
    const { nextState, action } = computeOptimisticReaction(initial, "LIKE");
    expect(action).toBe("DELETE");
    expect(nextState).toEqual({ likes: 4, dislikes: 1, myReaction: null });
  });

  it("toggles off (un-reacts) when clicking the already-selected DISLIKE", () => {
    const initial = { likes: 2, dislikes: 3, myReaction: "DISLIKE" as const };
    const { nextState, action } = computeOptimisticReaction(initial, "DISLIKE");
    expect(action).toBe("DELETE");
    expect(nextState).toEqual({ likes: 2, dislikes: 2, myReaction: null });
  });

  it("switches reaction from LIKE to DISLIKE: decrements like, increments dislike", () => {
    const initial = { likes: 5, dislikes: 2, myReaction: "LIKE" as const };
    const { nextState, action } = computeOptimisticReaction(initial, "DISLIKE");
    expect(action).toBe("PUT");
    expect(nextState).toEqual({ likes: 4, dislikes: 3, myReaction: "DISLIKE" });
  });

  it("switches reaction from DISLIKE to LIKE: decrements dislike, increments like", () => {
    const initial = { likes: 1, dislikes: 4, myReaction: "DISLIKE" as const };
    const { nextState, action } = computeOptimisticReaction(initial, "LIKE");
    expect(action).toBe("PUT");
    expect(nextState).toEqual({ likes: 2, dislikes: 3, myReaction: "LIKE" });
  });

  it("guarantees likes never drop below zero when un-reacting on 0 count", () => {
    const initial = { likes: 0, dislikes: 0, myReaction: "LIKE" as const };
    const { nextState, action } = computeOptimisticReaction(initial, "LIKE");
    expect(action).toBe("DELETE");
    expect(nextState.likes).toBe(0);
    expect(nextState.myReaction).toBeNull();
  });

  it("guarantees dislikes never drop below zero when un-reacting on 0 count", () => {
    const initial = { likes: 0, dislikes: 0, myReaction: "DISLIKE" as const };
    const { nextState, action } = computeOptimisticReaction(initial, "DISLIKE");
    expect(action).toBe("DELETE");
    expect(nextState.dislikes).toBe(0);
    expect(nextState.myReaction).toBeNull();
  });

  it("guarantees opposite reaction count never drops below zero when switching from 0", () => {
    const initial = { likes: 0, dislikes: 2, myReaction: "LIKE" as const };
    const { nextState } = computeOptimisticReaction(initial, "DISLIKE");
    expect(nextState.likes).toBe(0);
    expect(nextState.dislikes).toBe(3);
    expect(nextState.myReaction).toBe("DISLIKE");
  });

  it("handles successive reaction toggles predictably", () => {
    let state: { likes: number; dislikes: number; myReaction: "LIKE" | "DISLIKE" | null } = {
      likes: 10,
      dislikes: 2,
      myReaction: null,
    };

    // User likes
    state = computeOptimisticReaction(state, "LIKE").nextState;
    expect(state).toEqual({ likes: 11, dislikes: 2, myReaction: "LIKE" });

    // User switches to dislike
    state = computeOptimisticReaction(state, "DISLIKE").nextState;
    expect(state).toEqual({ likes: 10, dislikes: 3, myReaction: "DISLIKE" });

    // User un-reacts dislike
    state = computeOptimisticReaction(state, "DISLIKE").nextState;
    expect(state).toEqual({ likes: 10, dislikes: 2, myReaction: null });
  });
});

describe("formatReactionAriaLabel", () => {
  it("formats like button labels for 0, 1, and multiple likes", () => {
    expect(formatReactionAriaLabel("LIKE", 0, false)).toBe("Like this comment. 0 likes");
    expect(formatReactionAriaLabel("LIKE", 1, false)).toBe("Like this comment. 1 like");
    expect(formatReactionAriaLabel("LIKE", 5, false)).toBe("Like this comment. 5 likes");
  });

  it("formats dislike button labels for 0, 1, and multiple dislikes", () => {
    expect(formatReactionAriaLabel("DISLIKE", 0, false)).toBe("Dislike this comment. 0 dislikes");
    expect(formatReactionAriaLabel("DISLIKE", 1, false)).toBe("Dislike this comment. 1 dislike");
    expect(formatReactionAriaLabel("DISLIKE", 4, false)).toBe("Dislike this comment. 4 dislikes");
  });

  it("formats label correctly when reaction is currently active (pressed)", () => {
    expect(formatReactionAriaLabel("LIKE", 3, true)).toBe("Remove like from this comment. 3 likes");
    expect(formatReactionAriaLabel("DISLIKE", 1, true)).toBe("Remove dislike from this comment. 1 dislike");
  });
});

describe("isValidReportReason and ALLOWED_REPORT_REASONS", () => {
  it("recognizes all standard report reasons", () => {
    expect(ALLOWED_REPORT_REASONS).toEqual(["SPAM", "HARASSMENT", "OFFENSIVE", "OTHER"]);
    expect(isValidReportReason("SPAM")).toBe(true);
    expect(isValidReportReason("HARASSMENT")).toBe(true);
    expect(isValidReportReason("OFFENSIVE")).toBe(true);
    expect(isValidReportReason("OTHER")).toBe(true);
  });

  it("rejects unknown or invalid reasons", () => {
    expect(isValidReportReason("INVALID")).toBe(false);
    expect(isValidReportReason("")).toBe(false);
    expect(isValidReportReason("spam")).toBe(false);
  });
});

describe("sanitizeReportDetails", () => {
  it("returns undefined for empty, null, or undefined inputs", () => {
    expect(sanitizeReportDetails(null)).toBeUndefined();
    expect(sanitizeReportDetails(undefined)).toBeUndefined();
    expect(sanitizeReportDetails("")).toBeUndefined();
    expect(sanitizeReportDetails("   \n\t  ")).toBeUndefined();
  });

  it("trims whitespace from valid details", () => {
    expect(sanitizeReportDetails("  User is posting repetitive spam  ")).toBe(
      "User is posting repetitive spam",
    );
  });

  it("enforces maximum length of 500 characters", () => {
    const longString = "A".repeat(600);
    const result = sanitizeReportDetails(longString);
    expect(result?.length).toBe(500);
  });
});

describe("shouldShowReportButton", () => {
  it("hides report button when the user is the author of the comment", () => {
    expect(shouldShowReportButton("user-1", "user-1", false)).toBe(false);
    expect(shouldShowReportButton("user-1", "user-1", true)).toBe(false);
  });

  it("shows report button for another user's comment when not yet reported", () => {
    expect(shouldShowReportButton("user-1", "user-2", false)).toBe(true);
    expect(shouldShowReportButton("user-1", "user-2", undefined)).toBe(true);
  });

  it("hides report button when the comment has already been reported by the user", () => {
    expect(shouldShowReportButton("user-1", "user-2", true)).toBe(false);
  });
});

describe("isUserModerator", () => {
  const envList = "admin@vidora.com, MOD@vidora.COM , team-lead@vidora.org ";

  it("identifies moderator correctly with case insensitivity and whitespace trimming", () => {
    expect(isUserModerator("admin@vidora.com", envList)).toBe(true);
    expect(isUserModerator("Admin@vidora.COM", envList)).toBe(true);
    expect(isUserModerator("mod@vidora.com", envList)).toBe(true);
    expect(isUserModerator("TEAM-LEAD@vidora.org", envList)).toBe(true);
  });

  it("returns false for non-moderators", () => {
    expect(isUserModerator("regular@vidora.com", envList)).toBe(false);
    expect(isUserModerator("hacker@bad.com", envList)).toBe(false);
  });

  it("returns false safely when email or environment variable is missing", () => {
    expect(isUserModerator(null, envList)).toBe(false);
    expect(isUserModerator(undefined, envList)).toBe(false);
    expect(isUserModerator("admin@vidora.com", null)).toBe(false);
    expect(isUserModerator("admin@vidora.com", "")).toBe(false);
  });

  it("recognizes an authenticated ADMIN role without an email allowlist", () => {
    expect(isUserModerator("admin@vidora.com", undefined, "ADMIN")).toBe(true);
    expect(isUserModerator(null, null, "ADMIN")).toBe(true);
  });

  it("does not treat a learner role as a moderator without the configured allowlist", () => {
    expect(isUserModerator("learner@vidora.com", undefined, "USER")).toBe(false);
  });
});

describe("Component exports", () => {
  it("exports LessonComments, ReportModal, and ConfirmDialog as valid functions", () => {
    expect(typeof LessonComments).toBe("function");
    expect(typeof ReportModal).toBe("function");
    expect(typeof ConfirmDialog).toBe("function");
  });
});
