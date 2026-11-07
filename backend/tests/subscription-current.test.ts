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
    };
    prismaMock.subscription.findMany.mockResolvedValue([subscription]);

    await expect(getCurrentSubscription("user-1")).resolves.toMatchObject({
      plan: SubscriptionPlan.SILVER, status: SubscriptionStatus.ACTIVE, subscription,
    });
  });

  it("reports Free when no paid subscription is current without changing stored records", async () => {
    prismaMock.subscription.findMany.mockResolvedValue([]);

    await expect(getCurrentSubscription("user-1")).resolves.toMatchObject({
      plan: SubscriptionPlan.FREE, status: "FREE", expiresAt: null, subscription: null,
    });
    expect(prismaMock.subscription.findMany).toHaveBeenCalledOnce();
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
    expect(prismaMock.user.updateMany).not.toHaveBeenCalled();
  });
});
