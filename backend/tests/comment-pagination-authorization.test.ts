import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    user: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
    },
    lesson: {
      findFirst: vi.fn(),
    },
    enrollment: {
      findUnique: vi.fn(),
    },
    comment: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
    },
    commentReaction: {
      groupBy: vi.fn(),
      findMany: vi.fn(),
    },
  },
}));

vi.mock("../src/config/prisma.js", () => ({ default: prismaMock }));

import {
  isCommentModerator,
  listLessonComments,
  moderateComment,
  CommentAccessError,
} from "../src/services/comment.service.js";

describe("Task 4 Phase 2: Moderator Authorization", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.COMMENT_MODERATOR_EMAILS;
  });

  it("authorizes a user with database role ADMIN even without COMMENT_MODERATOR_EMAILS", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: "admin-1",
      email: "admin@vidora.io",
      role: "ADMIN",
    });

    const isMod = await isCommentModerator("admin-1");
    expect(isMod).toBe(true);
    expect(prismaMock.user.findUnique).toHaveBeenCalledWith({
      where: { id: "admin-1" },
      select: { role: true },
    });
  });

  it("does not authorize an email allowlisted in the legacy setting unless its database role is ADMIN", async () => {
    process.env.COMMENT_MODERATOR_EMAILS = "lead-ta@vidora.io, mod@example.com";
    prismaMock.user.findUnique.mockResolvedValue({
      id: "mod-user",
      email: "MOD@EXAMPLE.COM",
      role: "USER",
    });

    const isMod = await isCommentModerator("mod-user");
    expect(isMod).toBe(false);
  });

  it("prevents a configured ordinary user from approving a pending comment", async () => {
    process.env.COMMENT_MODERATOR_EMAILS = "mod@example.com";
    prismaMock.user.findUnique.mockResolvedValue({
      id: "mod-user",
      email: "mod@example.com",
      role: "USER",
    });

    await expect(moderateComment("mod-user", "pending-comment", "APPROVED"))
      .rejects.toEqual(new CommentAccessError("Moderator access is required.", 403));
  });

  it("rejects an ordinary USER whose email is not configured in COMMENT_MODERATOR_EMAILS", async () => {
    process.env.COMMENT_MODERATOR_EMAILS = "admin@vidora.io";
    prismaMock.user.findUnique.mockResolvedValue({
      id: "student-1",
      email: "student@example.com",
      role: "USER",
    });

    const isMod = await isCommentModerator("student-1");
    expect(isMod).toBe(false);
  });

  it("rejects when user does not exist in the database", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);

    const isMod = await isCommentModerator("missing-user");
    expect(isMod).toBe(false);
  });

  it("grants moderation eligibility only to the ADMIN database role", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: "admin-2",
      email: "root@vidora.io",
      role: "ADMIN",
    });

    expect(await isCommentModerator("admin-2")).toBe(true);

    prismaMock.user.findUnique.mockResolvedValue({
      id: "user-2",
      email: "user@vidora.io",
      role: "USER",
    });
    expect(await isCommentModerator("user-2")).toBe(false);
  });
});

describe("Task 4 Phase 2: Cursor-Based Pagination & Sorting", () => {
  const lessonId = "lesson-101";
  const courseId = "course-101";
  const userId = "student-1";

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.COMMENT_MODERATOR_EMAILS = "";
    prismaMock.lesson.findFirst.mockResolvedValue({ id: lessonId, courseId });
    prismaMock.enrollment.findUnique.mockResolvedValue({ id: "enrollment-1" });
    prismaMock.commentReaction.groupBy.mockResolvedValue([]);
    prismaMock.commentReaction.findMany.mockResolvedValue([]);
  });

  it("retrieves the first page of comments with default limit 20 and returns a nextCursor", async () => {
    const mockComments = Array.from({ length: 21 }, (_, i) => ({
      id: `comment-${i + 1}`,
      content: `Comment number ${i + 1}`,
      language: "en",
      status: "APPROVED",
      userId: `user-${i + 1}`,
      lessonId,
      parentId: null,
      editedAt: null,
      deletedAt: null,
      createdAt: new Date(Date.now() - i * 60_000),
      updatedAt: new Date(Date.now() - i * 60_000),
      user: { id: `user-${i + 1}`, name: `User ${i + 1}`, username: `user${i + 1}`, avatarUrl: null, location: null },
    }));

    prismaMock.comment.findMany.mockResolvedValue(mockComments);

    const result = await listLessonComments(userId, lessonId, { sort: "newest", limit: 20 });

    expect(result.length).toBe(20);
    expect(result.hasMore).toBe(true);
    expect(result.nextCursor).toBeTruthy();
    expect(result.items.length).toBe(20);
    expect(result[0].id).toBe("comment-1");
    expect(result[19].id).toBe("comment-20");

    expect(prismaMock.comment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        take: 21,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      }),
    );
  });

  it("retrieves the next page of comments using the provided cursor", async () => {
    const page2Comments = Array.from({ length: 5 }, (_, i) => ({
      id: `comment-${i + 21}`,
      content: `Comment number ${i + 21}`,
      language: "en",
      status: "APPROVED",
      userId: `user-${i + 21}`,
      lessonId,
      parentId: null,
      editedAt: null,
      deletedAt: null,
      createdAt: new Date(Date.now() - (i + 20) * 60_000),
      updatedAt: new Date(Date.now() - (i + 20) * 60_000),
      user: { id: `user-${i + 21}`, name: `User ${i + 21}`, username: `user${i + 21}`, avatarUrl: null, location: null },
    }));

    prismaMock.comment.findFirst.mockResolvedValue({ id: "comment-20" });
    prismaMock.comment.findMany.mockResolvedValue(page2Comments);

    const cursor = Buffer.from(JSON.stringify({ id: "comment-20", sort: "newest" })).toString("base64url");
    const result = await listLessonComments(userId, lessonId, { sort: "newest", cursor, limit: 20 });

    expect(result.length).toBe(5);
    expect(result.hasMore).toBe(false);
    expect(result.nextCursor).toBeNull();
    expect(result[0].id).toBe("comment-21");
    expect(result[4].id).toBe("comment-25");

    expect(prismaMock.comment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        cursor: { id: "comment-20" },
        skip: 1,
        take: 21,
      }),
    );
  });

  it("rejects an invalid or corrupted cursor with 400 Bad Request", async () => {
    await expect(
      listLessonComments(userId, lessonId, { cursor: "not-a-valid-base64-json" }),
    ).rejects.toMatchObject({ statusCode: 400, message: "Invalid pagination cursor." });

    const notInLessonCursor = Buffer.from(JSON.stringify({ id: "foreign-comment-id", sort: "newest" })).toString("base64url");
    prismaMock.comment.findFirst.mockResolvedValue(null);

    await expect(
      listLessonComments(userId, lessonId, { cursor: notInLessonCursor }),
    ).rejects.toMatchObject({ statusCode: 400, message: "Invalid pagination cursor." });
  });

  it("rejects cursor when requested sort does not match cursor sort", async () => {
    const newestCursor = Buffer.from(JSON.stringify({ id: "comment-1", sort: "newest" })).toString("base64url");

    await expect(
      listLessonComments(userId, lessonId, { sort: "oldest", cursor: newestCursor }),
    ).rejects.toMatchObject({ statusCode: 400, message: "Pagination cursor does not match the requested sort order." });
  });

  it("handles oldest sorting with ascending createdAt order", async () => {
    prismaMock.comment.findMany.mockResolvedValue([]);

    await listLessonComments(userId, lessonId, { sort: "oldest", limit: 15 });

    expect(prismaMock.comment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        take: 16,
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      }),
    );
  });

  it("handles topLiked sorting stably with reaction counts and tie-breakers", async () => {
    const rawComments = [
      {
        id: "c-1",
        content: "Top comment",
        language: "en",
        status: "APPROVED",
        userId: "u-1",
        lessonId,
        parentId: null,
        editedAt: null,
        deletedAt: null,
        createdAt: new Date("2026-10-01T10:00:00Z"),
        updatedAt: new Date("2026-10-01T10:00:00Z"),
        user: { id: "u-1", name: "Alice", username: "alice", avatarUrl: null, location: null },
      },
      {
        id: "c-2",
        content: "Second top",
        language: "en",
        status: "APPROVED",
        userId: "u-2",
        lessonId,
        parentId: null,
        editedAt: null,
        deletedAt: null,
        createdAt: new Date("2026-10-02T10:00:00Z"),
        updatedAt: new Date("2026-10-02T10:00:00Z"),
        user: { id: "u-2", name: "Bob", username: "bob", avatarUrl: null, location: null },
      },
      {
        id: "c-3",
        content: "Tied likes older",
        language: "en",
        status: "APPROVED",
        userId: "u-3",
        lessonId,
        parentId: null,
        editedAt: null,
        deletedAt: null,
        createdAt: new Date("2026-10-01T12:00:00Z"),
        updatedAt: new Date("2026-10-01T12:00:00Z"),
        user: { id: "u-3", name: "Carol", username: "carol", avatarUrl: null, location: null },
      },
    ];

    prismaMock.comment.findMany.mockResolvedValue(rawComments);
    prismaMock.commentReaction.groupBy.mockResolvedValue([
      { commentId: "c-1", type: "LIKE", _count: { _all: 10 } },
      { commentId: "c-2", type: "LIKE", _count: { _all: 5 } },
      { commentId: "c-3", type: "LIKE", _count: { _all: 5 } },
      { commentId: "c-1", type: "DISLIKE", _count: { _all: 1 } },
    ]);
    prismaMock.commentReaction.findMany.mockResolvedValue([
      { commentId: "c-1", type: "LIKE" },
    ]);

    const result = await listLessonComments(userId, lessonId, { sort: "topLiked", limit: 2 });

    expect(result.length).toBe(2);
    expect(result[0].id).toBe("c-1");
    expect(result[0].likes).toBe(10);
    expect(result[0].dislikes).toBe(1);
    expect(result[0].myReaction).toBe("LIKE");

    // c-2 and c-3 both have 5 likes, but c-2 was created later (2026-10-02 vs 2026-10-01)
    expect(result[1].id).toBe("c-2");
    expect(result[1].likes).toBe(5);

    expect(result.hasMore).toBe(true);
    expect(result.nextCursor).toBeTruthy();
  });

  it("preserves pending comment visibility for author and hides for others", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ id: "student-1", role: "USER", email: "student@vidora.io" });
    prismaMock.comment.findMany.mockResolvedValue([]);

    await listLessonComments("student-1", lessonId, "newest");

    // Regular student sees: { OR: [{ status: "APPROVED" }, { userId: "student-1" }] }
    expect(prismaMock.comment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          AND: expect.arrayContaining([
            expect.objectContaining({
              OR: [{ status: "APPROVED" }, { userId: "student-1" }],
            }),
          ]),
        }),
      }),
    );

    // Moderator sees all (no status restriction)
    prismaMock.user.findUnique.mockResolvedValue({ id: "admin-1", role: "ADMIN", email: "admin@vidora.io" });
    await listLessonComments("admin-1", lessonId, "newest");

    const secondCallWhere = prismaMock.comment.findMany.mock.calls[1][0].where;
    const hasStatusRestriction = secondCallWhere.AND.some(
      (clause: { OR?: Array<{ status?: string }> }) =>
        clause.OR?.some((cond) => cond.status === "APPROVED"),
    );
    expect(hasStatusRestriction).toBe(false);
  });

  it("preserves reply relationships (parentId) and soft-deleted parent comments with active replies", async () => {
    const parentComment = {
      id: "parent-1",
      content: "[deleted]",
      language: "en",
      status: "APPROVED",
      userId: "u-1",
      lessonId,
      parentId: null,
      editedAt: null,
      deletedAt: new Date(),
      createdAt: new Date("2026-10-01T10:00:00Z"),
      updatedAt: new Date("2026-10-01T10:00:00Z"),
      user: { id: "u-1", name: "User 1", username: "user1", avatarUrl: null, location: null },
    };
    const replyComment = {
      id: "reply-1",
      content: "This is a reply to parent-1",
      language: "en",
      status: "APPROVED",
      userId: "u-2",
      lessonId,
      parentId: "parent-1",
      editedAt: null,
      deletedAt: null,
      createdAt: new Date("2026-10-01T10:05:00Z"),
      updatedAt: new Date("2026-10-01T10:05:00Z"),
      user: { id: "u-2", name: "User 2", username: "user2", avatarUrl: null, location: null },
    };

    prismaMock.comment.findMany.mockResolvedValue([replyComment, parentComment]);

    const result = await listLessonComments(userId, lessonId, "newest");

    expect(result.length).toBe(2);
    expect(result.find((c) => c.id === "reply-1")?.parentId).toBe("parent-1");
    expect(result.find((c) => c.id === "parent-1")?.deletedAt).toBeTruthy();

    // Verify where clause includes deletedAt null OR deletedAt not null with active replies
    expect(prismaMock.comment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          AND: expect.arrayContaining([
            {
              OR: [
                { deletedAt: null },
                { deletedAt: { not: null }, replies: { some: { deletedAt: null } } },
              ],
            },
          ]),
        }),
      }),
    );
  });
});
