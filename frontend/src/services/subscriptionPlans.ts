export type BillingPeriod = "MONTHLY" | "QUARTERLY" | "YEARLY";

export type SubscriptionPlanView = {
  id: "FREE" | "BRONZE" | "SILVER" | "GOLD";
  rank: number;
  name: string;
  amountPaise: number;
  downloadsPerDay: number | null;
  downloadsPerMonth: number | null;
  dailyWatchMinutes: number | null;
  maxStreamingQuality: "480p" | "720p" | "1080p";
  adFree: boolean;
  billingOptions: Array<{ period: BillingPeriod; amountPaise: number; months: number }>;
};

export const BILLING_PERIOD_OPTIONS: Array<{ period: BillingPeriod; label: string }> = [
  { period: "MONTHLY", label: "Monthly" },
  { period: "QUARTERLY", label: "Quarterly" },
  { period: "YEARLY", label: "Yearly" },
];

const PLAN_IDS = ["FREE", "BRONZE", "SILVER", "GOLD"] as const;
const PERIOD_MONTHS: Record<BillingPeriod, number> = { MONTHLY: 1, QUARTERLY: 3, YEARLY: 12 };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonNegativeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0;
}

function isNullableNonNegativeInteger(value: unknown): value is number | null {
  return value === null || isNonNegativeInteger(value);
}

function isPlan(value: unknown): value is SubscriptionPlanView {
  if (!isRecord(value)) return false;
  if (!PLAN_IDS.includes(value.id as (typeof PLAN_IDS)[number])) return false;
  if (!Number.isSafeInteger(value.rank) || value.rank !== PLAN_IDS.indexOf(value.id as (typeof PLAN_IDS)[number])) return false;
  if (typeof value.name !== "string" || !value.name.trim()) return false;
  if (!isNonNegativeInteger(value.amountPaise)) return false;
  if (!isNullableNonNegativeInteger(value.downloadsPerDay)) return false;
  if (!isNullableNonNegativeInteger(value.downloadsPerMonth)) return false;
  if (!isNullableNonNegativeInteger(value.dailyWatchMinutes)) return false;
  if (!["480p", "720p", "1080p"].includes(value.maxStreamingQuality as string)) return false;
  if (typeof value.adFree !== "boolean" || !Array.isArray(value.billingOptions)) return false;

  const seenPeriods = new Set<string>();
  for (const option of value.billingOptions) {
    if (!isRecord(option) || !BILLING_PERIOD_OPTIONS.some(({ period }) => period === option.period)) return false;
    const period = option.period as BillingPeriod;
    if (seenPeriods.has(period) || option.months !== PERIOD_MONTHS[period] || !isNonNegativeInteger(option.amountPaise)) return false;
    seenPeriods.add(period);
  }

  if (value.id === "FREE") return value.amountPaise === 0 && seenPeriods.size === 0;
  return seenPeriods.size === BILLING_PERIOD_OPTIONS.length;
}

/** Accept only the complete server-owned plan catalog; never substitute local prices. */
export function parseSubscriptionPlansResponse(response: unknown): SubscriptionPlanView[] | null {
  if (!isRecord(response) || response.success !== true || !Array.isArray(response.data)) return null;
  if (response.data.length !== PLAN_IDS.length || !response.data.every(isPlan)) return null;
  const ids = new Set(response.data.map((plan) => (plan as SubscriptionPlanView).id));
  if (ids.size !== PLAN_IDS.length || !PLAN_IDS.every((id) => ids.has(id))) return null;
  return response.data as SubscriptionPlanView[];
}
