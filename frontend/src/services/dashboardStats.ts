export type CourseLessonProgress = {
  watchedSeconds: number;
  completed: boolean;
  lastWatchedAt?: string | null;
};

export type CourseLesson = {
  id: string;
  title: string;
  durationSec?: number;
  progress?: CourseLessonProgress;
};

export type EnrolledCourseLike = {
  id: string;
  title: string;
  lessons: CourseLesson[];
};

export type DashboardLearningStats = {
  enrolledCoursesCount: number;
  totalLessons: number;
  completedLessons: number;
  progressPercent: number;
  completedCoursesCount: number;
  inProgressCoursesCount: number;
  totalWatchTimeSeconds: number;
};

export function computeDashboardStats(enrolledCourses: EnrolledCourseLike[]): DashboardLearningStats {
  if (!enrolledCourses || enrolledCourses.length === 0) {
    return {
      enrolledCoursesCount: 0,
      totalLessons: 0,
      completedLessons: 0,
      progressPercent: 0,
      completedCoursesCount: 0,
      inProgressCoursesCount: 0,
      totalWatchTimeSeconds: 0,
    };
  }

  let totalLessons = 0;
  let completedLessons = 0;
  let completedCoursesCount = 0;
  let inProgressCoursesCount = 0;
  let totalWatchTimeSeconds = 0;

  for (const course of enrolledCourses) {
    const lessons = course.lessons ?? [];
    totalLessons += lessons.length;
    let courseCompletedLessons = 0;
    let courseHasProgress = false;

    for (const lesson of lessons) {
      if (lesson.progress?.completed) {
        completedLessons += 1;
        courseCompletedLessons += 1;
      }
      if (lesson.progress?.watchedSeconds && lesson.progress.watchedSeconds > 0) {
        courseHasProgress = true;
        totalWatchTimeSeconds += lesson.progress.watchedSeconds;
      }
    }

    if (lessons.length > 0 && courseCompletedLessons === lessons.length) {
      completedCoursesCount += 1;
    } else if (courseHasProgress || courseCompletedLessons > 0) {
      inProgressCoursesCount += 1;
    }
  }

  const progressPercent = totalLessons > 0 ? Math.round((completedLessons / totalLessons) * 100) : 0;

  return {
    enrolledCoursesCount: enrolledCourses.length,
    totalLessons,
    completedLessons,
    progressPercent,
    completedCoursesCount,
    inProgressCoursesCount,
    totalWatchTimeSeconds,
  };
}

export function formatWatchTime(totalSeconds: number): string {
  if (!totalSeconds || totalSeconds <= 0) return "0 mins";
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }
  return `${minutes} mins`;
}
