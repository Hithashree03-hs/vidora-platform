export type SubscriptionPlanKey = "FREE" | "BRONZE" | "SILVER" | "GOLD";

export type PlanEntitlements = {
  maxStreamingQuality: "480p" | "720p" | "1080p";
  maxStreamingHeight: 480 | 720 | 1080;
  dailyWatchMinutes: number | null;
  dailyWatchSeconds: number | null;
  priorityContent: boolean;
  adFree: true;
};

const DEFAULT_ENTITLEMENTS: Record<SubscriptionPlanKey, PlanEntitlements> = {
  FREE: { maxStreamingQuality: "480p", maxStreamingHeight: 480, dailyWatchMinutes: 120, dailyWatchSeconds: 7_200, priorityContent: false, adFree: true },
  BRONZE: { maxStreamingQuality: "720p", maxStreamingHeight: 720, dailyWatchMinutes: 240, dailyWatchSeconds: 14_400, priorityContent: true, adFree: true },
  SILVER: { maxStreamingQuality: "1080p", maxStreamingHeight: 1080, dailyWatchMinutes: 480, dailyWatchSeconds: 28_800, priorityContent: true, adFree: true },
  GOLD: { maxStreamingQuality: "1080p", maxStreamingHeight: 1080, dailyWatchMinutes: null, dailyWatchSeconds: null, priorityContent: true, adFree: true },
};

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

