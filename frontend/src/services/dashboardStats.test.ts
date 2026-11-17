import { describe, expect, it } from "vitest";
import { computeDashboardStats, formatWatchTime, type EnrolledCourseLike } from "./dashboardStats";

describe("dashboardStats", () => {
  it("returns zero stats for empty enrolled courses", () => {
    const stats = computeDashboardStats([]);
    expect(stats).toEqual({
      enrolledCoursesCount: 0,
      totalLessons: 0,
      completedLessons: 0,
      progressPercent: 0,
      completedCoursesCount: 0,
      inProgressCoursesCount: 0,
      totalWatchTimeSeconds: 0,
    });
  });

  it("calculates progress percentage, completed lessons, and achievements correctly", () => {
    const courses: EnrolledCourseLike[] = [
      {
        id: "c1",
        title: "Course 1",
        lessons: [
          { id: "l1", title: "L1", progress: { watchedSeconds: 300, completed: true } },
          { id: "l2", title: "L2", progress: { watchedSeconds: 400, completed: true } },
        ],
      },
      {
        id: "c2",
        title: "Course 2",
        lessons: [
          { id: "l3", title: "L3", progress: { watchedSeconds: 150, completed: false } },
          { id: "l4", title: "L4", progress: { watchedSeconds: 0, completed: false } },
        ],
      },
    ];

    const stats = computeDashboardStats(courses);
    expect(stats.enrolledCoursesCount).toBe(2);
    expect(stats.totalLessons).toBe(4);
    expect(stats.completedLessons).toBe(2);
    expect(stats.progressPercent).toBe(50);
    expect(stats.completedCoursesCount).toBe(1); // Course 1 has all lessons completed
    expect(stats.inProgressCoursesCount).toBe(1); // Course 2 is in progress
    expect(stats.totalWatchTimeSeconds).toBe(850);
  });

  it("formats watch time into human-readable strings", () => {
    expect(formatWatchTime(0)).toBe("0 mins");
    expect(formatWatchTime(45)).toBe("0 mins");
    expect(formatWatchTime(120)).toBe("2 mins");
    expect(formatWatchTime(3600)).toBe("1h 0m");
    expect(formatWatchTime(5400)).toBe("1h 30m");
  });
});
