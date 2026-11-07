CREATE TYPE "DownloadStatus" AS ENUM ('AUTHORIZED', 'FAILED');

ALTER TABLE "Download"
  ADD COLUMN "plan" "SubscriptionPlan" NOT NULL DEFAULT 'FREE',
  ADD COLUMN "status" "DownloadStatus" NOT NULL DEFAULT 'AUTHORIZED',
  ADD COLUMN "ipAddress" TEXT,
  ADD COLUMN "browser" TEXT,
  ADD COLUMN "operatingSystem" TEXT,
  ADD COLUMN "deviceInfo" TEXT,
  ADD COLUMN "fileSizeBytes" BIGINT;
