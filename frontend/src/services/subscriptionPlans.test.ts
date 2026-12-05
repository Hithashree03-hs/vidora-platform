import { describe, expect, it } from "vitest";
import { parseSubscriptionPlansResponse } from "./subscriptionPlans";

const plans = [
  { id: "FREE", rank: 0, name: "Free", amountPaise: 0, downloadsPerDay: 1, downloadsPerMonth: 30, dailyWatchMinutes: 120, maxStreamingQuality: "480p", adFree: true, billingOptions: [] },
  { id: "BRONZE", rank: 1, name: "Bronze", amountPaise: 19900, downloadsPerDay: 5, downloadsPerMonth: 150, dailyWatchMinutes: 240, maxStreamingQuality: "720p", adFree: true, billingOptions: [
    { period: "MONTHLY", months: 1, amountPaise: 19900 }, { period: "QUARTERLY", months: 3, amountPaise: 53700 }, { period: "YEARLY", months: 12, amountPaise: 191000 },
  ] },
  { id: "SILVER", rank: 2, name: "Silver", amountPaise: 39900, downloadsPerDay: 15, downloadsPerMonth: 450, dailyWatchMinutes: 480, maxStreamingQuality: "1080p", adFree: true, billingOptions: [
    { period: "MONTHLY", months: 1, amountPaise: 39900 }, { period: "QUARTERLY", months: 3, amountPaise: 107700 }, { period: "YEARLY", months: 12, amountPaise: 383000 },
  ] },
  { id: "GOLD", rank: 3, name: "Gold", amountPaise: 69900, downloadsPerDay: null, downloadsPerMonth: null, dailyWatchMinutes: null, maxStreamingQuality: "1080p", adFree: true, billingOptions: [
    { period: "MONTHLY", months: 1, amountPaise: 69900 }, { period: "QUARTERLY", months: 3, amountPaise: 188700 }, { period: "YEARLY", months: 12, amountPaise: 671000 },
  ] },
];

describe("server-owned subscription plan catalog", () => {
  it("accepts a complete plan and price catalog from the API", () => {
    expect(parseSubscriptionPlansResponse({ success: true, data: plans })).toEqual(plans);
  });

  it("rejects incomplete or malformed pricing instead of falling back to local prices", () => {
    expect(parseSubscriptionPlansResponse({ success: true, data: plans.slice(0, 3) })).toBeNull();
    expect(parseSubscriptionPlansResponse({ success: true, data: plans.map((plan) => plan.id === "BRONZE"
      ? { ...plan, billingOptions: plan.billingOptions.map((option) => option.period === "YEARLY" ? { ...option, amountPaise: -1 } : option) }
      : plan) })).toBeNull();
    expect(parseSubscriptionPlansResponse({ success: false, data: plans })).toBeNull();
  });
});
