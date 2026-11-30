import crypto from "node:crypto";
import type { Request, Response } from "express";
import { CommentStatus } from "@prisma/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inspectCommentContent } from "../src/services/commentSafety.js";

const {
  prismaMock,
  recordNotificationOutboxEventsMock,
  processNotificationOutboxMock,
} = vi.hoisted(() => {
  const txMock: Record<string, any> = {
    $queryRaw: vi.fn(),
    comment: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      create: vi.fn(),
      updateMany: vi.fn(),
    },
    commentModerationAction: {
      create: vi.fn(),
    },
    commentRevision: {
      create: vi.fn(),
    },
    commentMention: {
      deleteMany: vi.fn(),
      createMany: vi.fn(),
    },
    commentReport: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      updateMany: vi.fn(),
    },
    notificationOutbox: {
      upsert: vi.fn(),
      findMany: vi.fn(),
    },
  };
  txMock.$transaction = vi.fn(async (callback: (tx: typeof txMock) => Promise<unknown>) => callback(txMock));
  txMock.user = {
    findUnique: vi.fn(),
    findMany: vi.fn(),
  };
  txMock.lesson = {
    findFirst: vi.fn(),
    findUnique: vi.fn(),
  };
  txMock.enrollment = {
    findUnique: vi.fn(),
  };
  return {
    prismaMock: txMock,
    recordNotificationOutboxEventsMock: vi.fn(),
    processNotificationOutboxMock: vi.fn(),
  };
});

vi.mock("../src/config/prisma.js", () => ({ default: prismaMock }));
vi.mock("../src/services/notification.service.js", () => ({
  recordNotificationOutboxEvents: recordNotificationOutboxEventsMock,
  processNotificationOutbox: processNotificationOutboxMock,
}));

import { reviewReport } from "../src/controllers/comment.controller.js";
import {
  CommentAccessError,
  createLessonComment,
  deleteLessonComment,
  editLessonComment,
  listPendingComments,
  moderateComment,
  reviewCommentReport,
} from "../src/services/comment.service.js";

const ORIGINAL_ENV = { ...process.env };

function createMockResponse() {
  const res: Partial<Response> & { statusCode: number; body: unknown } = {
    statusCode: 200,
    body: undefined,
    status(code: number) {
      this.statusCode = code;
      return this as Response;
    },
    json(payload: unknown) {
      this.body = payload;
      return this as Response;
    },
  };
  return res as Response & { statusCode: number; body: unknown };
}

describe("comment moderation and safety regression audit", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    process.env = { ...ORIGINAL_ENV, NODE_ENV: "test" };
    prismaMock.$transaction.mockImplementation(async (callback: (tx: typeof prismaMock) => Promise<unknown>) => callback(prismaMock));
    prismaMock.$queryRaw.mockResolvedValue([]);
    prismaMock.user.findMany.mockResolvedValue([]);
    prismaMock.comment.findMany.mockResolvedValue([]);
    prismaMock.commentModerationAction.create.mockResolvedValue({});
    prismaMock.commentRevision.create.mockResolvedValue({});
    prismaMock.commentMention.deleteMany.mockResolvedValue({ count: 0 });
    prismaMock.commentMention.createMany.mockResolvedValue({ count: 0 });
    prismaMock.commentReport.updateMany.mockResolvedValue({ count: 0 });
    recordNotificationOutboxEventsMock.mockResolvedValue(undefined);
    processNotificationOutboxMock.mockResolvedValue({ processed: 0, succeeded: 0, failed: 0 });
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  describe("commentSafety link and flooding rules", () => {
    it("allows legitimate programming comments mentioning filenames without URLs", () => {
      const result = inspectCommentContent(
        "Check console.log in index.html or app.js, then inspect schema.prisma and README.md!",
      );
      expect(result.isProhibited).toBe(false);
    });

    it("blocks external URLs and executable/malicious URI schemes", () => {
      expect(inspectCommentContent("Visit https://spam.example/deal now").isProhibited).toBe(true);
      expect(inspectCommentContent("Go to www.spam.example right now").isProhibited).toBe(true);
      expect(inspectCommentContent("Try javascript:alert(1) here").isProhibited).toBe(true);
      expect(inspectCommentContent("Open vbscript:msgbox(1) here").isProhibited).toBe(true);
      expect(inspectCommentContent("Payload data:text/html,<script>alert(1)</script>").isProhibited).toBe(true);
    });

    it("blocks single-comment repeated-word flooding while allowing normal emphasis", () => {
      expect(inspectCommentContent("spam spam spam spam spam spam spam spam").isProhibited).toBe(true);
      expect(inspectCommentContent("This great great explanation helped me debug").isProhibited).toBe(false);
    });
  });

  describe("editLessonComment moderation bypass prevention", () => {
    it("forces re-moderation to PENDING when editing a REJECTED comment even under auto-approve", async () => {
      process.env.NODE_ENV = "production";
      const existing = {
        id: "c-rejected-1",
        userId: "student-1",
        lessonId: "lesson-1",
        parentId: null,
        content: "Original borderline text",
        language: "en",
        status: CommentStatus.REJECTED,
        revisionVersion: 2,
        createdAt: new Date(),
        deletedAt: null,
      };
      prismaMock.comment.findUnique.mockResolvedValueOnce(existing);
      prismaMock.comment.updateMany.mockResolvedValueOnce({ count: 1 });
      prismaMock.comment.findUniqueOrThrow.mockResolvedValueOnce({
        ...existing,
        content: "Clean edited text",
        status: CommentStatus.PENDING,
        editedAt: new Date(),
      });

      const updated = await editLessonComment("student-1", existing.id, "Clean edited text", "en");
      expect(updated.status).toBe(CommentStatus.PENDING);
      expect(prismaMock.comment.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: CommentStatus.PENDING }),
        }),
      );
      expect(prismaMock.commentModerationAction.create).toHaveBeenCalledWith({
        data: {
          commentId: existing.id,
          actorId: "student-1",
          action: CommentStatus.PENDING,
          reason: "Edited rejected comment requires moderator review",
        },
      });
    });
  });

  describe("auto-approved comment and edit notifications", () => {
    it("records and dispatches outbox notifications on auto-approved comments with mentions and replies", async () => {
      process.env.NODE_ENV = "production";
      prismaMock.lesson.findFirst.mockResolvedValueOnce({ id: "lesson-1", courseId: "course-1" });
      prismaMock.enrollment.findUnique.mockResolvedValueOnce({ id: "enr-1" });
      prismaMock.comment.findFirst.mockResolvedValueOnce({ id: "parent-1", parentId: null });
      prismaMock.user.findMany.mockResolvedValueOnce([{ id: "mentioned-user-1" }]);
      prismaMock.comment.create.mockResolvedValueOnce({
        id: "new-comment-1",
        content: "Thanks @alice for explaining",
        language: "en",
        status: CommentStatus.APPROVED,
        userId: "student-2",
        lessonId: "lesson-1",
        parentId: "parent-1",
        editedAt: null,
        deletedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        user: { id: "student-2", name: "Bob", username: "bob", avatarUrl: null, location: null },
      });
      prismaMock.comment.findUnique.mockResolvedValueOnce({ id: "parent-1", userId: "student-1" });

      const created = await createLessonComment("student-2", "lesson-1", "Thanks @alice for explaining", "en", "parent-1");
      expect(created.status).toBe(CommentStatus.APPROVED);
      expect(recordNotificationOutboxEventsMock).toHaveBeenCalledWith(
        prismaMock,
        expect.objectContaining({
          id: "new-comment-1",
          userId: "student-2",
          lessonId: "lesson-1",
          parentId: "parent-1",
          mentions: [{ userId: "mentioned-user-1" }],
          parent: { id: "parent-1", userId: "student-1" },
        }),
      );
      expect(processNotificationOutboxMock).toHaveBeenCalledTimes(1);
    });

    it("records and dispatches outbox notifications when editing an approved comment to add a mention", async () => {
      process.env.NODE_ENV = "production";
      const existing = {
        id: "c-approved-1",
        userId: "student-2",
        lessonId: "lesson-1",
        parentId: null,
        content: "Nice lesson",
        language: "en",
        status: CommentStatus.APPROVED,
        revisionVersion: 1,
        createdAt: new Date(),
        deletedAt: null,
      };
      prismaMock.comment.findUnique.mockResolvedValueOnce(existing);
      prismaMock.user.findMany.mockResolvedValueOnce([{ id: "mentioned-user-1" }]);
      prismaMock.comment.updateMany.mockResolvedValueOnce({ count: 1 });
      prismaMock.comment.findUniqueOrThrow.mockResolvedValueOnce({
        ...existing,
        content: "Nice lesson @alice",
        editedAt: new Date(),
      });

      await editLessonComment("student-2", existing.id, "Nice lesson @alice", "en");
      expect(recordNotificationOutboxEventsMock).toHaveBeenCalledWith(
        prismaMock,
        expect.objectContaining({
          id: "c-approved-1",
          mentions: [{ userId: "mentioned-user-1" }],
          parent: null,
        }),
      );
      expect(processNotificationOutboxMock).toHaveBeenCalledTimes(1);
    });
  });

  describe("report review, direct deletion, and moderation consistency", () => {
    it("rejects DISMISSED with removeComment=true in both controller and service", async () => {
      const req = {
        userId: "admin-1",
        params: { reportId: crypto.randomUUID() },
        body: { status: "DISMISSED", removeComment: true },
      } as unknown as Request;
      const res = createMockResponse();

      await reviewReport(req as any, res);
      expect(res.statusCode).toBe(400);
      expect(res.body).toEqual({
        success: false,
        message: "Cannot remove a comment when dismissing a report.",
      });

      prismaMock.user.findUnique.mockResolvedValueOnce({ role: "ADMIN" });
      await expect(
        reviewCommentReport("admin-1", "report-1", "DISMISSED", true),
      ).rejects.toThrowError(new CommentAccessError("Cannot remove a comment when dismissing a report.", 400));
    });

    it("preserves threaded parent placeholder visibility when removing a parent comment via report review", async () => {
      prismaMock.user.findUnique.mockResolvedValueOnce({ role: "ADMIN" });
      prismaMock.commentReport.findFirst.mockResolvedValueOnce({
        id: "report-threaded-1",
        comment: {
          id: "parent-with-replies",
          content: "Offensive root comment",
          language: "en",
          deletedAt: null,
          revisionVersion: 1,
          _count: { replies: 2 },
        },
      });
      prismaMock.commentReport.updateMany.mockResolvedValue({ count: 1 });
      prismaMock.comment.updateMany.mockResolvedValueOnce({ count: 1 });
      prismaMock.commentReport.findUniqueOrThrow.mockResolvedValueOnce({ id: "report-threaded-1", status: "RESOLVED" });

      await reviewCommentReport("admin-1", "report-threaded-1", "RESOLVED", true);
      expect(prismaMock.comment.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: CommentStatus.APPROVED,
            content: "[hidden by moderation]",
            deletedAt: expect.any(Date),
          }),
        }),
      );
      expect(prismaMock.commentModerationAction.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          commentId: "parent-with-replies",
          actorId: "admin-1",
          action: CommentStatus.REJECTED,
        }),
      });
    });

    it("closes OPEN reports when a comment is deleted directly or rejected by moderateComment", async () => {
      prismaMock.comment.findUnique.mockResolvedValueOnce({
        id: "comment-reported-1",
        userId: "student-1",
        content: "Reported comment",
        language: "en",
        deletedAt: null,
        revisionVersion: 1,
        createdAt: new Date(),
        _count: { replies: 0 },
      });
      prismaMock.user.findUnique.mockResolvedValueOnce({ role: "ADMIN" });
      prismaMock.comment.updateMany.mockResolvedValueOnce({ count: 1 });

      await deleteLessonComment("admin-1", "comment-reported-1");
      expect(prismaMock.commentReport.updateMany).toHaveBeenCalledWith({
        where: { commentId: "comment-reported-1", status: "OPEN" },
        data: { status: "RESOLVED", reviewedBy: "admin-1", reviewedAt: expect.any(Date) },
      });

      prismaMock.user.findUnique.mockResolvedValueOnce({ role: "ADMIN" });
      prismaMock.comment.findUnique.mockResolvedValueOnce({
        id: "comment-reported-2",
        content: "Reported threaded parent",
        language: "en",
        deletedAt: null,
        revisionVersion: 1,
        userId: "student-1",
        lessonId: "lesson-1",
        parentId: null,
        _count: { replies: 1 },
        mentions: [],
        parent: null,
      });
      prismaMock.comment.updateMany.mockResolvedValueOnce({ count: 1 });
      prismaMock.comment.findUniqueOrThrow.mockResolvedValueOnce({
        id: "comment-reported-2",
        content: "[hidden by moderation]",
        status: CommentStatus.APPROVED,
        deletedAt: new Date(),
      });

      await moderateComment("admin-1", "comment-reported-2", "REJECTED");
      expect(prismaMock.comment.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: CommentStatus.APPROVED,
            content: "[hidden by moderation]",
            deletedAt: expect.any(Date),
          }),
        }),
      );
      expect(prismaMock.commentReport.updateMany).toHaveBeenCalledWith({
        where: { commentId: "comment-reported-2", status: "OPEN" },
        data: { status: "RESOLVED", reviewedBy: "admin-1", reviewedAt: expect.any(Date) },
      });
    });

    it("rejects moderating an already soft-deleted comment and excludes deleted comments from pending queue", async () => {
      prismaMock.user.findUnique.mockResolvedValueOnce({ role: "ADMIN" });
      prismaMock.comment.findUnique.mockResolvedValueOnce({
        id: "comment-deleted-1",
        content: "[deleted]",
        language: "en",
        deletedAt: new Date(),
        revisionVersion: 2,
        userId: "student-1",
        lessonId: "lesson-1",
        parentId: null,
        _count: { replies: 0 },
        mentions: [],
        parent: null,
      });

      await expect(moderateComment("admin-1", "comment-deleted-1", "APPROVED")).rejects.toThrowError(
        new CommentAccessError("Deleted comments cannot be moderated.", 409),
      );

      prismaMock.user.findUnique.mockResolvedValueOnce({ role: "ADMIN" });
      prismaMock.comment.findMany.mockResolvedValueOnce([
        { id: "pending-live", deletedAt: null },
        { id: "pending-deleted", deletedAt: new Date() },
      ]);
      const pending = await listPendingComments("admin-1", { lessonId: "lesson-1" });
      expect(pending.map((item) => item.id)).toEqual(["pending-live"]);
    });
  });
});
