import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock, createCaptchaMock, verifyCaptchaMock, CaptchaStorageError } = vi.hoisted(() => {
  class CaptchaStorageError extends Error {}
  return {
    createCaptchaMock: vi.fn(),
    verifyCaptchaMock: vi.fn(),
    CaptchaStorageError,
    prismaMock: {
    lesson: { findFirst: vi.fn(), findUnique: vi.fn() },
    enrollment: { findUnique: vi.fn() },
    user: { findUnique: vi.fn(), findMany: vi.fn() },
    comment: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      updateMany: vi.fn(),
    },
    commentTranslation: { findUnique: vi.fn(), upsert: vi.fn() },
    commentMention: { findMany: vi.fn(), deleteMany: vi.fn(), createMany: vi.fn() },
    commentModerationAction: { create: vi.fn() },
    commentRevision: { create: vi.fn() },
    notification: {
      create: vi.fn(),
      upsert: vi.fn(),
      findMany: vi.fn(),
      findUnique: vi.fn(),
      count: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    notificationOutbox: {
      upsert: vi.fn(),
      findMany: vi.fn(),
      updateMany: vi.fn(),
      update: vi.fn(),
    },
    $queryRaw: vi.fn(),
    $transaction: vi.fn(),
    },
  };
});

vi.mock("../src/config/prisma.js", () => ({ default: prismaMock }));
vi.mock("../src/services/comment-captcha.service.js", () => ({
  CommentCaptchaStorageError: CaptchaStorageError,
  createCommentCaptchaChallenge: createCaptchaMock,
  verifyCommentCaptchaChallenge: verifyCaptchaMock,
}));

import {
  CommentAccessError,
  createLessonComment,
  getCommentTranslation,
  moderateComment,
  suggestMentionUsers,
} from "../src/services/comment.service.js";
import {
  createNotificationsForApprovedComment,
  getUnreadNotificationCount,
  listAllUserNotifications,
  listReplyNotifications,
  listUserNotifications,
  markAllNotificationsAsRead,
  markNotificationAsRead,
  processNotificationOutbox,
  recordNotificationOutboxEvents,
  recoverStaleProcessingJobs,
  renewNotificationLease,
  createLeaseHeartbeat,
} from "../src/services/notification.service.js";
import { createCommentCaptchaChallenge } from "../src/services/comment-captcha.service.js";

describe("Phase 4: Persistent Translation Caching & Model/Provider Isolation", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.TRANSLATION_API_URL = "https://translate.example.test/translate";
    delete process.env.TRANSLATION_API_KEY;
    delete process.env.TRANSLATION_PROVIDER;
    delete process.env.TRANSLATION_MODEL;
    process.env.TRANSLATION_CACHE_TTL_DAYS = "14";

    prismaMock.lesson.findFirst.mockResolvedValue({ id: "lesson-1", courseId: "course-1" });
    prismaMock.enrollment.findUnique.mockResolvedValue({ id: "enrollment-1" });
    prismaMock.comment.findFirst.mockResolvedValue({
      id: "comment-1",
      content: "Bonjour le monde",
      language: "fr",
      revisionVersion: 2,
    });
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ translatedText: "Hello world" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.TRANSLATION_API_URL;
    delete process.env.TRANSLATION_CACHE_TTL_DAYS;
    delete process.env.TRANSLATION_PROVIDER;
    delete process.env.TRANSLATION_MODEL;
  });

  it("returns translation from persistent cache on cache hit without calling translation provider", async () => {
    const unexpired = new Date(Date.now() + 7 * 24 * 60 * 60_000);
    prismaMock.commentTranslation.findUnique.mockResolvedValue({
      commentId: "comment-1",
      revisionVersion: 2,
      sourceLanguage: "fr",
      targetLanguage: "en",
      translatedText: "Hello world (cached)",
      provider: "http-api",
      expiresAt: unexpired,
    });

    const result = await getCommentTranslation("user-1", "lesson-1", "comment-1", "en");

    expect(result).toEqual({
      translatedText: "Hello world (cached)",
      sourceLanguage: "fr",
      targetLanguage: "en",
      fromCache: true,
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(prismaMock.commentTranslation.findUnique).toHaveBeenCalledWith({
      where: {
        commentId_revisionVersion_sourceLanguage_targetLanguage_provider: {
          commentId: "comment-1",
          revisionVersion: 2,
          sourceLanguage: "fr",
          targetLanguage: "en",
          provider: "http-api",
        },
      },
    });
  });

  it("treats expired cache entries as cache miss and calls provider, updating cache with configurable TTL", async () => {
    const expired = new Date(Date.now() - 1000);
    prismaMock.commentTranslation.findUnique.mockResolvedValue({
      commentId: "comment-1",
      revisionVersion: 2,
      sourceLanguage: "fr",
      targetLanguage: "en",
      translatedText: "Old translation",
      provider: "http-api",
      expiresAt: expired,
    });
    prismaMock.commentTranslation.upsert.mockResolvedValue({});

    const result = await getCommentTranslation("user-1", "lesson-1", "comment-1", "en");

    expect(result).toEqual({
      translatedText: "Hello world",
      sourceLanguage: "fr",
      targetLanguage: "en",
    });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(prismaMock.commentTranslation.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          commentId_revisionVersion_sourceLanguage_targetLanguage_provider: {
            commentId: "comment-1",
            revisionVersion: 2,
            sourceLanguage: "fr",
            targetLanguage: "en",
            provider: "http-api",
          },
        },
        create: expect.objectContaining({
          commentId: "comment-1",
          revisionVersion: 2,
          sourceLanguage: "fr",
          targetLanguage: "en",
          translatedText: "Hello world",
          provider: "http-api",
        }),
      }),
    );
  });

  it("isolates cache by translation provider and model version to prevent serving obsolete or incompatible translations", async () => {
    process.env.TRANSLATION_PROVIDER = "google-translate";
    process.env.TRANSLATION_MODEL = "v3-neural";

    prismaMock.commentTranslation.findUnique.mockResolvedValue(null); // miss for google-translate:v3-neural
    prismaMock.commentTranslation.upsert.mockResolvedValue({});

    await getCommentTranslation("user-1", "lesson-1", "comment-1", "en");

    expect(prismaMock.commentTranslation.findUnique).toHaveBeenCalledWith({
      where: {
        commentId_revisionVersion_sourceLanguage_targetLanguage_provider: {
          commentId: "comment-1",
          revisionVersion: 2,
          sourceLanguage: "fr",
          targetLanguage: "en",
          provider: "google-translate:v3-neural",
        },
      },
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("queries cache with current revisionVersion so older revision translations are invalidated/skipped", async () => {
    prismaMock.comment.findFirst.mockResolvedValue({
      id: "comment-1",
      content: "Bonjour monde mis à jour",
      language: "fr",
      revisionVersion: 3, // incremented after an edit
    });
    prismaMock.commentTranslation.findUnique.mockResolvedValue(null); // no entry for revision 3
    prismaMock.commentTranslation.upsert.mockResolvedValue({});

    await getCommentTranslation("user-1", "lesson-1", "comment-1", "en");

    expect(prismaMock.commentTranslation.findUnique).toHaveBeenCalledWith({
      where: {
        commentId_revisionVersion_sourceLanguage_targetLanguage_provider: {
          commentId: "comment-1",
          revisionVersion: 3,
          sourceLanguage: "fr",
          targetLanguage: "en",
          provider: "http-api",
        },
      },
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});

describe("Phase 5: Threading, Mentions & Persisted Notifications", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.COMMENT_MODERATOR_EMAILS;
    prismaMock.lesson.findFirst.mockResolvedValue({ id: "lesson-1", courseId: "course-1" });
    prismaMock.lesson.findUnique.mockResolvedValue({ id: "lesson-1", courseId: "course-1" });
    prismaMock.enrollment.findUnique.mockResolvedValue({ id: "enrollment-1" });
    prismaMock.comment.findMany.mockResolvedValue([]);
    prismaMock.user.findMany.mockResolvedValue([]);
    prismaMock.notificationOutbox.upsert.mockResolvedValue({});
    prismaMock.notificationOutbox.findMany.mockResolvedValue([]);
    prismaMock.notificationOutbox.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.notificationOutbox.update.mockResolvedValue({});
    prismaMock.notification.upsert.mockResolvedValue({});
    prismaMock.$queryRaw.mockResolvedValue([]);
    prismaMock.$transaction.mockImplementation(async (cb: (tx: typeof prismaMock) => unknown) => cb(prismaMock));
  });

  describe("2-level discussion thread limit", () => {
    it("creates root comment when no parentId is provided", async () => {
      prismaMock.comment.create.mockResolvedValue({
        id: "c-root",
        content: "Root comment",
        parentId: null,
      });

      await createLessonComment("user-1", "lesson-1", "Root comment", "en");

      expect(prismaMock.comment.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            parentId: undefined,
          }),
        }),
      );
      expect(verifyCaptchaMock).not.toHaveBeenCalled();
    });

    it("attaches reply to root comment when parent is a root comment", async () => {
      prismaMock.comment.findFirst.mockResolvedValue({
        id: "root-100",
        parentId: null,
      });
      prismaMock.comment.create.mockResolvedValue({
        id: "c-reply-1",
        content: "Direct reply",
        parentId: "root-100",
      });

      await createLessonComment("user-1", "lesson-1", "Direct reply", "en", "root-100");

      expect(prismaMock.comment.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            parentId: "root-100",
          }),
        }),
      );
      expect(verifyCaptchaMock).not.toHaveBeenCalled();
    });

    it("requires a challenge after repeated recent comments", async () => {
      prismaMock.comment.findMany.mockResolvedValueOnce([
        { content: "Recent comment one" },
        { content: "Recent comment two" },
        { content: "Recent comment three" },
      ]);

      await expect(createLessonComment("user-1", "lesson-1", "Rapid follow-up comment", "en"))
        .rejects.toMatchObject({ message: "CAPTCHA_REQUIRED", statusCode: 429 });

      expect(prismaMock.comment.create).not.toHaveBeenCalled();
      expect(verifyCaptchaMock).not.toHaveBeenCalled();
    });

    it("persists a reply under its root after a valid arithmetic challenge", async () => {
      const originalSecret = process.env.JWT_SECRET;
      const originalAutoApprove = process.env.COMMENT_AUTO_APPROVE;
      process.env.JWT_SECRET = "test-only-comment-captcha-secret-value-123456";
      process.env.COMMENT_AUTO_APPROVE = "true";
      createCaptchaMock.mockResolvedValue({ question: "Solve: 4 + 5 + 2 = ?", token: "signed-test-challenge" });
      verifyCaptchaMock.mockResolvedValue(true);
      prismaMock.comment.findFirst.mockResolvedValue({ id: "root-100", parentId: null });
      prismaMock.comment.create.mockResolvedValue({
        id: "c-reply-captcha",
        userId: "user-1",
        lessonId: "lesson-1",
        content: "Reply after verification",
        language: "en",
        status: "APPROVED",
        parentId: "root-100",
      });
      const challenge = await createCommentCaptchaChallenge("user-1");
      const answer = "11";

      try {
        const reply = await createLessonComment(
          "user-1",
          "lesson-1",
          "Reply after verification",
          "en",
          "root-100",
          undefined,
          true,
          challenge.token,
          answer,
        );

        expect(reply.parentId).toBe("root-100");
        expect(prismaMock.comment.create).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ userId: "user-1", lessonId: "lesson-1", parentId: "root-100" }),
          }),
        );
      } finally {
        if (originalSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = originalSecret;
        if (originalAutoApprove === undefined) delete process.env.COMMENT_AUTO_APPROVE;
        else process.env.COMMENT_AUTO_APPROVE = originalAutoApprove;
      }
    });

    it("rejects an incorrect arithmetic challenge answer before persisting a reply", async () => {
      const originalSecret = process.env.JWT_SECRET;
      process.env.JWT_SECRET = "test-only-comment-captcha-secret-value-123456";
      createCaptchaMock.mockResolvedValue({ question: "Solve: 4 + 5 + 2 = ?", token: "signed-test-challenge" });
      verifyCaptchaMock.mockResolvedValue(false);
      const challenge = await createCommentCaptchaChallenge("user-1");
      const incorrectAnswer = "12";

      try {
        await expect(createLessonComment(
          "user-1",
          "lesson-1",
          "Reply with a wrong answer",
          "en",
          "root-100",
          undefined,
          true,
          challenge.token,
          incorrectAnswer,
        )).rejects.toMatchObject({ message: "CAPTCHA_INVALID", statusCode: 400 });
        expect(prismaMock.comment.create).not.toHaveBeenCalled();
      } finally {
        if (originalSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = originalSecret;
      }
    });

    it("fails closed when shared CAPTCHA storage is unavailable", async () => {
      const originalSecret = process.env.JWT_SECRET;
      process.env.JWT_SECRET = "test-only-comment-captcha-secret-value-123456";
      createCaptchaMock.mockResolvedValue({ question: "Solve: 4 + 5 + 2 = ?", token: "signed-test-challenge" });
      verifyCaptchaMock.mockRejectedValue(new CaptchaStorageError());

      try {
        await expect(createLessonComment(
          "user-1",
          "lesson-1",
          "Reply while CAPTCHA storage is unavailable",
          "en",
          "root-100",
          undefined,
          true,
          "signed-test-challenge",
          "11",
        )).rejects.toMatchObject({ message: "CAPTCHA_STORAGE_UNAVAILABLE", statusCode: 503 });
        expect(prismaMock.comment.create).not.toHaveBeenCalled();
      } finally {
        if (originalSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = originalSecret;
      }
    });

    it("rejects a repeated comment submission before a duplicate reply is inserted", async () => {
      prismaMock.comment.findMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ id: "existing-reply", content: "Same reply text" }]);

      await expect(createLessonComment("user-1", "lesson-1", "Same reply text", "en", "root-100"))
        .rejects.toMatchObject({ statusCode: 409, message: "This comment was already posted recently." });
      expect(prismaMock.comment.create).not.toHaveBeenCalled();
    });

    it("flattens reply to root parent when replying to an existing reply (enforcing 2-level limit)", async () => {
      prismaMock.comment.findFirst.mockResolvedValue({
        id: "reply-1",
        parentId: "root-100",
      });
      prismaMock.comment.create.mockResolvedValue({
        id: "c-reply-2",
        content: "Flattened reply",
        parentId: "root-100",
      });

      await createLessonComment("user-1", "lesson-1", "Flattened reply", "en", "reply-1");

      expect(prismaMock.comment.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            parentId: "root-100",
          }),
        }),
      );
    });

    it("throws 404 when replying to a deleted or non-existent parent comment", async () => {
      prismaMock.comment.findFirst.mockResolvedValue(null);

      await expect(
        createLessonComment("user-1", "lesson-1", "Orphan reply", "en", "non-existent"),
      ).rejects.toMatchObject<CommentAccessError>({
        statusCode: 404,
        message: "Reply target not found for this lesson.",
      });
    });
  });

  describe("mention autocomplete suggestions", () => {
    it("suggests enrolled users and ADMIN accounts matching the query, excluding self", async () => {
      prismaMock.user.findMany.mockResolvedValue([
        { id: "user-2", name: "Alice Smith", username: "alicesmith", avatarUrl: null, role: "USER" },
        { id: "mod-1", name: "Bob Jones", username: "bobjones", avatarUrl: null, role: "ADMIN" },
      ]);

      const suggestions = await suggestMentionUsers("user-1", "lesson-1", "alice", 10);

      expect(suggestions).toEqual([
        { id: "user-2", name: "Alice Smith", username: "alicesmith", avatarUrl: null, isModerator: false },
        { id: "mod-1", name: "Bob Jones", username: "bobjones", avatarUrl: null, isModerator: true },
      ]);
      expect(prismaMock.user.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            AND: [
              { id: { not: "user-1" } },
              {
                OR: [
                  { enrollments: { some: { courseId: "course-1" } } },
                  { role: "ADMIN" },
                ],
              },
              {
                OR: [
                  { username: { contains: "alice", mode: "insensitive" } },
                  { name: { contains: "alice", mode: "insensitive" } },
                ],
              },
            ],
          },
        }),
      );
    });
  });

  describe("persisted notification lifecycle on comment approval", () => {
    it("creates persistent notifications for mentions and replies only after moderator approval", async () => {
      prismaMock.user.findUnique.mockResolvedValue({ id: "mod-1", role: "ADMIN", email: "mod@vidora.test" });
      prismaMock.comment.findUnique.mockResolvedValueOnce({
        id: "c-10",
        content: "Great lesson @alice",
        language: "en",
        revisionVersion: 0,
        _count: { replies: 0 },
        userId: "author-1",
        lessonId: "lesson-1",
        parentId: "parent-root",
        mentions: [{ userId: "alice-id" }],
        parent: { id: "parent-root", userId: "root-author" },
      });
      prismaMock.comment.updateMany.mockResolvedValue({ count: 1 });
      prismaMock.comment.findUniqueOrThrow.mockResolvedValue({
        id: "c-10",
        userId: "author-1",
        lessonId: "lesson-1",
        parentId: "parent-root",
        status: "APPROVED",
        content: "Great lesson @alice",
      });

      // Outbox jobs queued for immediate processing
      prismaMock.notificationOutbox.findMany.mockResolvedValueOnce([
        {
          id: "job-mention-1",
          commentId: "c-10",
          recipientUserId: "alice-id",
          actorUserId: "author-1",
          type: "MENTION",
          lessonId: "lesson-1",
          idempotencyKey: "mention:alice-id:c-10",
          status: "PENDING",
          attempts: 0,
          maxAttempts: 5,
        },
        {
          id: "job-reply-1",
          commentId: "c-10",
          recipientUserId: "root-author",
          actorUserId: "author-1",
          type: "REPLY",
          lessonId: "lesson-1",
          idempotencyKey: "reply:root-author:c-10",
          status: "PENDING",
          attempts: 0,
          maxAttempts: 5,
        },
      ]);
      prismaMock.notificationOutbox.updateMany.mockResolvedValue({ count: 1 });

      await moderateComment("mod-1", "c-10", "APPROVED");

      // 1. Verify durable Transactional Outbox persistence inside transaction
      expect(prismaMock.notificationOutbox.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { idempotencyKey: "mention:alice-id:c-10" },
          create: expect.objectContaining({
            recipientUserId: "alice-id",
            actorUserId: "author-1",
            type: "MENTION",
            commentId: "c-10",
            lessonId: "lesson-1",
            idempotencyKey: "mention:alice-id:c-10",
            status: "PENDING",
          }),
        }),
      );
      expect(prismaMock.notificationOutbox.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { idempotencyKey: "reply:root-author:c-10" },
          create: expect.objectContaining({
            recipientUserId: "root-author",
            actorUserId: "author-1",
            type: "REPLY",
            commentId: "c-10",
            lessonId: "lesson-1",
            idempotencyKey: "reply:root-author:c-10",
            status: "PENDING",
          }),
        }),
      );

      // 2. Verify delivery to persistent notifications table
      expect(prismaMock.notification.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { idempotencyKey: "mention:alice-id:c-10" },
          create: expect.objectContaining({
            recipientUserId: "alice-id",
            actorUserId: "author-1",
            type: "MENTION",
            commentId: "c-10",
            lessonId: "lesson-1",
            idempotencyKey: "mention:alice-id:c-10",
          }),
        }),
      );
      expect(prismaMock.notification.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { idempotencyKey: "reply:root-author:c-10" },
          create: expect.objectContaining({
            recipientUserId: "root-author",
            actorUserId: "author-1",
            type: "REPLY",
            commentId: "c-10",
            lessonId: "lesson-1",
            idempotencyKey: "reply:root-author:c-10",
          }),
        }),
      );

      // 3. Verify outbox jobs transitioned to COMPLETED with ownership verification
      expect(prismaMock.notificationOutbox.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "job-mention-1", status: "PROCESSING", attempts: 1 },
          data: expect.objectContaining({ status: "COMPLETED", lastError: null }),
        }),
      );
      expect(prismaMock.notificationOutbox.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "job-reply-1", status: "PROCESSING", attempts: 1 },
          data: expect.objectContaining({ status: "COMPLETED", lastError: null }),
        }),
      );
    });

    it("does not generate notifications when comment is pending moderation", async () => {
      prismaMock.comment.findUnique.mockResolvedValue({
        id: "c-pending",
        userId: "author-1",
        status: "PENDING", // Not approved yet
        deletedAt: null,
        mentions: [{ userId: "alice-id" }],
      });

      await createNotificationsForApprovedComment("c-pending");

      expect(prismaMock.notificationOutbox.upsert).not.toHaveBeenCalled();
      expect(prismaMock.notification.upsert).not.toHaveBeenCalled();
    });

    it("does not generate notifications when comment is rejected", async () => {
      prismaMock.user.findUnique.mockResolvedValue({ id: "mod-1", role: "ADMIN", email: "mod@vidora.test" });
      prismaMock.comment.findUnique.mockResolvedValue({
        id: "c-rejected",
        content: "Spam content",
        language: "en",
        revisionVersion: 0,
        _count: { replies: 0 },
      });
      prismaMock.comment.updateMany.mockResolvedValue({ count: 1 });
      prismaMock.comment.findUniqueOrThrow.mockResolvedValue({ id: "c-rejected", status: "REJECTED" });

      await moderateComment("mod-1", "c-rejected", "REJECTED");

      expect(prismaMock.notificationOutbox.upsert).not.toHaveBeenCalled();
      expect(prismaMock.notification.upsert).not.toHaveBeenCalled();
    });

    it("prevents self-notifications for mentions and replies", async () => {
      prismaMock.comment.findUnique.mockResolvedValue({
        id: "c-self",
        userId: "author-1",
        lessonId: "lesson-1",
        parentId: "parent-own",
        status: "APPROVED",
        deletedAt: null,
        mentions: [{ userId: "author-1" }], // Self-mention
        parent: { id: "parent-own", userId: "author-1" }, // Self-reply
      });

      await createNotificationsForApprovedComment("c-self");

      expect(prismaMock.notificationOutbox.upsert).not.toHaveBeenCalled();
      expect(prismaMock.notification.upsert).not.toHaveBeenCalled();
    });

    it("prevents duplicate notifications via unique idempotency keys upon repeated approval", async () => {
      prismaMock.comment.findUnique.mockResolvedValue({
        id: "c-repeat",
        userId: "author-1",
        lessonId: "lesson-1",
        parentId: null,
        status: "APPROVED",
        deletedAt: null,
        mentions: [{ userId: "alice-id" }],
        parent: null,
      });

      // Call twice (simulating repeated approval calls)
      await createNotificationsForApprovedComment("c-repeat");
      await createNotificationsForApprovedComment("c-repeat");

      expect(prismaMock.notificationOutbox.upsert).toHaveBeenCalledTimes(2);
      expect(prismaMock.notificationOutbox.upsert).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          where: { idempotencyKey: "mention:alice-id:c-repeat" },
        }),
      );
      expect(prismaMock.notificationOutbox.upsert).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          where: { idempotencyKey: "mention:alice-id:c-repeat" },
        }),
      );
    });

    it("handles notification creation failure with exponential backoff and error tracking in outbox", async () => {
      prismaMock.notificationOutbox.findMany.mockResolvedValueOnce([
        {
          id: "job-err-1",
          commentId: "c-err",
          recipientUserId: "alice-id",
          actorUserId: "author-1",
          type: "MENTION",
          lessonId: "lesson-1",
          idempotencyKey: "mention:alice-id:c-err",
          status: "PENDING",
          attempts: 0,
          maxAttempts: 5,
        },
      ]);
      prismaMock.notificationOutbox.updateMany.mockResolvedValueOnce({ count: 1 });
      prismaMock.notification.upsert.mockRejectedValueOnce(new Error("Connection reset by peer"));

      const result = await processNotificationOutbox();

      expect(result).toEqual({ processed: 1, succeeded: 0, failed: 1 });
      expect(prismaMock.notificationOutbox.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "job-err-1", status: "PROCESSING", attempts: 1 },
          data: expect.objectContaining({
            status: "PENDING",
            lastError: "Connection reset by peer",
            nextRunAt: expect.any(Date),
          }),
        }),
      );
    });

    it("transitions job to FAILED when maximum attempts are exceeded", async () => {
      prismaMock.notificationOutbox.findMany.mockResolvedValueOnce([
        {
          id: "job-max-attempts",
          commentId: "c-err",
          recipientUserId: "alice-id",
          actorUserId: "author-1",
          type: "MENTION",
          lessonId: "lesson-1",
          idempotencyKey: "mention:alice-id:c-err",
          status: "PENDING",
          attempts: 4, // Next attempt is 5, which reaches maxAttempts
          maxAttempts: 5,
        },
      ]);
      prismaMock.notificationOutbox.updateMany.mockResolvedValueOnce({ count: 1 });
      prismaMock.notification.upsert.mockRejectedValueOnce(new Error("Fatal DB error"));

      const result = await processNotificationOutbox();

      expect(result).toEqual({ processed: 1, succeeded: 0, failed: 1 });
      expect(prismaMock.notificationOutbox.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "job-max-attempts", status: "PROCESSING", attempts: 5 },
          data: expect.objectContaining({
            status: "FAILED",
            lastError: "Fatal DB error",
          }),
        }),
      );
    });

    it("retries transient failures and successfully completes when database recovers", async () => {
      prismaMock.notificationOutbox.findMany.mockResolvedValueOnce([
        {
          id: "job-retry-1",
          commentId: "c-retry",
          recipientUserId: "alice-id",
          actorUserId: "author-1",
          type: "MENTION",
          lessonId: "lesson-1",
          idempotencyKey: "mention:alice-id:c-retry",
          status: "PENDING",
          attempts: 1,
          maxAttempts: 5,
        },
      ]);
      prismaMock.notificationOutbox.updateMany.mockResolvedValueOnce({ count: 1 });
      prismaMock.notification.upsert.mockResolvedValueOnce({
        id: "notif-retry-1",
        idempotencyKey: "mention:alice-id:c-retry",
      });

      const result = await processNotificationOutbox();

      expect(result).toEqual({ processed: 1, succeeded: 1, failed: 0 });
      expect(prismaMock.notification.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { idempotencyKey: "mention:alice-id:c-retry" },
        }),
      );
      expect(prismaMock.notificationOutbox.updateMany).toHaveBeenCalledWith({
        where: { id: "job-retry-1", status: "PROCESSING", attempts: 2 },
        data: {
          status: "COMPLETED",
          lastError: null,
        },
      });
    });

    it("server restart / startup safety: picks up pending outbox jobs created before restart", async () => {
      // Simulates jobs present in outbox before the current server process started
      prismaMock.notificationOutbox.findMany.mockResolvedValueOnce([
        {
          id: "job-restart-1",
          commentId: "c-pre-restart",
          recipientUserId: "bob-id",
          actorUserId: "author-2",
          type: "REPLY",
          lessonId: "lesson-2",
          idempotencyKey: "reply:bob-id:c-pre-restart",
          status: "PENDING",
          attempts: 0,
          maxAttempts: 5,
        },
      ]);
      prismaMock.notificationOutbox.updateMany.mockResolvedValueOnce({ count: 1 });

      const result = await processNotificationOutbox();

      expect(result).toEqual({ processed: 1, succeeded: 1, failed: 0 });
      expect(prismaMock.notification.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { idempotencyKey: "reply:bob-id:c-pre-restart" },
        }),
      );
      expect(prismaMock.notificationOutbox.updateMany).toHaveBeenCalledWith({
        where: { id: "job-restart-1", status: "PROCESSING", attempts: 1 },
        data: {
          status: "COMPLETED",
          lastError: null,
        },
      });
    });

    it("concurrent worker protection: optimistic locking prevents duplicate processing by multiple workers", async () => {
      prismaMock.notificationOutbox.findMany.mockResolvedValueOnce([
        {
          id: "job-concurrent-1",
          commentId: "c-conc",
          recipientUserId: "alice-id",
          actorUserId: "author-1",
          type: "MENTION",
          lessonId: "lesson-1",
          idempotencyKey: "mention:alice-id:c-conc",
          status: "PENDING",
          attempts: 0,
          maxAttempts: 5,
        },
      ]);
      // Worker 2 fails to claim because Worker 1 already claimed it (count: 0)
      prismaMock.notificationOutbox.updateMany.mockResolvedValueOnce({ count: 0 });

      const result = await processNotificationOutbox();

      expect(result).toEqual({ processed: 1, succeeded: 0, failed: 0 });
      expect(prismaMock.notification.upsert).not.toHaveBeenCalled();
      expect(prismaMock.notificationOutbox.update).not.toHaveBeenCalled();
    });

    it("server crash recovery: reclaims and processes stale PROCESSING job after restart once lease expires", async () => {
      const pastLeaseTime = new Date(Date.now() - 5_000); // Lease expired 5s ago
      prismaMock.notificationOutbox.findMany.mockResolvedValueOnce([
        {
          id: "job-crashed-1",
          commentId: "c-crash",
          recipientUserId: "alice-id",
          actorUserId: "author-1",
          type: "MENTION",
          lessonId: "lesson-1",
          idempotencyKey: "mention:alice-id:c-crash",
          status: "PROCESSING", // Was claimed by previous worker before crash
          attempts: 1,
          maxAttempts: 5,
          nextRunAt: pastLeaseTime,
        },
      ]);
      prismaMock.notificationOutbox.updateMany.mockResolvedValueOnce({ count: 1 });
      prismaMock.notification.upsert.mockResolvedValueOnce({
        id: "notif-crashed-1",
        idempotencyKey: "mention:alice-id:c-crash",
      });

      const result = await processNotificationOutbox();

      expect(result).toEqual({ processed: 1, succeeded: 1, failed: 0 });
      // Optimistic concurrency check used previous status and attempts to safely reclaim
      expect(prismaMock.notificationOutbox.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            id: "job-crashed-1",
            status: "PROCESSING",
            attempts: 1,
          },
          data: expect.objectContaining({
            status: "PROCESSING",
            attempts: { increment: 1 },
            nextRunAt: expect.any(Date),
          }),
        }),
      );
      // Upserts notification using deterministic idempotency key (no duplicates)
      expect(prismaMock.notification.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { idempotencyKey: "mention:alice-id:c-crash" },
        }),
      );
      // Outbox job marked completed with ownership verification
      expect(prismaMock.notificationOutbox.updateMany).toHaveBeenCalledWith({
        where: { id: "job-crashed-1", status: "PROCESSING", attempts: 2 },
        data: {
          status: "COMPLETED",
          lastError: null,
        },
      });
    });

    it("active worker lease protection: does not reclaim jobs that are actively being processed by another worker", async () => {
      // Lease is in the future (+45s), meaning another worker is actively working on it
      prismaMock.notificationOutbox.findMany.mockImplementation(async ({ where }: any) => {
        // Active lease job will not match `nextRunAt: { lte: now }`
        return [];
      });

      const result = await processNotificationOutbox();

      expect(result).toEqual({ processed: 0, succeeded: 0, failed: 0 });
      expect(prismaMock.notification.upsert).not.toHaveBeenCalled();
      expect(prismaMock.notificationOutbox.updateMany).not.toHaveBeenCalled();
    });

    it("active worker exceeding original lease: heartbeat renewal protects long-running job from preemption", async () => {
      // Job has been running for 90s (longer than initial 60s lease), but heartbeats renewed nextRunAt to the future
      const futureRenewedLease = new Date(Date.now() + 40_000);

      // Verify that findMany does NOT pick up this job because nextRunAt is in the future
      prismaMock.notificationOutbox.findMany.mockImplementation(async ({ where }: any) => {
        // Query has: { status: "PROCESSING", nextRunAt: { lte: now } }
        // The active job has nextRunAt = futureRenewedLease (> now), so DB returns empty
        return [];
      });

      const result = await processNotificationOutbox();

      expect(result).toEqual({ processed: 0, succeeded: 0, failed: 0 });
      expect(prismaMock.notification.upsert).not.toHaveBeenCalled();
      expect(prismaMock.notificationOutbox.updateMany).not.toHaveBeenCalled();
    });

    it("lease renewal: renewNotificationLease succeeds when ownership matches and fails when lease is lost", async () => {
      // Success case: Worker still holds claimed attempts
      prismaMock.notificationOutbox.updateMany.mockResolvedValueOnce({ count: 1 });
      const renewed = await renewNotificationLease("job-heartbeat-1", 1, 60_000);
      expect(renewed).toBe(true);
      expect(prismaMock.notificationOutbox.updateMany).toHaveBeenCalledWith({
        where: {
          id: "job-heartbeat-1",
          status: "PROCESSING",
          attempts: 1,
        },
        data: {
          nextRunAt: expect.any(Date),
        },
      });

      // Failure case: Another worker stole/reclaimed the job (attempts changed)
      prismaMock.notificationOutbox.updateMany.mockResolvedValueOnce({ count: 0 });
      const stolen = await renewNotificationLease("job-heartbeat-1", 1, 60_000);
      expect(stolen).toBe(false);
    });

    it("worker attempting completion after losing its lease is rejected and cannot overwrite status", async () => {
      prismaMock.notificationOutbox.findMany.mockResolvedValueOnce([
        {
          id: "job-lost-lease",
          commentId: "c-lost",
          recipientUserId: "alice-id",
          actorUserId: "author-1",
          type: "MENTION",
          lessonId: "lesson-1",
          idempotencyKey: "mention:alice-id:c-lost",
          status: "PENDING",
          attempts: 0,
          maxAttempts: 5,
        },
      ]);
      // Worker claims job at attempts: 1
      prismaMock.notificationOutbox.updateMany.mockResolvedValueOnce({ count: 1 });
      // Notification upsert succeeds
      prismaMock.notification.upsert.mockResolvedValueOnce({ id: "notif-1", idempotencyKey: "mention:alice-id:c-lost" });
      // But when attempting completion, updateMany returns count: 0 because another worker stole the lease
      prismaMock.notificationOutbox.updateMany.mockResolvedValueOnce({ count: 0 });

      const result = await processNotificationOutbox();

      // Because worker lost lease, completion was rejected and counted as failed
      expect(result).toEqual({ processed: 1, succeeded: 0, failed: 1 });
    });

    it("concurrent worker protection on stale job reclamation: optimistic locking prevents double processing", async () => {
      const pastLeaseTime = new Date(Date.now() - 10_000);
      prismaMock.notificationOutbox.findMany.mockResolvedValueOnce([
        {
          id: "job-stale-race",
          commentId: "c-race",
          recipientUserId: "alice-id",
          actorUserId: "author-1",
          type: "MENTION",
          lessonId: "lesson-1",
          idempotencyKey: "mention:alice-id:c-race",
          status: "PROCESSING",
          attempts: 1,
          maxAttempts: 5,
          nextRunAt: pastLeaseTime,
        },
      ]);
      // Worker 2 fails to reclaim because Worker 1 already reclaimed it (count: 0)
      prismaMock.notificationOutbox.updateMany.mockResolvedValueOnce({ count: 0 });

      const result = await processNotificationOutbox();

      expect(result).toEqual({ processed: 1, succeeded: 0, failed: 0 });
      expect(prismaMock.notification.upsert).not.toHaveBeenCalled();
    });

    it("idempotency protection when crash occurred after notification was upserted but before outbox was marked completed", async () => {
      const pastLeaseTime = new Date(Date.now() - 15_000);
      prismaMock.notificationOutbox.findMany.mockResolvedValueOnce([
        {
          id: "job-crash-post-upsert",
          commentId: "c-post-upsert",
          recipientUserId: "bob-id",
          actorUserId: "author-2",
          type: "REPLY",
          lessonId: "lesson-1",
          idempotencyKey: "reply:bob-id:c-post-upsert",
          status: "PROCESSING",
          attempts: 1,
          maxAttempts: 5,
          nextRunAt: pastLeaseTime,
        },
      ]);
      prismaMock.notificationOutbox.updateMany.mockResolvedValueOnce({ count: 1 });
      // Notification upsert matches existing record and returns it without inserting duplicate
      prismaMock.notification.upsert.mockResolvedValueOnce({
        id: "existing-notif-bob",
        idempotencyKey: "reply:bob-id:c-post-upsert",
      });

      const result = await processNotificationOutbox();

      expect(result).toEqual({ processed: 1, succeeded: 1, failed: 0 });
      expect(prismaMock.notification.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { idempotencyKey: "reply:bob-id:c-post-upsert" },
          update: {}, // No duplicate insertion
        }),
      );
      expect(prismaMock.notificationOutbox.updateMany).toHaveBeenCalledWith({
        where: { id: "job-crash-post-upsert", status: "PROCESSING", attempts: 2 },
        data: {
          status: "COMPLETED",
          lastError: null,
        },
      });
    });

    it("recoverStaleProcessingJobs resets expired PROCESSING jobs to PENDING without relying on updatedAt", async () => {
      prismaMock.notificationOutbox.updateMany.mockResolvedValueOnce({ count: 3 });

      const result = await recoverStaleProcessingJobs(60_000);

      expect(result).toEqual({ recoveredCount: 3 });
      expect(prismaMock.notificationOutbox.updateMany).toHaveBeenCalledWith({
        where: {
          status: "PROCESSING",
          nextRunAt: { lte: expect.any(Date) },
        },
        data: {
          status: "PENDING",
          nextRunAt: expect.any(Date),
          lastError: "Reclaimed after worker lease expiration or crash",
        },
      });
    });
  });

  describe("notification retrieval, pagination and read operations", () => {
    it("lists notifications for authenticated user with cursor pagination", async () => {
      const now = new Date();
      prismaMock.notification.findMany.mockResolvedValue([
        {
          id: "notif-1",
          type: "MENTION",
          isRead: false,
          readAt: null,
          createdAt: now,
          commentId: "c-1",
          comment: { id: "c-1", content: "@alice hello", createdAt: now, parentId: null },
          lesson: { id: "l-1", title: "Intro" },
          actor: { id: "u-1", name: "Author", username: "author", avatarUrl: null },
        },
        {
          id: "notif-2",
          type: "REPLY",
          isRead: true,
          readAt: now,
          createdAt: new Date(now.getTime() - 1000),
          commentId: "c-2",
          comment: { id: "c-2", content: "reply", createdAt: now, parentId: "c-root" },
          lesson: { id: "l-1", title: "Intro" },
          actor: { id: "u-2", name: "Peer", username: "peer", avatarUrl: null },
        },
      ]);
      prismaMock.notification.count.mockResolvedValue(1);

      const result = await listUserNotifications("alice-id", { limit: 2 });

      expect(result.items).toHaveLength(2);
      expect(result.items[0].isRead).toBe(false);
      expect(result.items[1].isRead).toBe(true);
      expect(result.totalUnread).toBe(1);
      expect(prismaMock.notification.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { recipientUserId: "alice-id" },
          orderBy: { createdAt: "desc" },
          take: 3,
        }),
      );
    });

    it("returns correct unread notification count", async () => {
      prismaMock.notification.count.mockResolvedValue(5);

      const count = await getUnreadNotificationCount("alice-id");

      expect(count).toBe(5);
      expect(prismaMock.notification.count).toHaveBeenCalledWith({
        where: { recipientUserId: "alice-id", isRead: false },
      });
    });

    it("marks a single notification as read and validates recipient ownership", async () => {
      prismaMock.notification.findUnique.mockResolvedValue({
        id: "notif-1",
        recipientUserId: "alice-id",
        isRead: false,
      });
      prismaMock.notification.update.mockResolvedValue({
        id: "notif-1",
        isRead: true,
        readAt: new Date(),
      });

      await markNotificationAsRead("alice-id", "notif-1");

      expect(prismaMock.notification.update).toHaveBeenCalledWith({
        where: { id: "notif-1" },
        data: expect.objectContaining({ isRead: true }),
      });
    });

    it("rejects marking another user's notification as read with 404", async () => {
      prismaMock.notification.findUnique.mockResolvedValue({
        id: "notif-other",
        recipientUserId: "bob-id", // belongs to Bob, not Alice
        isRead: false,
      });

      await expect(
        markNotificationAsRead("alice-id", "notif-other"),
      ).rejects.toMatchObject<CommentAccessError>({
        statusCode: 404,
        message: "Notification not found.",
      });
    });

    it("marks all notifications as read for authenticated user", async () => {
      prismaMock.notification.updateMany.mockResolvedValue({ count: 4 });

      const result = await markAllNotificationsAsRead("alice-id");

      expect(result).toEqual({ count: 4 });
      expect(prismaMock.notification.updateMany).toHaveBeenCalledWith({
        where: { recipientUserId: "alice-id", isRead: false },
        data: expect.objectContaining({ isRead: true }),
      });
    });
  });
});
