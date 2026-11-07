CREATE TYPE "BillingPeriod" AS ENUM ('MONTHLY', 'QUARTERLY', 'YEARLY');

ALTER TABLE "Subscription"
  ADD COLUMN "billingPeriod" "BillingPeriod" NOT NULL DEFAULT 'MONTHLY',
  ADD COLUMN "invoiceNumber" TEXT,
  ADD COLUMN "renewalEnabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "nextRenewalAt" TIMESTAMP(3);
CREATE UNIQUE INDEX "Subscription_invoiceNumber_key" ON "Subscription"("invoiceNumber");
