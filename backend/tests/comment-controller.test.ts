import type { Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthenticatedRequest } from "../src/middleware/auth.js";

const {
  createLessonCommentMock,
  editLessonCommentMock,
  listLessonCommentsMock,
  listPendingCommentsMock,
  listCommentReportsMock,
  createCommentCaptchaChallengeMock,
  CaptchaStorageError,
} = vi.hoisted(() => {
  class CaptchaStorageError extends Error {}
  return {
    createLessonCommentMock: vi.fn(),
    editLessonCommentMock: vi.fn(),
    listLessonCommentsMock: vi.fn(),
    listPendingCommentsMock: vi.fn(),
    listCommentReportsMock: vi.fn(),
    createCommentCaptchaChallengeMock: vi.fn(),
    CaptchaStorageError,
  };
});

vi.mock("../src/services/comment.service.js", () => ({
  CommentAccessError: class CommentAccessError extends Error {
    constructor(message: string, public readonly statusCode: number) {
      super(message);
    }
  },
  createLessonComment: createLessonCommentMock,
  deleteLessonComment: vi.fn(),
  editLessonComment: editLessonCommentMock,
  getCommentHistory: vi.fn(),
  getCommentTranslation: vi.fn(),
  listLessonComments: listLessonCommentsMock,
  listPendingComments: listPendingCommentsMock,
  moderateComment: vi.fn(),
  listCommentReports: listCommentReportsMock,
  reviewCommentReport: vi.fn(),
  reportLessonComment: vi.fn(),
  setCommentReaction: vi.fn(),
}));
vi.mock("../src/services/comment-captcha.service.js", () => ({
  CommentCaptchaStorageError: CaptchaStorageError,
  createCommentCaptchaChallenge: createCommentCaptchaChallengeMock,
  verifyCommentCaptchaChallenge: vi.fn(),
}));

import {
  editComment,
  getCommentCaptchaChallenge,
  getLessonComments,
  getModerationQueue,
  getReportQueue,
  postLessonComment,
} from "../src/controllers/comment.controller.js";
import { CommentAccessError } from "../src/services/comment.service.js";

function makeResponse() {
  const response = {
    status: vi.fn(),
    json: vi.fn(),
  };
  response.status.mockReturnValue(response);
  response.json.mockReturnValue(response);
  return response;
}

beforeEach(() => vi.clearAllMocks());

describe("postLessonComment", () => {
  it("passes a valid authenticated comment to the service and returns review status", async () => {
    createLessonCommentMock.mockResolvedValue({ id: "comment-1", status: "PENDING" });
    const req = {
      userId: "user-1",
      params: { lessonId: "lesson-1" },
      body: { content: "A useful lesson", language: "en" },
    } as unknown as AuthenticatedRequest;
    const res = makeResponse();

    await postLessonComment(req, res as unknown as Response);

    expect(createLessonCommentMock).toHaveBeenCalledWith(
      "user-1", "lesson-1", "A useful lesson", "en", undefined, undefined,
    );
    expect(res.status).toHaveBeenCalledWith(201);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      success: true,
      message: "Comment submitted for moderation.",
      data: { id: "comment-1", status: "PENDING" },
    }));
  });

  it("passes the backend rate-limit CAPTCHA requirement to the comment service", async () => {
    createLessonCommentMock.mockRejectedValue(new CommentAccessError("CAPTCHA_REQUIRED", 429));
    const req = {
      userId: "user-1",
      params: { lessonId: "lesson-1" },
      body: { content: "A rapid follow-up", language: "en" },
      commentCaptchaRequired: true,
    } as unknown as AuthenticatedRequest;
    const res = makeResponse();

    await postLessonComment(req, res as unknown as Response);

    expect(createLessonCommentMock).toHaveBeenCalledWith(
      "user-1", "lesson-1", "A rapid follow-up", "en", undefined, undefined, true, undefined, undefined,
    );
    expect(res.status).toHaveBeenCalledWith(429);
    expect(res.json).toHaveBeenCalledWith({ success: false, message: "CAPTCHA_REQUIRED" });
  });

  it("passes a reply parent and completed arithmetic challenge to the service", async () => {
    createLessonCommentMock.mockResolvedValue({
      id: "reply-1",
      parentId: "parent-1",
      status: "APPROVED",
    });
    const req = {
      userId: "user-1",
      params: { lessonId: "lesson-1" },
      body: {
        content: "A useful reply",
        language: "en",
        parentId: "parent-1",
        userId: "impersonated-user",
        captchaChallengeToken: "signed-challenge-token",
        captchaAnswer: "7",
      },
    } as unknown as AuthenticatedRequest;
    const res = makeResponse();

    await postLessonComment(req, res as unknown as Response);

    expect(createLessonCommentMock).toHaveBeenCalledWith(
      "user-1",
      "lesson-1",
      "A useful reply",
      "en",
      "parent-1",
      undefined,
      true,
      "signed-challenge-token",
      "7",
    );
    expect(res.status).toHaveBeenCalledWith(201);
  });

  it("rejects malformed BCP 47 comment language tags before creating a comment", async () => {
    const req = {
      userId: "user-1",
      params: { lessonId: "lesson-1" },
      body: { content: "A useful comment", language: "en-a" },
    } as unknown as AuthenticatedRequest;
    const res = makeResponse();

    await postLessonComment(req, res as unknown as Response);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(createLessonCommentMock).not.toHaveBeenCalled();
  });

  it("returns a safe actionable database error code without exposing internal details", async () => {
    createLessonCommentMock.mockRejectedValue({
      code: "P2021",
      message: "private database connection details",
    });
    const req = {
      userId: "user-1",
      params: { lessonId: "lesson-1" },
      body: { content: "A useful lesson", language: "en" },
    } as unknown as AuthenticatedRequest;
    const res = makeResponse();

    await postLessonComment(req, res as unknown as Response);

    const body = res.json.mock.calls[0]?.[0] as { message: string; errorCode: string; referenceId: string };
    expect(res.status).toHaveBeenCalledWith(500);
    expect(body.message).toContain("required comment database table is missing");
    expect(body.message).toContain(body.referenceId);
    expect(body.errorCode).toBe("P2021");
    expect(body.message).not.toContain("private database connection details");
  });
});

describe("getCommentCaptchaChallenge", () => {
  it("returns only the question and signed token", async () => {
    createCommentCaptchaChallengeMock.mockResolvedValue({ question: "Solve: 4 + 5 + 2 = ?", token: "signed-token" });
    const req = { userId: "user-1" } as AuthenticatedRequest;
    const res = makeResponse();

    await getCommentCaptchaChallenge(req, res as unknown as Response);

    expect(res.json).toHaveBeenCalledWith({
      success: true,
      data: { question: "Solve: 4 + 5 + 2 = ?", token: "signed-token" },
    });
  });

  it("fails closed with a safe unavailable response when shared storage fails", async () => {
    createCommentCaptchaChallengeMock.mockRejectedValue(new CaptchaStorageError("database unavailable"));
    const req = { userId: "user-1" } as AuthenticatedRequest;
    const res = makeResponse();

    await getCommentCaptchaChallenge(req, res as unknown as Response);

    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.json).toHaveBeenCalledWith({ success: false, message: "CAPTCHA_STORAGE_UNAVAILABLE" });
  });
});

describe("moderation queue scope", () => {
  it("passes the selected lesson filter to the pending queue", async () => {
    listPendingCommentsMock.mockResolvedValue([]);
    const req = { userId: "admin-1", query: { lessonId: "lesson-1" } } as unknown as AuthenticatedRequest;
    const res = makeResponse();

    await getModerationQueue(req, res as unknown as Response);

    expect(listPendingCommentsMock).toHaveBeenCalledWith("admin-1", { lessonId: "lesson-1" });
    expect(res.status).not.toHaveBeenCalled();
  });

  it("passes the selected course filter to the open reports queue", async () => {
    listCommentReportsMock.mockResolvedValue([]);
    const req = { userId: "admin-1", query: { courseId: "course-1" } } as unknown as AuthenticatedRequest;
    const res = makeResponse();

    await getReportQueue(req, res as unknown as Response);

    expect(listCommentReportsMock).toHaveBeenCalledWith("admin-1", { courseId: "course-1" });
    expect(res.status).not.toHaveBeenCalled();
  });

  it("rejects ambiguous requests that specify both lesson and course", async () => {
    const req = { userId: "admin-1", query: { lessonId: "lesson-1", courseId: "course-1" } } as unknown as AuthenticatedRequest;
    const res = makeResponse();

    await getModerationQueue(req, res as unknown as Response);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(listPendingCommentsMock).not.toHaveBeenCalled();
  });
});

describe("editComment conflict response", () => {
  it("reports that an edited comment is pending when it was sent to moderation", async () => {
    editLessonCommentMock.mockResolvedValue({ id: "comment-1", status: "PENDING" });
    const req = {
      userId: "user-1",
      params: { commentId: "comment-1" },
      body: { content: "Updated comment", language: "en" },
    } as unknown as AuthenticatedRequest;
    const res = makeResponse();

    await editComment(req, res as unknown as Response);

    expect(res.json).toHaveBeenCalledWith({
      success: true,
      message: "Comment updated and sent for review.",
      data: { id: "comment-1", status: "PENDING" },
    });
  });

  it("reports successful update when an edited comment remains approved", async () => {
    editLessonCommentMock.mockResolvedValue({ id: "comment-1", status: "APPROVED" });
    const req = {
      userId: "user-1",
      params: { commentId: "comment-1" },
      body: { content: "Updated comment", language: "en" },
    } as unknown as AuthenticatedRequest;
    const res = makeResponse();

    await editComment(req, res as unknown as Response);

    expect(res.json).toHaveBeenCalledWith({
      success: true,
      message: "Comment updated successfully.",
      data: { id: "comment-1", status: "APPROVED" },
    });
  });

  it("returns the service's 409 reason to the caller", async () => {
    const message = "Comment changed while you were editing. Reload and try again.";
    editLessonCommentMock.mockRejectedValue(new CommentAccessError(message, 409));
    const req = {
      userId: "user-1",
      params: { commentId: "comment-1" },
      body: { content: "Updated comment", language: "en" },
    } as unknown as AuthenticatedRequest;
    const res = makeResponse();

    await editComment(req, res as unknown as Response);

    expect(editLessonCommentMock).toHaveBeenCalledWith("user-1", "comment-1", "Updated comment", "en");
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith({ success: false, message });
  });
});

describe("getLessonComments pagination & sorting endpoint", () => {
  it("returns paginated comments with backward-compatible array data and pagination metadata", async () => {
    const mockItems = [{ id: "comment-1", content: "Hello" }];
    const mockResult = Object.assign([...mockItems], {
      items: mockItems,
      nextCursor: "cursor-token-123",
      hasMore: true,
      limit: 20,
    });
    listLessonCommentsMock.mockResolvedValue(mockResult);

    const req = {
      userId: "user-1",
      params: { lessonId: "lesson-1" },
      query: { sort: "newest", limit: "20" },
    } as unknown as AuthenticatedRequest;
    const res = makeResponse();

    await getLessonComments(req, res as unknown as Response);

    expect(listLessonCommentsMock).toHaveBeenCalledWith("user-1", "lesson-1", {
      sort: "newest",
      cursor: undefined,
      limit: 20,
    });
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      data: mockItems,
      pagination: {
        nextCursor: "cursor-token-123",
        hasMore: true,
        limit: 20,
      },
      nextCursor: "cursor-token-123",
    });
  });

  it("normalizes topLiked sort and passes cursor to service", async () => {
    const mockResult = Object.assign([], {
      items: [],
      nextCursor: null,
      hasMore: false,
      limit: 10,
    });
    listLessonCommentsMock.mockResolvedValue(mockResult);

    const req = {
      userId: "user-1",
      params: { lessonId: "lesson-1" },
      query: { sort: "topLiked", cursor: "valid-cursor", limit: "10" },
    } as unknown as AuthenticatedRequest;
    const res = makeResponse();

    await getLessonComments(req, res as unknown as Response);

    expect(listLessonCommentsMock).toHaveBeenCalledWith("user-1", "lesson-1", {
      sort: "topLiked",
      cursor: "valid-cursor",
      limit: 10,
    });
  });

  it("rejects limits exceeding 50 with 400 Bad Request", async () => {
    const req = {
      userId: "user-1",
      params: { lessonId: "lesson-1" },
      query: { limit: "51" },
    } as unknown as AuthenticatedRequest;
    const res = makeResponse();

    await getLessonComments(req, res as unknown as Response);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        success: false,
        message: expect.stringContaining("at most 50"),
      }),
    );
  });

  it("rejects limits less than 1 with 400 Bad Request", async () => {
    const req = {
      userId: "user-1",
      params: { lessonId: "lesson-1" },
      query: { limit: "0" },
    } as unknown as AuthenticatedRequest;
    const res = makeResponse();

    await getLessonComments(req, res as unknown as Response);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        success: false,
        message: expect.stringContaining("at least 1"),
      }),
    );
  });

  it("rejects non-numeric limit parameter with 400 Bad Request", async () => {
    const req = {
      userId: "user-1",
      params: { lessonId: "lesson-1" },
      query: { limit: "not-a-number" },
    } as unknown as AuthenticatedRequest;
    const res = makeResponse();

    await getLessonComments(req, res as unknown as Response);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        success: false,
      }),
    );
  });

  it("rejects invalid sort options with 400 Bad Request", async () => {
    const req = {
      userId: "user-1",
      params: { lessonId: "lesson-1" },
      query: { sort: "invalidSortOption" },
    } as unknown as AuthenticatedRequest;
    const res = makeResponse();

    await getLessonComments(req, res as unknown as Response);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        success: false,
      }),
    );
  });
});
