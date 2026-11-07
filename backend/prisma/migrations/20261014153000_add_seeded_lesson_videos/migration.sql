UPDATE "Lesson" AS lesson
SET "videoUrl" = 'https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4'
FROM "Course" AS course
WHERE lesson."courseId" = course.id
  AND course.title IN (
    'Complete Web Development',
    'Python Programming Masterclass',
    'UI/UX Design Fundamentals'
  )
  AND lesson."videoUrl" IS NULL;
