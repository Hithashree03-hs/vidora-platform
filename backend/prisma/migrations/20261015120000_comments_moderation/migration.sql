-- Attach legacy comments to lessons when applicable, retain old comments
-- without a lesson, and store moderation and language metadata.
CREATE TYPE "CommentStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

ALTER TABLE "Comment"
  ADD COLUMN "language" VARCHAR(35) NOT NULL DEFAULT 'und',
  ADD COLUMN "status" "CommentStatus" NOT NULL DEFAULT 'PENDING',
  ADD COLUMN "lessonId" TEXT;

CREATE INDEX "Comment_lessonId_status_createdAt_idx"
  ON "Comment"("lessonId", "status", "createdAt");
CREATE INDEX "Comment_userId_createdAt_idx"
  ON "Comment"("userId", "createdAt");

ALTER TABLE "Comment"
  ADD CONSTRAINT "Comment_lessonId_fkey"
  FOREIGN KEY ("lessonId") REFERENCES "Lesson"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
