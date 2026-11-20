import { describe, expect, it } from "vitest";
import { getCommentsNeedingTranslation } from "./commentTranslation";

const comments = [
  { id: "approved-en", userId: "other", language: "en", status: "APPROVED" as const, deletedAt: null },
  { id: "own-pending-en", userId: "me", language: "en", status: "PENDING" as const, deletedAt: null },
  { id: "other-pending-en", userId: "other", language: "en", status: "PENDING" as const, deletedAt: null },
  { id: "rejected-en", userId: "me", language: "en", status: "REJECTED" as const, deletedAt: null },
  { id: "deleted-en", userId: "me", language: "en", status: "APPROVED" as const, deletedAt: "2026-01-01" },
  { id: "already-fr", userId: "other", language: "fr-CA", status: "APPROVED" as const, deletedAt: null },
  { id: "unknown", userId: "other", language: "und", status: "APPROVED" as const, deletedAt: null },
];

describe("comments eligible for translation", () => {
  it("translates approved comments and the viewer's own pending comments, but no other pending content", () => {
    expect(getCommentsNeedingTranslation(comments, "fr", "me", {}).map(({ id }) => id)).toEqual([
      "approved-en",
      "own-pending-en",
      "unknown",
    ]);
  });

  it("skips source comments already in the requested language and cached translations", () => {
    expect(getCommentsNeedingTranslation(comments, "fr", "me", { "approved-en:fr": "Bonjour" }).map(({ id }) => id))
      .toEqual(["own-pending-en", "unknown"]);
  });
});
