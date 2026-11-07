import { beforeEach, describe, expect, it, vi } from "vitest";

const { mentionMock } = vi.hoisted(() => ({ mentionMock: vi.fn() }));
vi.mock("../src/config/prisma.js", () => ({ default: { commentMention: { findMany: mentionMock } } }));

import { listMentionNotifications } from "../src/services/notification.service.js";

describe("comment mention notifications", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns only the authenticated recipient's approved, non-self mentions", async () => {
    const createdAt = new Date("2026-10-20T10:00:00.000Z");
    mentionMock.mockResolvedValue([{
      id: "mention-1", createdAt,
      comment: {
        id: "comment-1", content: "@learner Please review this", createdAt,
        lesson: { id: "lesson-1", title: "Introduction" },
        user: { id: "author-1", name: "Author" },
      },
    }]);

    await expect(listMentionNotifications("learner-1")).resolves.toEqual([{
      id: "mention-1", createdAt, commentId: "comment-1", comment: "@learner Please review this",
      commentCreatedAt: createdAt, lesson: { id: "lesson-1", title: "Introduction" },
      author: { id: "author-1", name: "Author" },
    }]);
    expect(mentionMock).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        userId: "learner-1",
        comment: { userId: { not: "learner-1" }, lessonId: { not: null }, status: "APPROVED", deletedAt: null },
      },
      orderBy: { createdAt: "desc" },
      take: 25,
    }));
  });
});
