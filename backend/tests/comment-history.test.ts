import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    comment: { findUnique: vi.fn() },
    commentRevision: { findMany: vi.fn() },
    commentModerationAction: { findMany: vi.fn() },
    commentReport: { findMany: vi.fn() },
    user: { findUnique: vi.fn() },
  },
}));

vi.mock("../src/config/prisma.js", () => ({ default: prismaMock }));

import {
  getCommentHistory,
} from "../src/services/comment.service.js";

const revision = {
  content: "Previous text",
  language: "en",
  createdAt: new Date("2026-10-21T12:00:00.000Z"),
};

const action = {
  action: "PENDING",
  reason: "Submitted for moderation",
  createdAt: new Date(),
  actor: { name: "Author" },
};

const revisionQuery = {
  where: { commentId: "comment-1" },
  orderBy: { createdAt: "asc" },
  include: {
    editor: {
      select: {
        id: true,
        name: true,
        username: true,
      },
    },
  },
};

beforeEach(() => {
  vi.clearAllMocks();

  process.env.COMMENT_MODERATOR_EMAILS = "moderator@example.test";

  prismaMock.comment.findUnique.mockResolvedValue({
    id: "comment-1",
    userId: "author-1",
  });

  prismaMock.commentRevision.findMany.mockResolvedValue([revision]);
  prismaMock.commentModerationAction.findMany.mockResolvedValue([action]);
  prismaMock.commentReport.findMany.mockResolvedValue([]);
  prismaMock.user.findUnique.mockResolvedValue(null);
});

describe("getCommentHistory", () => {
  it("returns revisions and moderation actions to the comment author", async () => {
    await expect(
      getCommentHistory("author-1", "comment-1"),
    ).resolves.toEqual({
      revisions: [revision],
      moderationActions: [action],
      reports: [],
    });

    expect(
      prismaMock.commentRevision.findMany,
    ).toHaveBeenCalledWith(revisionQuery);

    expect(prismaMock.commentReport.findMany).not.toHaveBeenCalled();
  });

  it("denies a non-owner who is not a moderator", async () => {
    await expect(
      getCommentHistory("other-user", "comment-1"),
    ).rejects.toMatchObject({
      statusCode: 403,
    });

    expect(
      prismaMock.commentRevision.findMany,
    ).not.toHaveBeenCalled();

    expect(prismaMock.commentReport.findMany).not.toHaveBeenCalled();
  });

  it("includes report history for a configured moderator", async () => {
    const report = {
      id: "report-1",
      reason: "SPAM",
      status: "RESOLVED",
    };

    prismaMock.user.findUnique.mockResolvedValue({
      email: "moderator@example.test",
    });

    prismaMock.commentReport.findMany.mockResolvedValue([report]);

    await expect(
      getCommentHistory("moderator-1", "comment-1"),
    ).resolves.toEqual({
      revisions: [revision],
      moderationActions: [action],
      reports: [report],
    });

    expect(
      prismaMock.commentRevision.findMany,
    ).toHaveBeenCalledWith(revisionQuery);

    expect(prismaMock.commentReport.findMany).toHaveBeenCalledWith({
      where: { commentId: "comment-1" },
      orderBy: { createdAt: "asc" },
    });
  });
});