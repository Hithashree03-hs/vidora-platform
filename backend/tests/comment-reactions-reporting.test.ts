import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Response, Request } from "express";
import type { AuthenticatedRequest } from "../src/middleware/auth.js";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    user: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
    },
    lesson: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
    },
    enrollment: {
      findUnique: vi.fn(),
    },
    comment: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      findUnique: vi.fn(),
      updateMany: vi.fn(),
    },
    commentReaction: {
      upsert: vi.fn(),
      deleteMany: vi.fn(),
      groupBy: vi.fn(),
      findMany: vi.fn(),
    },
    commentReport: {
      create: vi.fn(),
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      findMany: vi.fn(),
      updateMany: vi.fn(),
      findUniqueOrThrow: vi.fn(),
    },
    commentRevision: {
      create: vi.fn(),
      findMany: vi.fn(),
      findFirst: vi.fn(),
    },
    commentModerationAction: {
      create: vi.fn(),
      findMany: vi.fn(),
    },
    $transaction: vi.fn(),
  },
}));

vi.mock("../src/config/prisma.js", () => ({ default: prismaMock }));

import {
  setCommentReaction,
  removeCommentReaction,
  listLessonComments,
  reportLessonComment,
  reviewCommentReport,
  getCommentHistory,
  listPendingComments,
  listCommentReports,
  CommentAccessError,
} from "../src/services/comment.service.js";
import {
  reactToComment,
  deleteReaction,
  reportComment,
  reviewReport,
  getCommentRevisionHistory,
} from "../src/controllers/comment.controller.js";
import {
  commentReactionRateLimiter,
  commentReportRateLimiter,
} from "../src/middleware/rateLimiter.js";

function makeResponse() {
  const response = {
    status: vi.fn(),
    json: vi.fn(),
    setHeader: vi.fn(),
  };
  response.status.mockReturnValue(response);
  response.json.mockReturnValue(response);
  response.setHeader.mockReturnValue(response);
  return response;
}

const mockApprovedComment = {
  id: "comment-1",
  lessonId: "lesson-1",
  status: "APPROVED",
  deletedAt: null,
};

const mockLesson = {
  id: "lesson-1",
  courseId: "course-1",
};

const mockEnrollment = {
  id: "enrollment-1",
  userId: "user-1",
  courseId: "course-1",
};

describe("Task 4 Phase 6A: Backend Reaction Hardening, Un-React & Rate Limiting", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.COMMENT_MODERATOR_EMAILS;

    // Default mock setup: approved comment, valid lesson, enrolled user
    prismaMock.comment.findFirst.mockResolvedValue(mockApprovedComment);
    prismaMock.lesson.findFirst.mockResolvedValue(mockLesson);
    prismaMock.enrollment.findUnique.mockResolvedValue(mockEnrollment);
    prismaMock.user.findUnique.mockResolvedValue(null);
    prismaMock.$transaction.mockImplementation(async (callback: (tx: typeof prismaMock) => unknown) => callback(prismaMock));
    prismaMock.commentReport.findMany.mockResolvedValue([]);
    prismaMock.commentRevision.findMany.mockResolvedValue([]);
    prismaMock.commentModerationAction.findMany.mockResolvedValue([]);
  });

  describe("1 & 2. Create Reactions (LIKE & DISLIKE)", () => {
    it("1. creates a LIKE reaction for an enrolled user on an approved comment", async () => {
      prismaMock.commentReaction.upsert.mockResolvedValue({
        id: "reaction-1",
        commentId: "comment-1",
        userId: "user-1",
        type: "LIKE",
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const result = await setCommentReaction("user-1", "comment-1", "LIKE");

      expect(prismaMock.commentReaction.upsert).toHaveBeenCalledWith({
        where: { commentId_userId: { commentId: "comment-1", userId: "user-1" } },
        create: { commentId: "comment-1", userId: "user-1", type: "LIKE" },
        update: { type: "LIKE" },
      });
      expect(result.type).toBe("LIKE");
    });

    it("2. creates a DISLIKE reaction for an enrolled user on an approved comment", async () => {
      prismaMock.commentReaction.upsert.mockResolvedValue({
        id: "reaction-2",
        commentId: "comment-1",
        userId: "user-1",
        type: "DISLIKE",
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const result = await setCommentReaction("user-1", "comment-1", "DISLIKE");

      expect(prismaMock.commentReaction.upsert).toHaveBeenCalledWith({
        where: { commentId_userId: { commentId: "comment-1", userId: "user-1" } },
        create: { commentId: "comment-1", userId: "user-1", type: "DISLIKE" },
        update: { type: "DISLIKE" },
      });
      expect(result.type).toBe("DISLIKE");
    });
  });

  describe("3 & 4. Reaction Switching", () => {
    it("3. switches reaction from LIKE to DISLIKE seamlessly via atomic upsert", async () => {
      prismaMock.commentReaction.upsert.mockResolvedValue({
        id: "reaction-1",
        commentId: "comment-1",
        userId: "user-1",
        type: "DISLIKE",
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const result = await setCommentReaction("user-1", "comment-1", "DISLIKE");

      expect(prismaMock.commentReaction.upsert).toHaveBeenCalledWith({
        where: { commentId_userId: { commentId: "comment-1", userId: "user-1" } },
        create: { commentId: "comment-1", userId: "user-1", type: "DISLIKE" },
        update: { type: "DISLIKE" },
      });
      expect(result.type).toBe("DISLIKE");
    });

    it("4. switches reaction from DISLIKE to LIKE seamlessly via atomic upsert", async () => {
      prismaMock.commentReaction.upsert.mockResolvedValue({
        id: "reaction-1",
        commentId: "comment-1",
        userId: "user-1",
        type: "LIKE",
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const result = await setCommentReaction("user-1", "comment-1", "LIKE");

      expect(prismaMock.commentReaction.upsert).toHaveBeenCalledWith({
        where: { commentId_userId: { commentId: "comment-1", userId: "user-1" } },
        create: { commentId: "comment-1", userId: "user-1", type: "LIKE" },
        update: { type: "LIKE" },
      });
      expect(result.type).toBe("LIKE");
    });
  });

  describe("5 & 6. Reaction Removal (Un-React)", () => {
    it("5. removes an existing reaction and returns removed: true", async () => {
      prismaMock.commentReaction.deleteMany.mockResolvedValue({ count: 1 });

      const result = await removeCommentReaction("user-1", "comment-1");

      expect(prismaMock.commentReaction.deleteMany).toHaveBeenCalledWith({
        where: { commentId: "comment-1", userId: "user-1" },
      });
      expect(result).toEqual({ commentId: "comment-1", removed: true });
    });

    it("6. safely handles removing a nonexistent reaction and returns removed: false without error", async () => {
      prismaMock.commentReaction.deleteMany.mockResolvedValue({ count: 0 });

      const result = await removeCommentReaction("user-1", "comment-1");

      expect(prismaMock.commentReaction.deleteMany).toHaveBeenCalledWith({
        where: { commentId: "comment-1", userId: "user-1" },
      });
      expect(result).toEqual({ commentId: "comment-1", removed: false });
    });
  });

  describe("7 & 8. Reaction Isolation & Ownership Protection", () => {
    it("7. guarantees one reaction per user per comment via commentId_userId constraint key", async () => {
      prismaMock.commentReaction.upsert.mockResolvedValue({
        id: "reaction-1",
        commentId: "comment-1",
        userId: "user-1",
        type: "LIKE",
      });

      await setCommentReaction("user-1", "comment-1", "LIKE");
      await setCommentReaction("user-1", "comment-1", "LIKE");

      // Verify that the upsert constraint target is strictly commentId_userId
      expect(prismaMock.commentReaction.upsert).toHaveBeenLastCalledWith(
        expect.objectContaining({
          where: { commentId_userId: { commentId: "comment-1", userId: "user-1" } },
        }),
      );
    });

    it("8. prevents one user from removing another user's reaction", async () => {
      prismaMock.commentReaction.deleteMany.mockResolvedValue({ count: 0 });

      // User 2 attempts to delete reaction on comment 1
      await removeCommentReaction("user-2", "comment-1");

      // Verify the query strictly scoped to userId: "user-2", protecting user-1's reaction
      expect(prismaMock.commentReaction.deleteMany).toHaveBeenCalledWith({
        where: { commentId: "comment-1", userId: "user-2" },
      });
      expect(prismaMock.commentReaction.deleteMany).not.toHaveBeenCalledWith(
        expect.objectContaining({ userId: "user-1" }),
      );
    });
  });

  describe("9 & 10. Status and Soft-Delete Guards", () => {
    it("9. rejects reactions on pending (unapproved) comments with 404", async () => {
      // prisma findFirst returns null because status is not APPROVED
      prismaMock.comment.findFirst.mockResolvedValue(null);

      await expect(setCommentReaction("user-1", "comment-pending", "LIKE")).rejects.toThrow(
        new CommentAccessError("Comment not found.", 404),
      );
      await expect(removeCommentReaction("user-1", "comment-pending")).rejects.toThrow(
        new CommentAccessError("Comment not found.", 404),
      );
      expect(prismaMock.commentReaction.upsert).not.toHaveBeenCalled();
      expect(prismaMock.commentReaction.deleteMany).not.toHaveBeenCalled();
    });

    it("10. rejects reactions on soft-deleted comments with 404", async () => {
      // prisma findFirst returns null because deletedAt is not null
      prismaMock.comment.findFirst.mockResolvedValue(null);

      await expect(setCommentReaction("user-1", "comment-deleted", "LIKE")).rejects.toThrow(
        new CommentAccessError("Comment not found.", 404),
      );
      await expect(removeCommentReaction("user-1", "comment-deleted")).rejects.toThrow(
        new CommentAccessError("Comment not found.", 404),
      );
      expect(prismaMock.commentReaction.upsert).not.toHaveBeenCalled();
      expect(prismaMock.commentReaction.deleteMany).not.toHaveBeenCalled();
    });
  });

  describe("11. Lesson Access Authorization Enforcement", () => {
    it("11. rejects reaction attempts if user is not enrolled and not a moderator", async () => {
      prismaMock.enrollment.findUnique.mockResolvedValue(null);
      prismaMock.user.findUnique.mockResolvedValue({ role: "USER", email: "student@vidora.io" });

      await expect(setCommentReaction("unauthorized-user", "comment-1", "LIKE")).rejects.toThrow(
        new CommentAccessError("Enroll in this course to view or comment.", 403),
      );
      await expect(removeCommentReaction("unauthorized-user", "comment-1")).rejects.toThrow(
        new CommentAccessError("Enroll in this course to view or comment.", 403),
      );

      expect(prismaMock.commentReaction.upsert).not.toHaveBeenCalled();
      expect(prismaMock.commentReaction.deleteMany).not.toHaveBeenCalled();
    });

    it("11b. permits reaction attempts if user is a course administrator/moderator", async () => {
      prismaMock.enrollment.findUnique.mockResolvedValue(null);
      prismaMock.user.findUnique.mockResolvedValue({ role: "ADMIN", email: "admin@vidora.io" });
      prismaMock.commentReaction.upsert.mockResolvedValue({
        id: "reaction-admin",
        commentId: "comment-1",
        userId: "admin-user",
        type: "LIKE",
      });

      const result = await setCommentReaction("admin-user", "comment-1", "LIKE");
      expect(result.type).toBe("LIKE");
    });
  });

  describe("12. Accurate Reaction Aggregation & myReaction State", () => {
    it("12. enriches comment feed with accurate likes, dislikes and authenticated user myReaction", async () => {
      const commentsList = [
        {
          id: "c1",
          content: "First comment",
          language: "en",
          status: "APPROVED",
          userId: "author-1",
          lessonId: "lesson-1",
          parentId: null,
          editedAt: null,
          deletedAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
          user: { id: "author-1", name: "Alice", username: "alice", avatarUrl: null, location: null },
        },
        {
          id: "c2",
          content: "Second comment",
          language: "en",
          status: "APPROVED",
          userId: "author-2",
          lessonId: "lesson-1",
          parentId: null,
          editedAt: null,
          deletedAt: null,
          createdAt: new Date(Date.now() - 1000),
          updatedAt: new Date(Date.now() - 1000),
          user: { id: "author-2", name: "Bob", username: "bob", avatarUrl: null, location: null },
        },
      ];

      prismaMock.comment.findMany.mockResolvedValue(commentsList);
      prismaMock.commentReaction.groupBy.mockResolvedValue([
        { commentId: "c1", type: "LIKE", _count: { _all: 5 } },
        { commentId: "c1", type: "DISLIKE", _count: { _all: 1 } },
        { commentId: "c2", type: "DISLIKE", _count: { _all: 3 } },
      ]);
      prismaMock.commentReaction.findMany.mockResolvedValue([
        { commentId: "c1", type: "LIKE" },
      ]);

      const feed = await listLessonComments("user-1", "lesson-1", "newest");

      expect(feed.items).toHaveLength(2);
      // Comment 1: 5 likes, 1 dislike, user's reaction is LIKE
      expect(feed.items[0].likes).toBe(5);
      expect(feed.items[0].dislikes).toBe(1);
      expect(feed.items[0].myReaction).toBe("LIKE");

      // Comment 2: 0 likes, 3 dislikes, user has not reacted
      expect(feed.items[1].likes).toBe(0);
      expect(feed.items[1].dislikes).toBe(3);
      expect(feed.items[1].myReaction).toBeNull();
    });
  });

  describe("13. Reaction Rate Limiting (60 requests/minute)", () => {
    it("13. allows requests within the 60 requests/minute limit and blocks with HTTP 429 once exceeded", () => {
      const req = {
        userId: "spammer-user",
        ip: "127.0.0.1",
      } as unknown as Request;
      const res = makeResponse();
      const next = vi.fn();

      // Execute 60 requests within limit
      for (let i = 0; i < 60; i++) {
        commentReactionRateLimiter(req, res as unknown as Response, next);
      }
      expect(next).toHaveBeenCalledTimes(60);
      expect(res.status).not.toHaveBeenCalledWith(429);

      // The 61st request should be blocked with 429
      commentReactionRateLimiter(req, res as unknown as Response, next);
      expect(next).toHaveBeenCalledTimes(60);
      expect(res.status).toHaveBeenCalledWith(429);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: false,
          message: "Too many reaction requests. Please wait a minute before reacting again.",
        }),
      );
    });
  });

  describe("14. Concurrent Reaction Requests", () => {
    it("14. handles concurrent reaction requests safely via atomic upsert without corrupting state", async () => {
      prismaMock.commentReaction.upsert
        .mockResolvedValueOnce({
          id: "r1",
          commentId: "comment-1",
          userId: "user-1",
          type: "LIKE",
        })
        .mockResolvedValueOnce({
          id: "r2",
          commentId: "comment-1",
          userId: "user-2",
          type: "DISLIKE",
        })
        .mockResolvedValueOnce({
          id: "r3",
          commentId: "comment-1",
          userId: "user-3",
          type: "LIKE",
        });

      const results = await Promise.all([
        setCommentReaction("user-1", "comment-1", "LIKE"),
        setCommentReaction("user-2", "comment-1", "DISLIKE"),
        setCommentReaction("user-3", "comment-1", "LIKE"),
      ]);

      expect(results).toHaveLength(3);
      expect(results[0].type).toBe("LIKE");
      expect(results[1].type).toBe("DISLIKE");
      expect(results[2].type).toBe("LIKE");
      expect(prismaMock.commentReaction.upsert).toHaveBeenCalledTimes(3);
    });
  });

  describe("Controller Endpoints (PUT & DELETE /:commentId/reaction)", () => {
    describe("reactToComment (PUT)", () => {
      it("requires authentication and returns 401 if unauthenticated", async () => {
        const req = {
          params: { commentId: "comment-1" },
          body: { type: "LIKE" },
        } as unknown as AuthenticatedRequest;
        const res = makeResponse();

        await reactToComment(req, res as unknown as Response);

        expect(res.status).toHaveBeenCalledWith(401);
        expect(res.json).toHaveBeenCalledWith({
          success: false,
          message: "Authentication required.",
        });
      });

      it("validates request body and rejects invalid reaction type with 400", async () => {
        const req = {
          userId: "user-1",
          params: { commentId: "comment-1" },
          body: { type: "HEART" },
        } as unknown as AuthenticatedRequest;
        const res = makeResponse();

        await reactToComment(req, res as unknown as Response);

        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json).toHaveBeenCalledWith({
          success: false,
          message: "Choose LIKE or DISLIKE.",
        });
      });

      it("records reaction and returns 200 with result payload", async () => {
        prismaMock.commentReaction.upsert.mockResolvedValue({
          id: "reaction-1",
          commentId: "comment-1",
          userId: "user-1",
          type: "LIKE",
        });

        const req = {
          userId: "user-1",
          params: { commentId: "comment-1" },
          body: { type: "LIKE" },
        } as unknown as AuthenticatedRequest;
        const res = makeResponse();

        await reactToComment(req, res as unknown as Response);

        expect(res.json).toHaveBeenCalledWith({
          success: true,
          data: expect.objectContaining({ type: "LIKE" }),
        });
      });
    });

    describe("deleteReaction (DELETE)", () => {
      it("requires authentication and returns 401 if unauthenticated", async () => {
        const req = {
          params: { commentId: "comment-1" },
        } as unknown as AuthenticatedRequest;
        const res = makeResponse();

        await deleteReaction(req, res as unknown as Response);

        expect(res.status).toHaveBeenCalledWith(401);
        expect(res.json).toHaveBeenCalledWith({
          success: false,
          message: "Authentication required.",
        });
      });

      it("validates commentId param and returns 400 for empty commentId", async () => {
        const req = {
          userId: "user-1",
          params: { commentId: "   " },
        } as unknown as AuthenticatedRequest;
        const res = makeResponse();

        await deleteReaction(req, res as unknown as Response);

        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json).toHaveBeenCalledWith({
          success: false,
          message: "A valid comment ID is required.",
        });
      });

      it("removes reaction and returns 200 with confirmation payload", async () => {
        prismaMock.commentReaction.deleteMany.mockResolvedValue({ count: 1 });

        const req = {
          userId: "user-1",
          params: { commentId: "comment-1" },
        } as unknown as AuthenticatedRequest;
        const res = makeResponse();

        await deleteReaction(req, res as unknown as Response);

        expect(res.json).toHaveBeenCalledWith({
          success: true,
          message: "Reaction removed.",
          data: { commentId: "comment-1", removed: true },
        });
      });

      it("returns 200 with removed: false when user had no reaction to delete", async () => {
        prismaMock.commentReaction.deleteMany.mockResolvedValue({ count: 0 });

        const req = {
          userId: "user-1",
          params: { commentId: "comment-1" },
        } as unknown as AuthenticatedRequest;
        const res = makeResponse();

        await deleteReaction(req, res as unknown as Response);

        expect(res.json).toHaveBeenCalledWith({
          success: true,
          message: "Reaction removed.",
          data: { commentId: "comment-1", removed: false },
        });
      });
    });
  });

  describe("Phase 6B: Comment Reporting and Moderation Hardening", () => {
    describe("Multiple Reports & Submission Guards", () => {
      it("allows different users to report the same comment", async () => {
        prismaMock.comment.findFirst.mockResolvedValue({
          id: "comment-reported",
          userId: "comment-author",
          lessonId: "lesson-1",
          status: "APPROVED",
          deletedAt: null,
        });
        prismaMock.commentReport.findUnique.mockResolvedValue(null);
        prismaMock.commentReport.create.mockResolvedValue({
          id: "report-1",
          commentId: "comment-reported",
          reporterId: "user-1",
          reason: "SPAM",
        });

        const report1 = await reportLessonComment("user-1", "comment-reported", "SPAM");
        expect(report1.id).toBe("report-1");

        prismaMock.commentReport.create.mockResolvedValue({
          id: "report-2",
          commentId: "comment-reported",
          reporterId: "user-2",
          reason: "HARASSMENT",
        });
        const report2 = await reportLessonComment("user-2", "comment-reported", "HARASSMENT");
        expect(report2.id).toBe("report-2");
      });

      it("persists a report for an approved reply with its selected reason and optional details", async () => {
        prismaMock.comment.findFirst.mockResolvedValue({
          id: "reply-1",
          parentId: "root-1",
          userId: "reply-author",
          lessonId: "lesson-1",
          status: "APPROVED",
          deletedAt: null,
        });
        prismaMock.commentReport.findUnique.mockResolvedValue(null);
        prismaMock.commentReport.create.mockResolvedValue({
          id: "report-reply-1",
          commentId: "reply-1",
          reporterId: "reporter-1",
          reason: "IMPERSONATION",
          details: "The account is posing as the instructor.",
        });

        const result = await reportLessonComment(
          "reporter-1",
          "reply-1",
          "IMPERSONATION",
          "The account is posing as the instructor.",
        );

        expect(result.id).toBe("report-reply-1");
        expect(prismaMock.comment.findFirst).toHaveBeenCalledWith({
          where: { id: "reply-1", status: "APPROVED", deletedAt: null },
          select: { id: true, userId: true, lessonId: true },
        });
        expect(prismaMock.commentReport.create).toHaveBeenCalledWith({
          data: {
            commentId: "reply-1",
            reporterId: "reporter-1",
            reason: "IMPERSONATION",
            details: "The account is posing as the instructor.",
          },
        });
      });

      it("rejects an author attempting to report their own comment with 400", async () => {
        prismaMock.comment.findFirst.mockResolvedValue({
          id: "comment-1",
          userId: "user-1",
          lessonId: "lesson-1",
          status: "APPROVED",
          deletedAt: null,
        });

        await expect(reportLessonComment("user-1", "comment-1", "SPAM")).rejects.toThrow(
          new CommentAccessError("You cannot report your own comment.", 400),
        );
        expect(prismaMock.commentReport.create).not.toHaveBeenCalled();
      });

      it("rejects duplicate report submission from the same user with 409 Conflict", async () => {
        prismaMock.comment.findFirst.mockResolvedValue({
          id: "comment-1",
          userId: "author-1",
          lessonId: "lesson-1",
          status: "APPROVED",
          deletedAt: null,
        });
        prismaMock.commentReport.findUnique.mockResolvedValue({
          id: "existing-report",
          commentId: "comment-1",
          reporterId: "user-1",
        });

        await expect(reportLessonComment("user-1", "comment-1", "SPAM")).rejects.toThrow(
          new CommentAccessError("You already reported this comment.", 409),
        );
      });

      it("converts a concurrent database uniqueness conflict into a duplicate-report conflict", async () => {
        prismaMock.comment.findFirst.mockResolvedValue({
          id: "comment-1",
          userId: "author-1",
          lessonId: "lesson-1",
          status: "APPROVED",
          deletedAt: null,
        });
        prismaMock.commentReport.findUnique.mockResolvedValue(null);
        prismaMock.commentReport.create.mockRejectedValue({ code: "P2002" });

        await expect(reportLessonComment("user-1", "comment-1", "SPAM"))
          .rejects.toMatchObject({ statusCode: 409, message: "You already reported this comment." });
      });

      it("rejects unavailable, pending, and deleted targets", async () => {
        prismaMock.comment.findFirst.mockResolvedValueOnce(null);

        await expect(reportLessonComment("user-1", "missing-comment", "SPAM"))
          .rejects.toMatchObject({ statusCode: 404 });
        expect(prismaMock.commentReport.create).not.toHaveBeenCalled();
      });
    });

    describe("Report Resolution & Removal of Comments With Zero Replies", () => {
      beforeEach(() => {
        // Moderator user
        prismaMock.user.findUnique.mockResolvedValue({
          id: "mod-1",
          role: "ADMIN",
          email: "mod@vidora.io",
        });
      });

      it("removes a comment with 0 replies: sets deletedAt, [hidden by moderation], status REJECTED, and creates revision", async () => {
        prismaMock.commentReport.findFirst.mockResolvedValue({
          id: "report-1",
          comment: {
            id: "comment-target",
            content: "Original bad content",
            language: "en",
            deletedAt: null,
            revisionVersion: 1,
            _count: { replies: 0 },
          },
        });
        prismaMock.commentReport.updateMany.mockResolvedValue({ count: 1 });
        prismaMock.comment.updateMany.mockResolvedValue({ count: 1 });
        prismaMock.commentRevision.create.mockResolvedValue({});
        prismaMock.commentModerationAction.create.mockResolvedValue({});
        prismaMock.commentReport.findUniqueOrThrow.mockResolvedValue({
          id: "report-1",
          status: "RESOLVED",
        });

        const result = await reviewCommentReport("mod-1", "report-1", "RESOLVED", true);
        expect(result.status).toBe("RESOLVED");

        // Verify comment soft-deletion with deletedAt and placeholder content
        expect(prismaMock.comment.updateMany).toHaveBeenCalledWith({
          where: { id: "comment-target", deletedAt: null, revisionVersion: 1 },
          data: expect.objectContaining({
            status: "REJECTED",
            content: "[hidden by moderation]",
            deletedAt: expect.any(Date),
            revisionVersion: { increment: 1 },
          }),
        });

        // Verify revision preserved original text and language
        expect(prismaMock.commentRevision.create).toHaveBeenCalledWith({
          data: {
            commentId: "comment-target",
            editorId: "mod-1",
            content: "Original bad content",
            language: "en",
          },
        });

        // Verify moderation action logged
        expect(prismaMock.commentModerationAction.create).toHaveBeenCalledWith({
          data: expect.objectContaining({
            commentId: "comment-target",
            actorId: "mod-1",
            action: "REJECTED",
          }),
        });
      });

      it("cascade resolves all remaining OPEN reports when a comment is removed", async () => {
        prismaMock.commentReport.findFirst.mockResolvedValue({
          id: "report-primary",
          comment: {
            id: "comment-target",
            content: "Offensive text",
            language: "en",
            deletedAt: null,
            revisionVersion: 2,
            _count: { replies: 1 },
          },
        });
        prismaMock.commentReport.updateMany.mockResolvedValue({ count: 1 });
        prismaMock.comment.updateMany.mockResolvedValue({ count: 1 });
        prismaMock.commentReport.findUniqueOrThrow.mockResolvedValue({
          id: "report-primary",
          status: "RESOLVED",
        });

        await reviewCommentReport("mod-1", "report-primary", "RESOLVED", true);

        // Verify that the primary report was updated with its chosen status
        expect(prismaMock.commentReport.updateMany).toHaveBeenCalledWith({
          where: { id: "report-primary", status: "OPEN" },
          data: expect.objectContaining({
            status: "RESOLVED",
            reviewedBy: "mod-1",
            reviewedAt: expect.any(Date),
          }),
        });

        // Verify that ALL OTHER OPEN reports for the comment were cascade-resolved
        expect(prismaMock.commentReport.updateMany).toHaveBeenCalledWith({
          where: {
            commentId: "comment-target",
            id: { not: "report-primary" },
            status: "OPEN",
          },
          data: expect.objectContaining({
            status: "RESOLVED",
            reviewedBy: "mod-1",
            reviewedAt: expect.any(Date),
          }),
        });
      });

      it("does not overwrite already RESOLVED or DISMISSED reports during cascade resolution", async () => {
        prismaMock.commentReport.findFirst.mockResolvedValue({
          id: "report-primary",
          comment: {
            id: "comment-target",
            content: "Offensive text",
            language: "en",
            deletedAt: null,
            revisionVersion: 1,
            _count: { replies: 0 },
          },
        });
        prismaMock.commentReport.updateMany.mockResolvedValue({ count: 1 });
        prismaMock.comment.updateMany.mockResolvedValue({ count: 1 });
        prismaMock.commentReport.findUniqueOrThrow.mockResolvedValue({
          id: "report-primary",
          status: "RESOLVED",
        });

        await reviewCommentReport("mod-1", "report-primary", "RESOLVED", true);

        // Verify the where clause strictly specifies status: "OPEN", preserving RESOLVED/DISMISSED
        const cascadeCall = prismaMock.commentReport.updateMany.mock.calls.find(
          (call) => call[0]?.where?.id?.not === "report-primary",
        );
        expect(cascadeCall?.[0]?.where?.status).toBe("OPEN");
      });

      it("avoids creating duplicate revisions when moderation removal is retried on an already deleted comment", async () => {
        prismaMock.commentReport.findFirst.mockResolvedValue({
          id: "report-secondary",
          comment: {
            id: "comment-already-deleted",
            content: "[hidden by moderation]",
            language: "en",
            deletedAt: new Date(Date.now() - 60_000), // already deleted
            revisionVersion: 2,
            _count: { replies: 0 },
          },
        });
        prismaMock.commentReport.updateMany.mockResolvedValue({ count: 1 });
        prismaMock.commentReport.findUniqueOrThrow.mockResolvedValue({
          id: "report-secondary",
          status: "RESOLVED",
        });

        await reviewCommentReport("mod-1", "report-secondary", "RESOLVED", true);

        // Since deletedAt was already set, no comment update or revision creation should take place
        expect(prismaMock.comment.updateMany).not.toHaveBeenCalled();
        expect(prismaMock.commentRevision.create).not.toHaveBeenCalled();
      });
    });

    describe("Report Rate Limiting & Persistent Feed State", () => {
      it("rate limits report submissions to 10 per minute per user/IP and returns 429 on exceeding", () => {
        const req = {
          userId: "spammer-user",
          ip: "127.0.0.1",
        } as unknown as Request;
        const res = makeResponse();
        const next = vi.fn();

        // 10 requests allowed
        for (let i = 0; i < 10; i++) {
          commentReportRateLimiter(req, res as unknown as Response, next);
        }
        expect(next).toHaveBeenCalledTimes(10);
        expect(res.status).not.toHaveBeenCalledWith(429);

        // 11th request blocked
        commentReportRateLimiter(req, res as unknown as Response, next);
        expect(next).toHaveBeenCalledTimes(10);
        expect(res.status).toHaveBeenCalledWith(429);
        expect(res.json).toHaveBeenCalledWith(
          expect.objectContaining({
            success: false,
            message: "Too many comment reports submitted. Please wait before submitting another report.",
          }),
        );
      });

      it("enriches comment feed with hasReported: true for comments reported by the authenticated user", async () => {
        const commentsList = [
          {
            id: "c-reported",
            content: "Comment that user reported",
            language: "en",
            status: "APPROVED",
            userId: "author-1",
            lessonId: "lesson-1",
            parentId: null,
            editedAt: null,
            deletedAt: null,
            createdAt: new Date(),
            updatedAt: new Date(),
            user: { id: "author-1", name: "Alice", username: "alice", avatarUrl: null, location: null },
          },
          {
            id: "c-unreported",
            content: "Comment not reported by user",
            language: "en",
            status: "APPROVED",
            userId: "author-2",
            lessonId: "lesson-1",
            parentId: null,
            editedAt: null,
            deletedAt: null,
            createdAt: new Date(Date.now() - 1000),
            updatedAt: new Date(Date.now() - 1000),
            user: { id: "author-2", name: "Bob", username: "bob", avatarUrl: null, location: null },
          },
        ];

        prismaMock.comment.findMany.mockResolvedValue(commentsList);
        prismaMock.commentReaction.groupBy.mockResolvedValue([]);
        prismaMock.commentReaction.findMany.mockResolvedValue([]);
        prismaMock.commentReport.findMany.mockResolvedValue([
          { commentId: "c-reported" },
        ]);

        const feed = await listLessonComments("user-1", "lesson-1", "newest");

        expect(feed.items).toHaveLength(2);
        expect(feed.items[0].id).toBe("c-reported");
        expect(feed.items[0].hasReported).toBe(true);

        expect(feed.items[1].id).toBe("c-unreported");
        expect(feed.items[1].hasReported).toBe(false);

        // Verify report query strictly scoped to reporterId: "user-1"
        expect(prismaMock.commentReport.findMany).toHaveBeenCalledWith({
          where: { commentId: { in: ["c-reported", "c-unreported"] }, reporterId: "user-1" },
          select: { commentId: true },
        });
      });
    });

    describe("Report Controllers (reportComment & reviewReport)", () => {
      it("reportComment requires auth and returns 401 when unauthenticated", async () => {
        const req = {
          params: { commentId: "comment-1" },
          body: { reason: "SPAM" },
        } as unknown as AuthenticatedRequest;
        const res = makeResponse();

        await reportComment(req, res as unknown as Response);

        expect(res.status).toHaveBeenCalledWith(401);
      });

      it("reportComment returns 400 for invalid report reason", async () => {
        const req = {
          userId: "user-1",
          params: { commentId: "comment-1" },
          body: { reason: "INVALID_REASON" },
        } as unknown as AuthenticatedRequest;
        const res = makeResponse();

        await reportComment(req, res as unknown as Response);

        expect(res.status).toHaveBeenCalledWith(400);
      });

      it.each(["HATE_SPEECH", "IMPERSONATION", "MISINFORMATION"])(
        "accepts the supported report reason %s and optional details",
        async (reason) => {
          prismaMock.commentReport.findUnique.mockResolvedValue(null);
          prismaMock.commentReport.create.mockResolvedValue({
            id: "report-valid-reason",
            commentId: "comment-1",
            reporterId: "user-1",
            reason,
            details: "Additional context.",
          });
          const req = {
            userId: "user-1",
            params: { commentId: "comment-1" },
            body: { reason, details: "Additional context." },
          } as unknown as AuthenticatedRequest;
          const res = makeResponse();

          await reportComment(req, res as unknown as Response);

          expect(res.status).toHaveBeenCalledWith(201);
          expect(prismaMock.commentReport.create).toHaveBeenCalledWith({
            data: { commentId: "comment-1", reporterId: "user-1", reason, details: "Additional context." },
          });
        },
      );

      it("rejects report details longer than 500 characters and invalid target IDs", async () => {
        const tooLongDetails = {
          userId: "user-1",
          params: { commentId: "comment-1" },
          body: { reason: "OTHER", details: "x".repeat(501) },
        } as unknown as AuthenticatedRequest;
        const invalidTarget = {
          userId: "user-1",
          params: { commentId: "" },
          body: { reason: "SPAM" },
        } as unknown as AuthenticatedRequest;

        const detailsResponse = makeResponse();
        await reportComment(tooLongDetails, detailsResponse as unknown as Response);
        expect(detailsResponse.status).toHaveBeenCalledWith(400);

        const targetResponse = makeResponse();
        await reportComment(invalidTarget, targetResponse as unknown as Response);
        expect(targetResponse.status).toHaveBeenCalledWith(400);
        expect(prismaMock.commentReport.create).not.toHaveBeenCalled();
      });

      it("reviewReport returns 400 for invalid review status", async () => {
        const req = {
          userId: "mod-1",
          params: { reportId: "report-1" },
          body: { status: "INVALID_STATUS" },
        } as unknown as AuthenticatedRequest;
        const res = makeResponse();

        await reviewReport(req, res as unknown as Response);

        expect(res.status).toHaveBeenCalledWith(400);
      });
    });
  });

  describe("Phase 6C: Comment Revision History & Moderator Visibility", () => {
    it("allows the comment author to view their comment's revision history", async () => {
      prismaMock.comment.findUnique.mockResolvedValue({
        id: "comment-1",
        userId: "author-1",
      });
      prismaMock.commentRevision.findMany.mockResolvedValue([
        {
          id: "rev-1",
          commentId: "comment-1",
          editorId: "author-1",
          content: "Initial draft",
          language: "en",
          createdAt: new Date(),
          editor: { id: "author-1", name: "Author", username: "author" },
        },
      ]);
      prismaMock.commentModerationAction.findMany.mockResolvedValue([]);
      prismaMock.user.findUnique.mockResolvedValue(null);

      const history = await getCommentHistory("author-1", "comment-1");

      expect(history.revisions).toHaveLength(1);
      expect(history.revisions[0].content).toBe("Initial draft");
      // Reports are confidential and omitted for authors
      expect(history.reports).toEqual([]);
    });

    it("allows a moderator to view history and confidential reports for any comment", async () => {
      prismaMock.comment.findUnique.mockResolvedValue({
        id: "comment-1",
        userId: "author-1", // different user
      });
      prismaMock.user.findUnique.mockResolvedValue({
        id: "mod-1",
        role: "ADMIN",
        email: "mod@vidora.io",
      });
      prismaMock.commentRevision.findMany.mockResolvedValue([]);
      prismaMock.commentModerationAction.findMany.mockResolvedValue([]);
      prismaMock.commentReport.findMany.mockResolvedValue([
        { id: "rep-1", reason: "SPAM", status: "OPEN" },
      ]);

      const history = await getCommentHistory("mod-1", "comment-1");

      expect(history.reports).toHaveLength(1);
      expect(history.reports[0].id).toBe("rep-1");
    });

    it("rejects an ordinary user from viewing another user's comment history with 403", async () => {
      prismaMock.comment.findUnique.mockResolvedValue({
        id: "comment-1",
        userId: "author-1",
      });
      prismaMock.user.findUnique.mockResolvedValue({
        id: "student-2",
        role: "USER",
        email: "student@vidora.io",
      });

      await expect(getCommentHistory("student-2", "comment-1")).rejects.toThrow(
        new CommentAccessError("You cannot view this comment's history.", 403),
      );
    });

    it("getCommentRevisionHistory controller validates auth and returns 200 on success", async () => {
      prismaMock.comment.findUnique.mockResolvedValue({
        id: "comment-1",
        userId: "author-1",
      });
      prismaMock.commentRevision.findMany.mockResolvedValue([]);
      prismaMock.commentModerationAction.findMany.mockResolvedValue([]);

      const req = {
        userId: "author-1",
        params: { commentId: "comment-1" },
      } as unknown as AuthenticatedRequest;
      const res = makeResponse();

      await getCommentRevisionHistory(req, res as unknown as Response);

      expect(res.json).toHaveBeenCalledWith({
        success: true,
        data: expect.objectContaining({ revisions: [], moderationActions: [], reports: [] }),
      });
    });

    describe("History Cursor-Based Pagination Verification", () => {
      it("paginates revisions with default page size 20 and returns nextCursor and hasMore", async () => {
        prismaMock.comment.findUnique.mockResolvedValue({
          id: "comment-1",
          userId: "author-1",
        });

        // Generate 21 revisions (20 limit + 1 lookahead)
        const mockRevs = Array.from({ length: 21 }, (_, i) => ({
          id: `rev-${i + 1}`,
          commentId: "comment-1",
          editorId: "author-1",
          content: `Content version ${i + 1}`,
          language: "en",
          createdAt: new Date(1700000000000 + i * 1000),
          editor: { id: "author-1", name: "Author", username: "author" },
        }));

        prismaMock.commentRevision.findMany.mockResolvedValue(mockRevs);
        prismaMock.commentModerationAction.findMany.mockResolvedValue([]);

        const result = await getCommentHistory("author-1", "comment-1", { limit: 20 });

        expect(result.revisions).toHaveLength(20);
        expect(result.hasMore).toBe(true);
        expect(result.limit).toBe(20);
        expect(typeof result.nextCursor).toBe("string");

        // Verify prisma query used take: 21 and stable chronological ordering
        expect(prismaMock.commentRevision.findMany).toHaveBeenCalledWith({
          where: { commentId: "comment-1" },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          take: 21,
          include: { editor: { select: { id: true, name: true, username: true } } },
        });
      });

      it("caps the maximum pagination limit at 50", async () => {
        prismaMock.comment.findUnique.mockResolvedValue({
          id: "comment-1",
          userId: "author-1",
        });
        prismaMock.commentRevision.findMany.mockResolvedValue([]);
        prismaMock.commentModerationAction.findMany.mockResolvedValue([]);

        const result = await getCommentHistory("author-1", "comment-1", { limit: 100 });

        expect(result.limit).toBe(50);
        expect(prismaMock.commentRevision.findMany).toHaveBeenCalledWith(
          expect.objectContaining({
            take: 51,
          }),
        );
      });

      it("validates opaque cursor and rejects malformed cursor with 400 Bad Request", async () => {
        prismaMock.comment.findUnique.mockResolvedValue({
          id: "comment-1",
          userId: "author-1",
        });

        await expect(
          getCommentHistory("author-1", "comment-1", { cursor: "not-a-valid-base64url-json" }),
        ).rejects.toThrow(new CommentAccessError("Invalid pagination cursor.", 400));
      });

      it("rejects cursor with 400 if cursor revision does not exist in the comment's history", async () => {
        prismaMock.comment.findUnique.mockResolvedValue({
          id: "comment-1",
          userId: "author-1",
        });

        const validCursorString = Buffer.from(
          JSON.stringify({ id: "nonexistent-rev", createdAt: new Date().toISOString() }),
        ).toString("base64url");

        prismaMock.commentRevision.findFirst.mockResolvedValue(null);

        await expect(
          getCommentHistory("author-1", "comment-1", { cursor: validCursorString }),
        ).rejects.toThrow(new CommentAccessError("Invalid pagination cursor.", 400));
      });

      it("fetches consecutive pages stably using cursor and skip: 1 without duplicates or gaps", async () => {
        prismaMock.comment.findUnique.mockResolvedValue({
          id: "comment-1",
          userId: "author-1",
        });

        const cursorPayload = { id: "rev-20", createdAt: new Date(1700000020000).toISOString() };
        const cursorString = Buffer.from(JSON.stringify(cursorPayload)).toString("base64url");

        prismaMock.commentRevision.findFirst.mockResolvedValue({ id: "rev-20" });

        const page2Revisions = [
          {
            id: "rev-21",
            commentId: "comment-1",
            editorId: "author-1",
            content: "Content version 21",
            language: "en",
            createdAt: new Date(1700000021000),
            editor: { id: "author-1", name: "Author", username: "author" },
          },
        ];
        prismaMock.commentRevision.findMany.mockResolvedValue(page2Revisions);
        prismaMock.commentModerationAction.findMany.mockResolvedValue([]);

        const result = await getCommentHistory("author-1", "comment-1", {
          cursor: cursorString,
          limit: 20,
        });

        expect(result.revisions).toHaveLength(1);
        expect(result.revisions[0].id).toBe("rev-21");
        expect(result.hasMore).toBe(false);
        expect(result.nextCursor).toBeNull();

        // Verify cursor skip query
        expect(prismaMock.commentRevision.findMany).toHaveBeenCalledWith({
          where: { commentId: "comment-1" },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          take: 21,
          cursor: { id: "rev-20" },
          skip: 1,
          include: { editor: { select: { id: true, name: true, username: true } } },
        });
      });

      it("protects moderator-only reports on paginated history requests", async () => {
        prismaMock.comment.findUnique.mockResolvedValue({
          id: "comment-1",
          userId: "author-1",
        });
        prismaMock.user.findUnique.mockResolvedValue(null); // ordinary user
        prismaMock.commentRevision.findMany.mockResolvedValue([]);
        prismaMock.commentModerationAction.findMany.mockResolvedValue([]);

        const result = await getCommentHistory("author-1", "comment-1", { limit: 10 });

        expect(result.reports).toEqual([]);
        expect(prismaMock.commentReport.findMany).not.toHaveBeenCalled();
      });

      it("controller rejects invalid query parameters with 400 Bad Request", async () => {
        const req = {
          userId: "author-1",
          params: { commentId: "comment-1" },
          query: { limit: "-5" },
        } as unknown as AuthenticatedRequest;
        const res = makeResponse();

        await getCommentRevisionHistory(req, res as unknown as Response);

        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json).toHaveBeenCalledWith(
          expect.objectContaining({
            success: false,
            message: "Invalid pagination options.",
          }),
        );
      });
    });
  });
});

describe("moderation queue service scopes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.user.findUnique.mockResolvedValue({ email: "admin@example.test", role: "ADMIN" });
    prismaMock.comment.findMany.mockResolvedValue([]);
    prismaMock.commentReport.findMany.mockResolvedValue([]);
  });

  it("filters pending comments to the selected course", async () => {
    await listPendingComments("admin-1", { courseId: "course-1" });

    expect(prismaMock.comment.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        status: "PENDING",
        lessonId: { not: null },
        lesson: { is: { courseId: "course-1" } },
      },
    }));
  });

  it("filters open reports to the selected lesson", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ role: "ADMIN" });
    await listCommentReports("admin-1", { lessonId: "lesson-1" });

    expect(prismaMock.commentReport.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { status: "OPEN", comment: { lessonId: "lesson-1" } },
      include: {
        reporter: { select: { username: true } },
        comment: {
          select: {
            id: true,
            content: true,
            status: true,
            parentId: true,
            lesson: { select: { id: true, title: true, course: { select: { id: true, title: true } } } },
          },
        },
      },
    }));
  });

  it("prevents ordinary users from listing or resolving reports", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ role: "USER" });

    await expect(listCommentReports("user-1")).rejects.toMatchObject({ statusCode: 403 });
    await expect(reviewCommentReport("user-1", "report-1", "DISMISSED"))
      .rejects.toMatchObject({ statusCode: 403 });
    expect(prismaMock.commentReport.findMany).not.toHaveBeenCalled();
    expect(prismaMock.commentReport.findFirst).not.toHaveBeenCalled();
  });
});
