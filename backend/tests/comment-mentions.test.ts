import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => {
  const mock = {
    lesson: { findFirst: vi.fn() },
    enrollment: { findUnique: vi.fn() },
    user: { findUnique: vi.fn(), findMany: vi.fn() },
    comment: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      findUnique: vi.fn(),
      updateMany: vi.fn(),
      findUniqueOrThrow: vi.fn(),
    },
    commentMention: { deleteMany: vi.fn(), createMany: vi.fn() },
    commentModerationAction: { create: vi.fn() },
    commentRevision: { create: vi.fn() },
    $queryRaw: vi.fn(),
    $transaction: vi.fn(),
  };

  return { prismaMock: mock };
});

vi.mock("../src/config/prisma.js", () => ({ default: prismaMock }));

import {
  createLessonComment,
  editLessonComment,
  extractMentionUsernames,
} from "../src/services/comment.service.js";

const createdComment = {
  id: "comment-1",
  content: "Thanks @Alice",
  language: "en",
  status: "PENDING",
  userId: "author-1",
  lessonId: "lesson-1",
  parentId: null,
  editedAt: null,
  deletedAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  user: {
    id: "author-1",
    name: "Author",
    avatarUrl: null,
    location: null,
  },
};

beforeEach(() => {
  vi.clearAllMocks();

  delete process.env.COMMENT_MODERATOR_EMAILS;

  prismaMock.lesson.findFirst.mockResolvedValue({
    id: "lesson-1",
    courseId: "course-1",
  });

  prismaMock.enrollment.findUnique.mockResolvedValue({
    id: "enrollment-1",
  });

  prismaMock.user.findMany.mockResolvedValue([{ id: "alice-id" }]);
  prismaMock.comment.findMany.mockResolvedValue([]);
  prismaMock.comment.findFirst.mockResolvedValue(null);
  prismaMock.comment.create.mockResolvedValue(createdComment);
  prismaMock.comment.updateMany.mockResolvedValue({ count: 1 });

  prismaMock.comment.findUnique.mockResolvedValue({
    id: "comment-1",
    userId: "author-1",
    deletedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    revisionVersion: 0,
    content: "Old text",
    language: "en",
  });

  prismaMock.comment.findUniqueOrThrow.mockResolvedValue(createdComment);
  prismaMock.$queryRaw.mockResolvedValue([]);

  prismaMock.$transaction.mockImplementation(
    async (callback: (tx: typeof prismaMock) => unknown) =>
      callback(prismaMock),
  );
});

describe("comment mention records", () => {
  it("auto-approves criticism but queues a direct personal attack in production", async () => {
    const originalNodeEnv = process.env.NODE_ENV;
    const originalPreModeration = process.env.COMMENT_REQUIRE_PRE_MODERATION;
    const originalAutoApprove = process.env.COMMENT_AUTO_APPROVE;
    process.env.NODE_ENV = "production";
    delete process.env.COMMENT_REQUIRE_PRE_MODERATION;
    delete process.env.COMMENT_AUTO_APPROVE;

    try {
      await createLessonComment(
        "author-1",
        "lesson-1",
        "This course is completely useless and the instructor has no idea how to teach.",
        "en",
      );
      await createLessonComment(
        "author-1",
        "lesson-1",
        "You are a worthless idiot. Shut up, nobody wants to hear your nonsense.",
        "en",
      );

      const createdStatuses = prismaMock.comment.create.mock.calls.map(([args]) => args.data.status);
      expect(createdStatuses).toEqual(["APPROVED", "PENDING"]);
      expect(prismaMock.commentModerationAction.create.mock.calls[0]?.[0].data.reason)
        .toBe("Auto-approved: passed content safety filters");
      expect(prismaMock.commentModerationAction.create.mock.calls[1]?.[0].data.reason)
        .toMatch(/personal insults or harassment/iu);
    } finally {
      if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = originalNodeEnv;
      if (originalPreModeration === undefined) delete process.env.COMMENT_REQUIRE_PRE_MODERATION;
      else process.env.COMMENT_REQUIRE_PRE_MODERATION = originalPreModeration;
      if (originalAutoApprove === undefined) delete process.env.COMMENT_AUTO_APPROVE;
      else process.env.COMMENT_AUTO_APPROVE = originalAutoApprove;
    }
  });

  it("stores resolved @mentions with a new moderated comment", async () => {
    await createLessonComment(
      "author-1",
      "lesson-1",
      "Thanks @Alice",
      "en",
    );

    const [lockQuery] = prismaMock.$queryRaw.mock.calls[0] as [
      TemplateStringsArray,
      ...unknown[],
    ];

    expect(lockQuery.join("")).toMatch(
      /pg_advisory_xact_lock.*::text/su,
    );

    expect(prismaMock.comment.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          mentions: {
            create: [{ userId: "alice-id" }],
          },
        }),
      }),
    );
  });

  it.each([
    "Hello @Alice",
    "Thanks,@Alice",
    "Hello!@Alice",
    "Great.@Alice",
    "Thanks;@Alice",
    "(@Alice",
  ])("resolves mentions after supported boundaries in %s", async (content) => {
    await createLessonComment("author-1", "lesson-1", content, "en");

    expect(prismaMock.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          username: { in: ["Alice"], mode: "insensitive" },
        }),
      }),
    );
  });

  it.each([
    ["Contact alice@example.com", []],
    ["Contact first.last@example.com", []],
    ["Contact word_@Alice", []],
    ["Great.@Alice", ["Alice"]],
  ])("parses backend mention boundaries consistently in %s", (content, expected) => {
    expect(extractMentionUsernames(content)).toEqual(expected);
  });

  it("replaces mention recipients when an editable comment changes", async () => {
    await editLessonComment(
      "author-1",
      "comment-1",
      "Updated for @Alice",
      "en",
    );

    expect(prismaMock.commentMention.deleteMany).toHaveBeenCalledWith({
      where: { commentId: "comment-1" },
    });

    expect(prismaMock.commentMention.createMany).toHaveBeenCalledWith({
      data: [
        {
          commentId: "comment-1",
          userId: "alice-id",
        },
      ],
    });

    expect(prismaMock.commentRevision.create).toHaveBeenCalledWith({
      data: {
        commentId: "comment-1",
        editorId: "author-1",
        content: "Old text",
        language: "en",
      },
    });

    expect(prismaMock.comment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "comment-1",
          userId: "author-1",
          revisionVersion: 0,
        },
        data: expect.objectContaining({
          content: "Updated for @Alice",
          status: "PENDING",
        }),
      }),
    );
  });

  it("returns a conflict when the comment changed after it was loaded", async () => {
    prismaMock.comment.updateMany.mockResolvedValue({ count: 0 });

    await expect(
      editLessonComment(
        "author-1",
        "comment-1",
        "Updated text",
        "en",
      ),
    ).rejects.toMatchObject({
      statusCode: 409,
      message:
        "Comment changed while you were editing. Reload and try again.",
    });

    expect(prismaMock.commentRevision.create).not.toHaveBeenCalled();
    expect(prismaMock.commentMention.deleteMany).not.toHaveBeenCalled();
    expect(
      prismaMock.commentModerationAction.create,
    ).not.toHaveBeenCalled();
  });

  it("allows an author edit within the 15-minute window and sends the change back for moderation", async () => {
    prismaMock.comment.findUnique.mockResolvedValue({
      id: "comment-1",
      userId: "author-1",
      deletedAt: null,
      createdAt: new Date(Date.now() - 5 * 60_000),
      updatedAt: new Date(),
      revisionVersion: 0,
      content: "Old text",
      language: "en",
    });

    await expect(
      editLessonComment(
        "author-1",
        "comment-1",
        "Updated text",
        "en",
      ),
    ).resolves.toEqual(createdComment);

    expect(prismaMock.comment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          content: "Updated text",
          status: "PENDING",
        }),
      }),
    );

    expect(
      prismaMock.commentModerationAction.create,
    ).toHaveBeenCalledWith({
      data: {
        commentId: "comment-1",
        actorId: "author-1",
        action: "PENDING",
        reason: "Edited comment requires review",
      },
    });
  });

  it("rejects an author edit when the 15-minute edit window has expired", async () => {
    prismaMock.comment.findUnique.mockResolvedValue({
      id: "comment-1",
      userId: "author-1",
      deletedAt: null,
      createdAt: new Date(Date.now() - 20 * 60_000),
      updatedAt: new Date(),
      revisionVersion: 0,
      content: "Old text",
      language: "en",
    });

    await expect(
      editLessonComment(
        "author-1",
        "comment-1",
        "Updated text",
        "en",
      ),
    ).rejects.toMatchObject({
      statusCode: 403,
      message: "Comments can only be edited within 15 minutes of posting.",
    });

    expect(prismaMock.comment.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.commentRevision.create).not.toHaveBeenCalled();
  });

  it("does not allow another user to edit the comment", async () => {
    await expect(
      editLessonComment(
        "other-user",
        "comment-1",
        "Updated text",
        "en",
      ),
    ).rejects.toMatchObject({
      statusCode: 403,
    });

    expect(prismaMock.comment.updateMany).not.toHaveBeenCalled();
  });

  it("scopes mention lookups to lesson participants or admins and ignores email addresses", async () => {
    await createLessonComment(
      "author-1",
      "lesson-1",
      "Email test@bob_fake.com but ask @alice please",
      "en",
    );

    expect(prismaMock.user.findMany).toHaveBeenCalledWith({
      where: {
        username: { in: ["alice"], mode: "insensitive" },
        OR: [
          { enrollments: { some: { course: { lessons: { some: { id: "lesson-1" } } } } } },
          { role: "ADMIN" },
        ],
      },
      select: { id: true },
    });
  });

  it("requires parent comments to be APPROVED before accepting replies", async () => {
    prismaMock.comment.findFirst.mockResolvedValueOnce(null);

    await expect(
      createLessonComment("author-1", "lesson-1", "Replying to pending", "en", "pending-comment-1"),
    ).rejects.toMatchObject({
      statusCode: 404,
      message: "Reply target not found for this lesson.",
    });

    expect(prismaMock.comment.findFirst).toHaveBeenCalledWith({
      where: { id: "pending-comment-1", lessonId: "lesson-1", deletedAt: null, status: "APPROVED" },
      select: { id: true, parentId: true },
    });
  });
});
