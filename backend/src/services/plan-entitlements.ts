import { PLAN_CATALOG, type PlanCatalogKey } from "./plan-catalog.js";

export type SubscriptionPlanKey = PlanCatalogKey;

export type PlanEntitlements = {
  maxStreamingQuality: "480p" | "720p" | "1080p";
  maxStreamingHeight: 480 | 720 | 1080;
  dailyWatchMinutes: number | null;
  dailyWatchSeconds: number | null;
  adFree: true;
};

const DEFAULT_ENTITLEMENTS = Object.fromEntries(
  (Object.keys(PLAN_CATALOG) as SubscriptionPlanKey[]).map((plan) => {
    const catalogEntry = PLAN_CATALOG[plan];
    const dailyWatchMinutes = catalogEntry.dailyWatchMinutes;
    return [plan, {
      maxStreamingQuality: catalogEntry.maxStreamingQuality,
      maxStreamingHeight: catalogEntry.maxStreamingHeight,
      dailyWatchMinutes,
      dailyWatchSeconds: dailyWatchMinutes === null ? null : dailyWatchMinutes * 60,
      adFree: catalogEntry.adFree,
    }];
  }),
) as Record<SubscriptionPlanKey, PlanEntitlements>;

function getConfiguredDailyWatchMinutes(plan: SubscriptionPlanKey): number | null {
  const configured = process.env[`DAILY_WATCH_MINUTES_${plan}`]?.trim();
  if (configured === undefined) return DEFAULT_ENTITLEMENTS[plan].dailyWatchMinutes;
  if (/^(unlimited|null)$/iu.test(configured)) return null;
  const value = Number(configured);
  return Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : DEFAULT_ENTITLEMENTS[plan].dailyWatchMinutes;
}

export function getPlanEntitlements(plan: string): PlanEntitlements {
  const safePlan = (plan.toUpperCase() in DEFAULT_ENTITLEMENTS ? plan.toUpperCase() : "FREE") as SubscriptionPlanKey;
  const base = DEFAULT_ENTITLEMENTS[safePlan];
  const dailyWatchMinutes = getConfiguredDailyWatchMinutes(safePlan);
  return {
    ...base,
    dailyWatchMinutes,
    dailyWatchSeconds: dailyWatchMinutes === null ? null : dailyWatchMinutes * 60,
  };
}

export function isQualityAllowedForPlan(plan: string, quality: string): boolean {
  if (quality === "auto") return true;
  const height = Number(quality.match(/^(\d+)p$/u)?.[1]);
  return Number.isFinite(height) && height <= getPlanEntitlements(plan).maxStreamingHeight;
}

export function getIstDayStart(now = new Date()): Date {
  const offsetMs = 5.5 * 60 * 60 * 1000;
  const nowInIst = new Date(now.getTime() + offsetMs);
  nowInIst.setUTCHours(0, 0, 0, 0);
  return new Date(nowInIst.getTime() - offsetMs);
}

