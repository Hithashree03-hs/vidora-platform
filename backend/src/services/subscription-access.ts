import { SubscriptionPlan, SubscriptionStatus } from "@prisma/client";

export type SubscriptionAccessCandidate = {
  plan: SubscriptionPlan | string;
  status: SubscriptionStatus | string;
  expiresAt: Date | null;
  razorpayOrderId: string | null;
  razorpayPaymentId: string | null;
  invoiceNumber: string | null;
};

export function isDemoPaymentsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.NODE_ENV === "development" || env.NODE_ENV === "test") &&
    env.DEMO_PAYMENTS_ENABLED === "true";
}

export function isDemoSubscriptionRecord(subscription: Pick<SubscriptionAccessCandidate,
  "razorpayOrderId" | "razorpayPaymentId" | "invoiceNumber"
>): boolean {
  return subscription.invoiceNumber?.startsWith("DEMO-") === true &&
    subscription.razorpayOrderId === null &&
    subscription.razorpayPaymentId === null;
}

export function hasCurrentPaidSubscriptionAccess(
  subscription: SubscriptionAccessCandidate,
  now = new Date(),
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (
    subscription.plan === SubscriptionPlan.FREE ||
    (subscription.status !== SubscriptionStatus.ACTIVE && subscription.status !== SubscriptionStatus.CANCELLED) ||
    !subscription.expiresAt || subscription.expiresAt <= now
  ) {
    return false;
  }

  if (isDemoSubscriptionRecord(subscription)) return isDemoPaymentsEnabled(env);

  return Boolean(
    subscription.razorpayOrderId &&
    !subscription.razorpayOrderId.startsWith("DEMO-") &&
    subscription.razorpayPaymentId &&
    !subscription.invoiceNumber?.startsWith("DEMO-")
  );
}
