CREATE TYPE "CommentReactionType" AS ENUM ('LIKE', 'DISLIKE');
CREATE TYPE "CommentReportReason" AS ENUM ('SPAM', 'HARASSMENT', 'OFFENSIVE', 'OTHER');
CREATE TYPE "CommentReportStatus" AS ENUM ('OPEN', 'RESOLVED', 'DISMISSED');

ALTER TABLE "User" ADD COLUMN "avatarUrl" TEXT, ADD COLUMN "location" TEXT;
ALTER TABLE "Comment"
  ADD COLUMN "parentId" TEXT,
  ADD COLUMN "editedAt" TIMESTAMP(3),
  ADD COLUMN "deletedAt" TIMESTAMP(3);
ALTER TABLE "Comment" ADD CONSTRAINT "Comment_parentId_fkey"
  FOREIGN KEY ("parentId") REFERENCES "Comment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "CommentReaction" (
  "id" TEXT NOT NULL,
  "commentId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "type" "CommentReactionType" NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "CommentReaction_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "CommentReaction_commentId_userId_key" ON "CommentReaction"("commentId", "userId");
CREATE INDEX "CommentReaction_commentId_type_idx" ON "CommentReaction"("commentId", "type");
ALTER TABLE "CommentReaction" ADD CONSTRAINT "CommentReaction_commentId_fkey"
  FOREIGN KEY ("commentId") REFERENCES "Comment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CommentReaction" ADD CONSTRAINT "CommentReaction_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "CommentReport" (
  "id" TEXT NOT NULL,
  "commentId" TEXT NOT NULL,
  "reporterId" TEXT NOT NULL,
  "reason" "CommentReportReason" NOT NULL,
  "details" VARCHAR(500),
  "status" "CommentReportStatus" NOT NULL DEFAULT 'OPEN',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "reviewedAt" TIMESTAMP(3),
  "reviewedBy" TEXT,
  CONSTRAINT "CommentReport_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "CommentReport_commentId_reporterId_key" ON "CommentReport"("commentId", "reporterId");
CREATE INDEX "CommentReport_status_createdAt_idx" ON "CommentReport"("status", "createdAt");
ALTER TABLE "CommentReport" ADD CONSTRAINT "CommentReport_commentId_fkey"
  FOREIGN KEY ("commentId") REFERENCES "Comment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CommentReport" ADD CONSTRAINT "CommentReport_reporterId_fkey"
  FOREIGN KEY ("reporterId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "CommentRevision" (
  "id" TEXT NOT NULL,
  "commentId" TEXT NOT NULL,
  "editorId" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "language" VARCHAR(35) NOT NULL DEFAULT 'und',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CommentRevision_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "CommentRevision_commentId_createdAt_idx" ON "CommentRevision"("commentId", "createdAt");
ALTER TABLE "CommentRevision" ADD CONSTRAINT "CommentRevision_commentId_fkey"
  FOREIGN KEY ("commentId") REFERENCES "Comment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CommentRevision" ADD CONSTRAINT "CommentRevision_editorId_fkey"
  FOREIGN KEY ("editorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "CommentModerationAction" (
  "id" TEXT NOT NULL,
  "commentId" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "action" "CommentStatus" NOT NULL,
  "reason" VARCHAR(500),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CommentModerationAction_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "CommentModerationAction_commentId_createdAt_idx" ON "CommentModerationAction"("commentId", "createdAt");
ALTER TABLE "CommentModerationAction" ADD CONSTRAINT "CommentModerationAction_commentId_fkey"
  FOREIGN KEY ("commentId") REFERENCES "Comment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CommentModerationAction" ADD CONSTRAINT "CommentModerationAction_actorId_fkey"
  FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "CommentMention" (
  "id" TEXT NOT NULL,
  "commentId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CommentMention_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "CommentMention_commentId_userId_key" ON "CommentMention"("commentId", "userId");
ALTER TABLE "CommentMention" ADD CONSTRAINT "CommentMention_commentId_fkey"
  FOREIGN KEY ("commentId") REFERENCES "Comment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CommentMention" ADD CONSTRAINT "CommentMention_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
