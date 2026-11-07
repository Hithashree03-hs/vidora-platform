import type { Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthenticatedRequest } from "../src/middleware/auth.js";

const { createLessonCommentMock, editLessonCommentMock } = vi.hoisted(() => ({
  createLessonCommentMock: vi.fn(),
  editLessonCommentMock: vi.fn(),
}));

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
  listLessonComments: vi.fn(),
  listPendingComments: vi.fn(),
  moderateComment: vi.fn(),
  listCommentReports: vi.fn(),
  reviewCommentReport: vi.fn(),
  reportLessonComment: vi.fn(),
  setCommentReaction: vi.fn(),
}));

import { editComment, postLessonComment } from "../src/controllers/comment.controller.js";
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

describe("editComment conflict response", () => {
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
