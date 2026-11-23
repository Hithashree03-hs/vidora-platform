CREATE TABLE "LessonSubtitle" (
    "id" TEXT NOT NULL,
    "lessonId" TEXT NOT NULL,
    "language" VARCHAR(35) NOT NULL,
    "label" VARCHAR(100) NOT NULL,
    "url" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LessonSubtitle_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "LessonSubtitle_lessonId_language_key" ON "LessonSubtitle"("lessonId", "language");
CREATE INDEX "LessonSubtitle_lessonId_idx" ON "LessonSubtitle"("lessonId");

ALTER TABLE "LessonSubtitle"
ADD CONSTRAINT "LessonSubtitle_lessonId_fkey"
FOREIGN KEY ("lessonId") REFERENCES "Lesson"("id") ON DELETE CASCADE ON UPDATE CASCADE;
