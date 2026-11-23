-- CreateTable
CREATE TABLE "SecurityNotification" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" VARCHAR(50) NOT NULL,
    "title" VARCHAR(150) NOT NULL,
    "message" TEXT NOT NULL,
    "read" BOOLEAN NOT NULL DEFAULT false,
    "readAt" TIMESTAMP(3),
    "emailSent" BOOLEAN NOT NULL DEFAULT false,
    "emailError" TEXT,
    "ipAddress" VARCHAR(45),
    "browser" VARCHAR(100),
    "operatingSystem" VARCHAR(100),
    "deviceType" VARCHAR(50),
    "city" VARCHAR(100),
    "state" VARCHAR(100),
    "country" VARCHAR(100),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SecurityNotification_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SecurityNotification_userId_createdAt_idx" ON "SecurityNotification"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "SecurityNotification_userId_read_idx" ON "SecurityNotification"("userId", "read");

-- AddForeignKey
ALTER TABLE "SecurityNotification" ADD CONSTRAINT "SecurityNotification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
