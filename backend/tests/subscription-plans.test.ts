import { describe, expect, it, vi } from "vitest";

const { dailyLimitMock, monthlyLimitMock } = vi.hoisted(() => ({ dailyLimitMock: vi.fn(), monthlyLimitMock: vi.fn() }));

vi.mock("../src/config/prisma.js", () => ({ default: {} }));
vi.mock("../src/services/razorpay.service.js", () => ({
  createRazorpayOrder: vi.fn(),
  fetchRazorpayOrder: vi.fn(),
  fetchRazorpayPayment: vi.fn(),
  verifyRazorpayPayment: vi.fn(),
}));
vi.mock("../src/services/download.service.js", () => ({ getDailyDownloadLimit: dailyLimitMock, getMonthlyDownloadLimit: monthlyLimitMock }));

import { getSubscriptionOffer, getSubscriptionPlans } from "../src/services/subscription.service.js";

describe("subscription plan catalog", () => {
  it("publishes the four server-owned plans with consistent monthly, quarterly, and yearly prices", async () => {
    dailyLimitMock.mockImplementation((plan: string) => ({ FREE: 1, BRONZE: 5, SILVER: 15, GOLD: Number.POSITIVE_INFINITY })[plan as "FREE" | "BRONZE" | "SILVER" | "GOLD"]);
    monthlyLimitMock.mockImplementation((plan: string) => ({ FREE: 30, BRONZE: 150, SILVER: 450, GOLD: Number.POSITIVE_INFINITY })[plan as "FREE" | "BRONZE" | "SILVER" | "GOLD"]);

    const plans = await getSubscriptionPlans();

    expect(plans.map(({ id }) => id)).toEqual(["FREE", "BRONZE", "SILVER", "GOLD"]);
    expect(plans.map(({ rank }) => rank)).toEqual([0, 1, 2, 3]);
    expect(plans.map(({ downloadsPerDay }) => downloadsPerDay)).toEqual([1, 5, 15, null]);
    expect(plans.map((plan) => plan.amountPaise)).toEqual([0, 19900, 39900, 69900]);
    expect(plans.find(({ id }) => id === "BRONZE")?.billingOptions.map(({ period, amountPaise }) => [period, amountPaise]))
      .toEqual([["MONTHLY", 19900], ["QUARTERLY", 53700], ["YEARLY", 191000]]);
    expect(plans.find(({ id }) => id === "SILVER")?.billingOptions.map(({ period, amountPaise }) => [period, amountPaise]))
      .toEqual([["MONTHLY", 39900], ["QUARTERLY", 107700], ["YEARLY", 383000]]);
    expect(plans.find(({ id }) => id === "GOLD")?.billingOptions.map(({ period, amountPaise }) => [period, amountPaise]))
      .toEqual([["MONTHLY", 69900], ["QUARTERLY", 188700], ["YEARLY", 671000]]);
    expect(plans.find(({ id }) => id === "GOLD")?.downloadsPerMonth).toBeNull();
    expect(plans.find(({ id }) => id === "FREE")?.maxStreamingQuality).toBe("480p");
    expect(plans.find(({ id }) => id === "BRONZE")?.maxStreamingQuality).toBe("720p");
    expect(plans.find(({ id }) => id === "SILVER")?.maxStreamingQuality).toBe("1080p");
  });

  it("rounds public price display from the same offer calculation used for checkout", () => {
    for (const plan of ["BRONZE", "SILVER", "GOLD"] as const) {
      for (const period of ["MONTHLY", "QUARTERLY", "YEARLY"] as const) {
        const catalogEntry = getSubscriptionOffer(plan, period);
        expect(catalogEntry.amountPaise).toBeGreaterThan(0);
        expect(Number.isInteger(catalogEntry.amountPaise)).toBe(true);
      }
    }
  });

  it("publishes the effective download quotas returned by the enforcement service", async () => {
    dailyLimitMock.mockReturnValue(2);
    monthlyLimitMock.mockReturnValue(45);

    const plans = await getSubscriptionPlans();

    expect(plans.every((plan) => plan.downloadsPerDay === 2 && plan.downloadsPerMonth === 45)).toBe(true);
  });
});
