CREATE TABLE "CommentCaptchaChallenge" (
    "nonce" UUID NOT NULL,
    "userId" TEXT NOT NULL,
    "answerHash" VARCHAR(64) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommentCaptchaChallenge_pkey" PRIMARY KEY ("nonce")
);

CREATE INDEX "CommentCaptchaChallenge_expiresAt_idx"
ON "CommentCaptchaChallenge"("expiresAt");

CREATE INDEX "CommentCaptchaChallenge_userId_expiresAt_idx"
ON "CommentCaptchaChallenge"("userId", "expiresAt");

ALTER TABLE "CommentCaptchaChallenge"
ADD CONSTRAINT "CommentCaptchaChallenge_userId_fkey"
FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
