CREATE TABLE "DailyWatchUsage" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "dayStart" TIMESTAMP(3) NOT NULL,
    "watchedSeconds" INTEGER NOT NULL DEFAULT 0,
    "lastHeartbeatAt" TIMESTAMP(3),
    "lastPositionSeconds" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DailyWatchUsage_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "DailyWatchUsage_userId_dayStart_key" ON "DailyWatchUsage"("userId", "dayStart");
CREATE INDEX "DailyWatchUsage_userId_dayStart_idx" ON "DailyWatchUsage"("userId", "dayStart");

ALTER TABLE "DailyWatchUsage" ADD CONSTRAINT "DailyWatchUsage_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
