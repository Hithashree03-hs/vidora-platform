-- CreateTable
CREATE TABLE "CommentTranslation" (
    "id" TEXT NOT NULL,
    "commentId" TEXT NOT NULL,
    "revisionVersion" INTEGER NOT NULL DEFAULT 0,
    "sourceLanguage" VARCHAR(35) NOT NULL,
    "targetLanguage" VARCHAR(35) NOT NULL,
    "translatedText" TEXT NOT NULL,
    "provider" VARCHAR(50) NOT NULL DEFAULT 'http-api',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CommentTranslation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CommentTranslation_commentId_revisionVersion_idx" ON "CommentTranslation"("commentId", "revisionVersion");

-- CreateIndex
CREATE INDEX "CommentTranslation_expiresAt_idx" ON "CommentTranslation"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "CommentTranslation_commentId_revisionVersion_targetLanguage_key" ON "CommentTranslation"("commentId", "revisionVersion", "targetLanguage");

-- AddForeignKey
ALTER TABLE "CommentTranslation" ADD CONSTRAINT "CommentTranslation_commentId_fkey" FOREIGN KEY ("commentId") REFERENCES "Comment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
