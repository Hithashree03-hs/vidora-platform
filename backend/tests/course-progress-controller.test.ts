import type { Response, NextFunction } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthenticatedRequest } from "../src/middleware/auth.js";

const { saveProgressMock } = vi.hoisted(() => ({ saveProgressMock: vi.fn() }));

vi.mock("../src/services/course.service.js", () => ({
  CourseAccessError: class CourseAccessError extends Error {
    constructor(message: string, public readonly statusCode: number) { super(message); }
  },
  enrollUserInCourse: vi.fn(),
  getEnrolledCourse: vi.fn(),
  getPublishedCourses: vi.fn(),
  getUserEnrolledCourses: vi.fn(),
  getAuthorizedLessonStream: vi.fn(),
  saveLessonProgress: saveProgressMock,
}));

import { updateLessonProgress } from "../src/controllers/course.controller.js";

function makeResponse() {
  const response = { status: vi.fn(), json: vi.fn() };
  response.status.mockReturnValue(response);
  response.json.mockReturnValue(response);
  return response;
}

beforeEach(() => vi.clearAllMocks());

describe("lesson progress controller", () => {
  it("rejects unauthenticated progress writes before calling the service", async () => {
    const req = { params: { lessonId: "lesson-1" }, body: { watchedSeconds: 100 } } as unknown as AuthenticatedRequest;
    const res = makeResponse();
    await updateLessonProgress(req, res as unknown as Response, vi.fn() as NextFunction);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(saveProgressMock).not.toHaveBeenCalled();
  });

  it("keeps the legacy completed field compatible but does not pass it as authority", async () => {
    saveProgressMock.mockResolvedValue({ lessonId: "lesson-1", watchedSeconds: 0, completed: false });
    const req = {
      userId: "user-1", params: { lessonId: "lesson-1" }, body: { watchedSeconds: 0, completed: true },
    } as unknown as AuthenticatedRequest;
    const res = makeResponse();
    await updateLessonProgress(req, res as unknown as Response, vi.fn() as NextFunction);
    expect(saveProgressMock).toHaveBeenCalledWith("user-1", "lesson-1", 0);
    expect(res.status).toHaveBeenCalledWith(200);
  });
});
