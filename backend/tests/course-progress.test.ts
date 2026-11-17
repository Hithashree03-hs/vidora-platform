import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock, watchUsageMock } = vi.hoisted(() => ({
  prismaMock: {
    lesson: { findUnique: vi.fn() },
    enrollment: { findUnique: vi.fn() },
    lessonProgress: { findUnique: vi.fn().mockResolvedValue(null), upsert: vi.fn() },
    subscription: { findMany: vi.fn().mockResolvedValue([]) },
  },
  watchUsageMock: { record: vi.fn().mockResolvedValue({ plan: "FREE", watchedSeconds: 0, limitSeconds: 7200, remainingSeconds: 7200, nextResetTime: new Date("2026-10-22T18:30:00.000Z").toISOString() }) },
}));

vi.mock("../src/config/prisma.js", () => ({ default: prismaMock }));
vi.mock("../src/services/watch-usage.service.js", () => ({
  recordWatchActivity: watchUsageMock.record,
  getWatchUsageForUser: vi.fn(),
}));

import { CourseAccessError, saveLessonProgress } from "../src/services/course.service.js";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-22T00:00:00.000Z"));
  vi.clearAllMocks();
  process.env.LESSON_COMPLETION_THRESHOLD_PERCENT = "90";
  prismaMock.lesson.findUnique.mockResolvedValue({
    id: "lesson-1",
    courseId: "course-1",
    durationSec: 100,
    course: { published: true },
  });
  prismaMock.enrollment.findUnique.mockResolvedValue({ id: "enrollment-1" });
  prismaMock.lessonProgress.upsert.mockImplementation((input: {
    create: { watchedSeconds: number; completed: boolean };
    update: { watchedSeconds: number; completed?: boolean };
  }) => Promise.resolve({
    lessonId: "lesson-1",
    watchedSeconds: input.update.watchedSeconds ?? input.create.watchedSeconds,
    completed: input.update.completed ?? input.create.completed,
    lastWatchedAt: new Date(),
  }));
});

afterEach(() => vi.useRealTimers());

describe("saveLessonProgress", () => {
  it("completes from server-tracked watched coverage at the configured threshold", async () => {
    const userId = "threshold-user";
    await saveLessonProgress(userId, "lesson-1", 0);
    let result;
    for (let second = 10; second <= 80; second += 10) {
      vi.advanceTimersByTime(10_000);
      result = await saveLessonProgress(userId, "lesson-1", second);
    }
    vi.advanceTimersByTime(9_000);
    result = await saveLessonProgress(userId, "lesson-1", 89);
    expect(result.completed).toBe(false);
    vi.advanceTimersByTime(1_000);
    result = await saveLessonProgress(userId, "lesson-1", 90);
    expect(result.completed).toBe(true);
  });

  it("stores a seeked resume position without counting the seek toward completion", async () => {
    const userId = "seek-user";
    await saveLessonProgress(userId, "lesson-1", 0);
    vi.advanceTimersByTime(5_000);
    let result = await saveLessonProgress(userId, "lesson-1", 95);
    expect(result.watchedSeconds).toBe(95);
    expect(result.completed).toBe(false);
    vi.advanceTimersByTime(5_000);
    result = await saveLessonProgress(userId, "lesson-1", 100);
    expect(result.completed).toBe(false);
  });

  it("does not mark a lesson complete when the server has no valid duration", async () => {
    const userId = "unknown-duration-user";
    prismaMock.lesson.findUnique.mockResolvedValue({
      id: "lesson-1", courseId: "course-1", durationSec: 0, course: { published: true },
    });
    await saveLessonProgress(userId, "lesson-1", 0);
    vi.advanceTimersByTime(60_000);
    const result = await saveLessonProgress(userId, "lesson-1", 600);
    expect(result.watchedSeconds).toBe(600);
    expect(result.completed).toBe(false);
  });

  it("preserves authorization for unpublished or non-enrolled lessons", async () => {
    prismaMock.enrollment.findUnique.mockResolvedValue(null);
    await expect(saveLessonProgress("not-enrolled", "lesson-1", 10))
      .rejects.toMatchObject<CourseAccessError>({ statusCode: 403 });
    expect(prismaMock.lessonProgress.upsert).not.toHaveBeenCalled();
  });

  it("preserves existing completion on ordinary progress updates", async () => {
    const userId = "completed-record-user";
    await saveLessonProgress(userId, "lesson-1", 0);
    prismaMock.lessonProgress.upsert.mockImplementationOnce((input: {
      create: { watchedSeconds: number; completed: boolean };
      update: { watchedSeconds: number; completed?: boolean };
    }) => Promise.resolve({
      lessonId: "lesson-1",
      watchedSeconds: input.update.watchedSeconds ?? input.create.watchedSeconds,
      completed: true,
      lastWatchedAt: new Date(),
    }));
    const result = await saveLessonProgress(userId, "lesson-1", 5);
    expect(result.completed).toBe(true);
    expect(prismaMock.lessonProgress.upsert.mock.calls.at(-1)?.[0].update).not.toHaveProperty("completed");
  });

  it("does not turn a failed persistence request into a successful progress result", async () => {
    prismaMock.lessonProgress.upsert.mockRejectedValue(new Error("storage unavailable"));
    await expect(saveLessonProgress("failed-save-user", "lesson-1", 25))
      .rejects.toThrow("storage unavailable");
  });
});
