CREATE TYPE "ThemePreference" AS ENUM ('AUTO', 'LIGHT', 'DARK');
ALTER TABLE "User" ADD COLUMN "theme" "ThemePreference" NOT NULL DEFAULT 'AUTO';

CREATE TABLE "LoginRecord" (
  "id" TEXT NOT NULL, "userId" TEXT NOT NULL, "ipAddress" TEXT,
  "browser" TEXT, "operatingSystem" TEXT, "deviceType" TEXT,
  "city" TEXT, "state" TEXT, "country" TEXT,
  "successful" BOOLEAN NOT NULL DEFAULT false, "verified" BOOLEAN NOT NULL DEFAULT false,
  "event" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "LoginRecord_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "LoginRecord_userId_createdAt_idx" ON "LoginRecord"("userId", "createdAt");
ALTER TABLE "LoginRecord" ADD CONSTRAINT "LoginRecord_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "LoginChallenge" (
  "id" TEXT NOT NULL, "userId" TEXT NOT NULL, "codeHash" TEXT NOT NULL,
  "deviceHash" TEXT NOT NULL, "ipAddress" TEXT, "browser" TEXT,
  "operatingSystem" TEXT, "deviceType" TEXT,
  "expiresAt" TIMESTAMP(3) NOT NULL, "attempts" INTEGER NOT NULL DEFAULT 0,
  "verifiedAt" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "LoginChallenge_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "LoginChallenge_userId_expiresAt_idx" ON "LoginChallenge"("userId", "expiresAt");
ALTER TABLE "LoginChallenge" ADD CONSTRAINT "LoginChallenge_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "TrustedDevice" (
  "id" TEXT NOT NULL, "userId" TEXT NOT NULL, "deviceHash" TEXT NOT NULL,
  "ipAddress" TEXT, "browser" TEXT, "operatingSystem" TEXT, "deviceType" TEXT,
  "trustedUntil" TIMESTAMP(3) NOT NULL, "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "TrustedDevice_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "TrustedDevice_userId_deviceHash_key" ON "TrustedDevice"("userId", "deviceHash");
CREATE INDEX "TrustedDevice_userId_trustedUntil_idx" ON "TrustedDevice"("userId", "trustedUntil");
ALTER TABLE "TrustedDevice" ADD CONSTRAINT "TrustedDevice_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
