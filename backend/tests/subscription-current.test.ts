import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    subscription: { findMany: vi.fn() },
    user: { updateMany: vi.fn() },
    $transaction: vi.fn(),
  },
}));
vi.mock("../src/config/prisma.js", () => ({ default: prismaMock }));

import { SubscriptionPlan, SubscriptionStatus } from "@prisma/client";
import { getCurrentSubscription } from "../src/services/subscription.service.js";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("current subscription lookup", () => {
  it("returns the current unexpired paid subscription", async () => {
    const subscription = {
      id: "sub-1", userId: "user-1", plan: SubscriptionPlan.SILVER,
      status: SubscriptionStatus.ACTIVE, expiresAt: new Date(Date.now() + 60_000),
      nextRenewalAt: null, renewalEnabled: false,
      razorpayOrderId: "order-1", razorpayPaymentId: "payment-1", invoiceNumber: "VID-20261020-ABC",
    };
    prismaMock.subscription.findMany.mockResolvedValue([subscription]);

    await expect(getCurrentSubscription("user-1")).resolves.toMatchObject({
      plan: SubscriptionPlan.SILVER, status: SubscriptionStatus.ACTIVE, subscription,
      nextRenewalAt: subscription.expiresAt, renewalEnabled: false,
    });
  });

  it("rejects active rows without a verified payment reference", async () => {
    const previousNodeEnv = process.env.NODE_ENV;
    const previousDemoFlag = process.env.DEMO_PAYMENTS_ENABLED;
    prismaMock.subscription.findMany.mockResolvedValue([{
      id: "demo-1", userId: "user-1", plan: SubscriptionPlan.GOLD,
      status: SubscriptionStatus.ACTIVE, expiresAt: new Date(Date.now() + 60_000),
      razorpayOrderId: null, razorpayPaymentId: null, invoiceNumber: "DEMO-123-ABC",
    }]);
    process.env.NODE_ENV = "production";
    process.env.DEMO_PAYMENTS_ENABLED = "true";

    try {
      await expect(getCurrentSubscription("user-1")).resolves.toMatchObject({
        plan: SubscriptionPlan.FREE, status: "FREE", subscription: null,
      });
    } finally {
      if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previousNodeEnv;
      if (previousDemoFlag === undefined) delete process.env.DEMO_PAYMENTS_ENABLED;
      else process.env.DEMO_PAYMENTS_ENABLED = previousDemoFlag;
    }
  });

  it("reports Free when no paid subscription is current without changing stored records", async () => {
    prismaMock.subscription.findMany.mockResolvedValue([]);

    await expect(getCurrentSubscription("user-1")).resolves.toMatchObject({
      plan: SubscriptionPlan.FREE, status: "FREE", expiresAt: null,
      nextRenewalAt: null, renewalEnabled: false, subscription: null,
    });
    expect(prismaMock.subscription.findMany).toHaveBeenCalledOnce();
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
    expect(prismaMock.user.updateMany).not.toHaveBeenCalled();
  });
});
