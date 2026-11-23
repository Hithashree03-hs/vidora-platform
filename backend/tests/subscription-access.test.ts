import { describe, expect, it } from "vitest";
import { SubscriptionPlan, SubscriptionStatus } from "@prisma/client";
import { hasCurrentPaidSubscriptionAccess, isDemoPaymentsEnabled, type SubscriptionAccessCandidate } from "../src/services/subscription-access.js";

const future = new Date(Date.now() + 60_000);

function subscription(overrides: Partial<SubscriptionAccessCandidate> = {}): SubscriptionAccessCandidate {
  return {
    plan: SubscriptionPlan.GOLD,
    status: SubscriptionStatus.ACTIVE,
    expiresAt: future,
    razorpayOrderId: "order_123",
    razorpayPaymentId: "pay_123",
    invoiceNumber: "VID-20261112-ABC",
    ...overrides,
  };
}

describe("subscription access eligibility", () => {
  it("allows active verified payments and cancelled access through expiry", () => {
    expect(hasCurrentPaidSubscriptionAccess(subscription(), new Date(), { NODE_ENV: "production" } as NodeJS.ProcessEnv)).toBe(true);
    expect(hasCurrentPaidSubscriptionAccess(subscription({ status: SubscriptionStatus.CANCELLED }), new Date(), { NODE_ENV: "production" } as NodeJS.ProcessEnv)).toBe(true);
  });

  it("allows demo records only with the development/test opt-in", () => {
    const demo = subscription({
      razorpayOrderId: null,
      razorpayPaymentId: null,
      invoiceNumber: "DEMO-123-ABC",
    });
    expect(isDemoPaymentsEnabled({ NODE_ENV: "development", DEMO_PAYMENTS_ENABLED: "true" } as NodeJS.ProcessEnv)).toBe(true);
    expect(hasCurrentPaidSubscriptionAccess(demo, new Date(), { NODE_ENV: "development", DEMO_PAYMENTS_ENABLED: "true" } as NodeJS.ProcessEnv)).toBe(true);
    expect(hasCurrentPaidSubscriptionAccess(demo, new Date(), { NODE_ENV: "production", DEMO_PAYMENTS_ENABLED: "true" } as NodeJS.ProcessEnv)).toBe(false);
    expect(hasCurrentPaidSubscriptionAccess(demo, new Date(), { NODE_ENV: "development", DEMO_PAYMENTS_ENABLED: "false" } as NodeJS.ProcessEnv)).toBe(false);
  });

  it.each([
    ["pending payment", { status: SubscriptionStatus.PENDING }],
    ["failed payment", { status: SubscriptionStatus.FAILED }],
    ["missing payment ID", { razorpayPaymentId: null }],
    ["missing order ID", { razorpayOrderId: null }],
    ["demo order ID", { razorpayOrderId: "DEMO-order", invoiceNumber: "VID-20261112-ABC" }],
    ["expired record", { expiresAt: new Date(Date.now() - 60_000) }],
  ])("rejects paid access for a %s", (_label, overrides) => {
    expect(hasCurrentPaidSubscriptionAccess(subscription(overrides), new Date(), { NODE_ENV: "production", DEMO_PAYMENTS_ENABLED: "true" } as NodeJS.ProcessEnv)).toBe(false);
  });
});
