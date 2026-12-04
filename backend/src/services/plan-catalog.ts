export const PLAN_CATALOG = {
  FREE: {
    rank: 0,
    name: "Free",
    amountPaise: 0,
    durationDays: 0,
    downloadsPerDay: 1,
    downloadsPerMonth: 30,
    dailyWatchMinutes: 120,
    maxStreamingQuality: "480p",
    maxStreamingHeight: 480,
    adFree: true,
  },
  BRONZE: {
    rank: 1,
    name: "Bronze",
    amountPaise: 19900,
    durationDays: 30,
    downloadsPerDay: 5,
    downloadsPerMonth: 150,
    dailyWatchMinutes: 240,
    maxStreamingQuality: "720p",
    maxStreamingHeight: 720,
    adFree: true,
  },
  SILVER: {
    rank: 2,
    name: "Silver",
    amountPaise: 39900,
    durationDays: 30,
    downloadsPerDay: 15,
    downloadsPerMonth: 450,
    dailyWatchMinutes: 480,
    maxStreamingQuality: "1080p",
    maxStreamingHeight: 1080,
    adFree: true,
  },
  GOLD: {
    rank: 3,
    name: "Gold",
    amountPaise: 69900,
    durationDays: 30,
    downloadsPerDay: null,
    downloadsPerMonth: null,
    dailyWatchMinutes: null,
    maxStreamingQuality: "1080p",
    maxStreamingHeight: 1080,
    adFree: true,
  },
} as const;

export type PlanCatalogKey = keyof typeof PLAN_CATALOG;

export function getPlanRank(plan: string): number | undefined {
  if (!Object.prototype.hasOwnProperty.call(PLAN_CATALOG, plan)) return undefined;
  return PLAN_CATALOG[plan as PlanCatalogKey].rank;
}
