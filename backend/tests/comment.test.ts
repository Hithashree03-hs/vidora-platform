
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    comment: {
      findUnique: vi.fn(),
      updateMany: vi.fn(),
    },
    commentRevision: {
      create: vi.fn(),
    },
    commentModerationAction: {
      create: vi.fn(),
    },
    user: {
      findUnique: vi.fn(),
    },
    $transaction: vi.fn(),
  },
}));

vi.mock("../src/config/prisma.js", () => ({
  default: prismaMock,
}));

import { deleteLessonComment } from "../src/services/comment.service.js";

const comment = {
  id: "comment-1",
  userId: "author-1",
  lessonId: "lesson-1",
  content: "Original comment",
  language: "en",
  revisionVersion: 0,
  deletedAt: null,
  createdAt: new Date(),
  _count: { replies: 0 },
};

beforeEach(() => {
  vi.clearAllMocks();

  delete process.env.COMMENT_MODERATOR_EMAILS;

  prismaMock.comment.findUnique.mockResolvedValue(comment);

  prismaMock.user.findUnique.mockResolvedValue(null);

  prismaMock.comment.updateMany.mockResolvedValue({ count: 1 });

  prismaMock.commentRevision.create.mockResolvedValue({});
  prismaMock.commentModerationAction.create.mockResolvedValue({});

  prismaMock.$transaction.mockImplementation(
    async (callback: (tx: typeof prismaMock) => unknown) =>
      callback(prismaMock),
  );
});

describe("deleteLessonComment", () => {
  it("allows an author to soft-delete their own comment within 15 minutes", async () => {
    await expect(
      deleteLessonComment("author-1", "comment-1"),
    ).resolves.toEqual({ id: "comment-1" });

    expect(prismaMock.comment.updateMany).toHaveBeenCalledOnce();

    expect(prismaMock.commentRevision.create).toHaveBeenCalledWith({
      data: {
        commentId: "comment-1",
        editorId: "author-1",
        content: "Original comment",
        language: "en",
      },
    });

    expect(prismaMock.commentModerationAction.create).toHaveBeenCalledWith({
      data: {
        commentId: "comment-1",
        actorId: "author-1",
        action: "REJECTED",
        reason: "Deleted by author",
      },
    });
  });

  it("rejects an author attempting to delete a comment older than 15 minutes", async () => {
    prismaMock.comment.findUnique.mockResolvedValue({
      ...comment,
      createdAt: new Date(Date.now() - 24 * 60 * 60_000),
    });

    await expect(
      deleteLessonComment("author-1", "comment-1"),
    ).rejects.toMatchObject({
      statusCode: 403,
    });

    expect(prismaMock.comment.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.commentRevision.create).not.toHaveBeenCalled();
    expect(prismaMock.commentModerationAction.create).not.toHaveBeenCalled();
  });

  it("keeps replies intact when the parent comment is soft-deleted", async () => {
    prismaMock.comment.findUnique.mockResolvedValue({
      ...comment,
      _count: { replies: 2 },
    });

    await expect(
      deleteLessonComment("author-1", "comment-1"),
    ).resolves.toEqual({ id: "comment-1" });

    expect(prismaMock.comment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          deletedAt: expect.any(Date),
          content: "[deleted]",
          status: "APPROVED",
        }),
      }),
    );
  });

  it("allows a moderator to delete an older comment", async () => {
    prismaMock.comment.findUnique.mockResolvedValue({
      ...comment,
      createdAt: new Date(Date.now() - 24 * 60 * 60_000),
    });

    prismaMock.user.findUnique.mockResolvedValue({
      role: "ADMIN",
      email: "moderator@example.test",
    });

    await expect(
      deleteLessonComment("moderator-1", "comment-1"),
    ).resolves.toEqual({ id: "comment-1" });

    expect(prismaMock.comment.updateMany).toHaveBeenCalledOnce();

    expect(prismaMock.commentModerationAction.create).toHaveBeenCalledWith({
      data: {
        commentId: "comment-1",
        actorId: "moderator-1",
        action: "REJECTED",
        reason: "Deleted by moderator",
      },
    });
  });

  it("rejects deletion by a user who is neither the author nor a moderator", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);

    await expect(
      deleteLessonComment("other-user", "comment-1"),
    ).rejects.toMatchObject({
      statusCode: 403,
    });

    expect(prismaMock.comment.updateMany).not.toHaveBeenCalled();
  });
});
