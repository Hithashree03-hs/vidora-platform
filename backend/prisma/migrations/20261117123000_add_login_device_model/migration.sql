ALTER TABLE "LoginRecord" ADD COLUMN "deviceModel" VARCHAR(100);
ALTER TABLE "LoginChallenge" ADD COLUMN "deviceModel" VARCHAR(100);
ALTER TABLE "TrustedDevice" ADD COLUMN "deviceModel" VARCHAR(100);
ALTER TABLE "Session" ADD COLUMN "deviceModel" VARCHAR(100);
ALTER TABLE "SecurityNotification" ADD COLUMN "deviceModel" VARCHAR(100);
