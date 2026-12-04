import {

  BillingPeriod,

  SubscriptionPlan,

  SubscriptionStatus,

} from "@prisma/client";

import type { Prisma } from "@prisma/client";

import prisma from "../config/prisma.js";





import * as razorpayService from "./razorpay.service.js";
const {
  createRazorpayOrder,
  fetchRazorpayOrder,
  fetchRazorpayPayment,
  verifyRazorpayPayment,
} = razorpayService;

import { hasCurrentPaidSubscriptionAccess } from "./subscription-access.js";
import { getDailyDownloadLimit, getMonthlyDownloadLimit } from "./download.service.js";
import { getPlanEntitlements } from "./plan-entitlements.js";
import { PLAN_CATALOG } from "./plan-catalog.js";









export const SUBSCRIPTION_PLANS = PLAN_CATALOG;



const BILLING_OPTIONS = {

  MONTHLY: { months: 1, multiplier: 1 },

  QUARTERLY: { months: 3, multiplier: 2.7 },

  YEARLY: { months: 12, multiplier: 9.6 },

} as const;



export function getSubscriptionOffer(plan: Exclude<keyof typeof SUBSCRIPTION_PLANS, "FREE">, period: keyof typeof BILLING_OPTIONS) {

  const option = BILLING_OPTIONS[period];

  const monthlyAmount = SUBSCRIPTION_PLANS[plan].amountPaise;

  return {

    amountPaise: Math.round((monthlyAmount * option.multiplier) / 100) * 100,

    durationDays: option.months * 30,

  };

}



export function addBillingMonths(start: Date, months: number): Date {

  const result = new Date(start);

  const day = result.getUTCDate();

  result.setUTCDate(1);

  result.setUTCMonth(result.getUTCMonth() + months);

  const finalDay = new Date(Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0)).getUTCDate();

  result.setUTCDate(Math.min(day, finalDay));

  return result;

}



export async function getSubscriptionPlans() {

  return Object.entries(SUBSCRIPTION_PLANS).map(([id, plan]) => {

    const dailyDownloadLimit = getDailyDownloadLimit(id as keyof typeof SUBSCRIPTION_PLANS);
    const monthlyDownloadLimit = getMonthlyDownloadLimit(id as keyof typeof SUBSCRIPTION_PLANS);
    const entitlements = getPlanEntitlements(id);

    return {

    id,

    ...plan,

    downloadsPerDay: Number.isFinite(dailyDownloadLimit) ? dailyDownloadLimit : null,
    downloadsPerMonth: Number.isFinite(monthlyDownloadLimit) ? monthlyDownloadLimit : null,
    dailyWatchMinutes: entitlements.dailyWatchMinutes,
    maxStreamingQuality: entitlements.maxStreamingQuality,
    adFree: entitlements.adFree,

    priceRupees: plan.amountPaise / 100,

    billingOptions: id === "FREE"

      ? []

      : Object.entries(BILLING_OPTIONS).map(([period, offer]) => ({

          period,

          months: offer.months,

          amountPaise: getSubscriptionOffer(id as Exclude<keyof typeof SUBSCRIPTION_PLANS, "FREE">, period as keyof typeof BILLING_OPTIONS).amountPaise,

          priceRupees: getSubscriptionOffer(id as Exclude<keyof typeof SUBSCRIPTION_PLANS, "FREE">, period as keyof typeof BILLING_OPTIONS).amountPaise / 100,

        })),

  };

  });

}



export async function getCurrentSubscription(userId: string) {

  const now = new Date();



  const subscriptions = await prisma.subscription.findMany({

    where: {

      userId,

      status: {

        in: [SubscriptionStatus.ACTIVE, SubscriptionStatus.CANCELLED],

      },

      expiresAt: { gt: now },

    },

    orderBy: [{ startedAt: "desc" }, { createdAt: "desc" }],

  });



  const current = subscriptions.find(

    (subscription) => hasCurrentPaidSubscriptionAccess(subscription, now),

  );



  if (!current) {

    return {

      plan: SubscriptionPlan.FREE,

      status: "FREE",

      expiresAt: null,
      nextRenewalAt: null,
      renewalEnabled: false,

      subscription: null,

    };

  }



  return {

    plan: current.plan,

    status: current.status,

    paymentStatus: current.razorpayPaymentId ? "VERIFIED" : "DEMO",

    expiresAt: current.expiresAt,
    nextRenewalAt: current.nextRenewalAt ?? current.expiresAt,
    renewalEnabled: current.renewalEnabled,

    subscription: current,

  };

}



export async function getSubscriptionHistory(userId: string) {

  return prisma.subscription.findMany({

    where: { userId },

    orderBy: { createdAt: "desc" },

    take: 100,

    select: {

      id: true,

      plan: true,

      billingPeriod: true,

      status: true,

      amountPaise: true,

      currency: true,

      razorpayOrderId: true,

      razorpayPaymentId: true,

      invoiceNumber: true,

      startedAt: true,

      expiresAt: true,

      nextRenewalAt: true,

      renewalEnabled: true,

      createdAt: true,

    },

  });

}



/** Apply a successful plan change immediately and retire any previous access. */

export async function applySubscriptionPlanChange(

  tx: Prisma.TransactionClient,

  userId: string,

  plan: SubscriptionPlan,

  now: Date,

  preserveSamePlanUntilExpiry = false,

) {

  if (preserveSamePlanUntilExpiry) {

    await tx.subscription.updateMany({

      where: { userId, plan, status: SubscriptionStatus.ACTIVE, expiresAt: { gt: now } },

      data: {

        status: SubscriptionStatus.CANCELLED,

        cancelledAt: now,

        renewalEnabled: false,

        nextRenewalAt: null,

      },

    });

  }

  await tx.subscription.updateMany({

    where: {

      userId,

      status: { in: [SubscriptionStatus.ACTIVE, SubscriptionStatus.CANCELLED] },

      plan: preserveSamePlanUntilExpiry
        ? { notIn: [SubscriptionPlan.FREE, plan] }
        : { not: SubscriptionPlan.FREE },

      expiresAt: { gt: now },

    },

    data: { status: SubscriptionStatus.EXPIRED },

  });



  await tx.user.update({ where: { id: userId }, data: { plan } });

}





type PendingRazorpayInspectionState = "NO_ACTIVE_PAYMENT" | "GENUINELY_PENDING" | "ALREADY_PAID";
type PendingRazorpayInspection = {
  state: PendingRazorpayInspectionState;
  order?: {
    id: string;
    receipt: string;
    amount: number;
    amount_paid: number;
    currency: string;
    status: string;
    attempts: number;
  };
};
const ORDER_CREATION_RESERVATION_TIMEOUT_MS = 2 * 60 * 1000;

function isRecoverableSubscriptionStatus(subscription: {
  status: SubscriptionStatus;
  razorpayOrderId: string | null;
}): boolean {
  return (
    subscription.status === SubscriptionStatus.PENDING ||
    (subscription.status === SubscriptionStatus.FAILED && Boolean(subscription.razorpayOrderId))
  );
}

function isCancellationFencedSubscription(subscription: {
  status: SubscriptionStatus;
  razorpayOrderId: string | null;
  invoiceNumber: string | null;
}): boolean {
  return subscription.status === SubscriptionStatus.CANCELLED &&
    Boolean(subscription.razorpayOrderId) &&
    subscription.invoiceNumber === null;
}

async function inspectPendingRazorpaySubscription(subscription: {
  id: string;
  razorpayOrderId: string | null;
  razorpayPaymentId: string | null;
  amountPaise: number;
  currency: string;
}): Promise<PendingRazorpayInspection> {
  if (!subscription.razorpayOrderId) return { state: "GENUINELY_PENDING" };
  if (subscription.razorpayPaymentId) return { state: "ALREADY_PAID" };

  try {
    const order = await fetchRazorpayOrder(subscription.razorpayOrderId) as {
      id?: unknown;
      status?: unknown;
      attempts?: unknown;
      amount?: unknown;
      amount_paid?: unknown;
      currency?: unknown;
      receipt?: unknown;
    } | null | undefined;
    if (!order || typeof order !== "object" || typeof order.status !== "string") {
      return { state: "GENUINELY_PENDING" };
    }
    if (
      order.id !== subscription.razorpayOrderId ||
      order.receipt !== subscription.id ||
      order.amount !== subscription.amountPaise ||
      order.currency !== subscription.currency ||
      !Number.isSafeInteger(order.amount_paid) ||
      (order.amount_paid as number) < 0 ||
      !Number.isSafeInteger(order.attempts) ||
      (order.attempts as number) < 0
    ) {
      return { state: "GENUINELY_PENDING" };
    }

    const validatedOrder = {
      id: order.id as string,
      receipt: order.receipt as string,
      amount: order.amount as number,
      amount_paid: order.amount_paid as number,
      currency: order.currency as string,
      status: order.status,
      attempts: order.attempts as number,
    };
    if (order.status === "paid" || validatedOrder.amount_paid > 0) {
      return { state: "ALREADY_PAID", order: validatedOrder };
    }
    if (order.status !== "created" && order.status !== "attempted") {
      return { state: "GENUINELY_PENDING", order: validatedOrder };
    }

    const fetchOrderPaymentsFn = (razorpayService as {
      fetchRazorpayOrderPayments?: (
        orderId: string,
      ) => Promise<{
        entity?: unknown;
        count?: unknown;
        has_more?: unknown;
        items?: Array<{
          entity?: unknown;
          id?: unknown;
          order_id?: unknown;
          amount?: unknown;
          currency?: unknown;
          status?: unknown;
        } | null | undefined>;
      } | null | undefined>;
    }).fetchRazorpayOrderPayments;
    if (typeof fetchOrderPaymentsFn !== "function") {
      return { state: "GENUINELY_PENDING", order: validatedOrder };
    }

    const payments = await fetchOrderPaymentsFn(subscription.razorpayOrderId);
    if (!payments || typeof payments !== "object" || Array.isArray(payments) || !Array.isArray(payments.items)) {
      return { state: "GENUINELY_PENDING", order: validatedOrder };
    }
    if (
      payments.entity !== "collection" ||
      !Number.isSafeInteger(payments.count) ||
      (payments.count as number) < 0 ||
      payments.count !== payments.items.length ||
      ("has_more" in payments && payments.has_more !== false)
    ) {
      return { state: "GENUINELY_PENDING", order: validatedOrder };
    }

    let hasCapturedPayment = false;
    for (const payment of payments.items) {
      if (
        !payment ||
        typeof payment !== "object" ||
        payment.entity !== "payment" ||
        typeof payment.id !== "string" ||
        payment.id.length === 0 ||
        payment.order_id !== subscription.razorpayOrderId ||
        payment.amount !== subscription.amountPaise ||
        payment.currency !== subscription.currency ||
        typeof payment.status !== "string" ||
        !["created", "authorized", "captured", "failed", "refunded"].includes(payment.status)
      ) {
        return { state: "GENUINELY_PENDING", order: validatedOrder };
      }
      if (payment.status === "captured") hasCapturedPayment = true;
    }
    if (hasCapturedPayment) return { state: "ALREADY_PAID", order: validatedOrder };
    if (
      order.status === "created" &&
      validatedOrder.attempts === 0 &&
      validatedOrder.amount_paid === 0 &&
      payments.items.length === 0
    ) {
      return { state: "NO_ACTIVE_PAYMENT", order: validatedOrder };
    }
    // Failed payment records can later transition to captured. An attempted order
    // remains unresolved until the order itself is authoritatively paid or expires.
    // Any listed payment on a zero-attempt order is contradictory and is not reused.
    return { state: "GENUINELY_PENDING", order: validatedOrder };
  } catch {
    return { state: "GENUINELY_PENDING" };
  }
}

async function classifyPendingSubscriptionsForCleanup<T extends {
  id: string;
  razorpayOrderId: string | null;
  razorpayPaymentId: string | null;
  amountPaise: number;
  currency: string;
}>(rows: T[]): Promise<{
  clearableIds: string[];
  remainingRows: T[];
  remainingCount: number;
  hasPaid: boolean;
}> {
  const clearableIds: string[] = [];
  const remainingRows: T[] = [];
  let hasPaid = false;

  for (const row of rows) {
    const inspection = await inspectPendingRazorpaySubscription(row);
    if (inspection.state === "NO_ACTIVE_PAYMENT") {
      clearableIds.push(row.id);
    } else {
      remainingRows.push(row);
      if (inspection.state === "ALREADY_PAID") hasPaid = true;
    }
  }

  return { clearableIds, remainingRows, remainingCount: remainingRows.length, hasPaid };
}

async function fenceOlderUnpaidSubscriptionOrders(
  tx: Prisma.TransactionClient,
  userId: string,
  newerSubscriptionId: string,
): Promise<void> {
  // CANCELLED + provider order + no invoice is the existing durable fence used
  // for captured orders that must be reconciled instead of activated.
  await tx.subscription.updateMany({
    where: {
      userId,
      id: { not: newerSubscriptionId },
      status: SubscriptionStatus.FAILED,
      razorpayOrderId: { not: null },
      razorpayPaymentId: null,
      invoiceNumber: null,
    },
    data: { status: SubscriptionStatus.CANCELLED },
  });
}

export async function createSubscriptionOrder(

  userId: string,

  planName: string,

  billingPeriod: string = "MONTHLY",

) {

  if (!Object.prototype.hasOwnProperty.call(SUBSCRIPTION_PLANS, planName)) {

    throw new Error("INVALID_PLAN");

  }



  const plan = SUBSCRIPTION_PLANS[

    planName as keyof typeof SUBSCRIPTION_PLANS

  ];



  if (!(billingPeriod in BILLING_OPTIONS)) throw new Error("INVALID_BILLING_PERIOD");

  if (plan.amountPaise <= 0) {

    throw new Error("FREE_PLAN_NO_PAYMENT");

  }

  const offer = getSubscriptionOffer(planName as Exclude<keyof typeof SUBSCRIPTION_PLANS, "FREE">, billingPeriod as keyof typeof BILLING_OPTIONS);

  const checkoutConfigId = process.env.RAZORPAY_CHECKOUT_CONFIG_ID?.trim() || undefined;
  const staleReservationBefore = new Date(Date.now() - ORDER_CREATION_RESERVATION_TIMEOUT_MS);

  const initialReservation = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${userId}), hashtext('subscription-order'))::text`;

    const pending = await tx.subscription.findMany({
      where: { userId, status: SubscriptionStatus.PENDING },
      orderBy: { createdAt: "desc" },
      take: 5,
    });

    const staleIds: string[] = [];
    const validPending: typeof pending = [];
    for (const p of pending) {
      if (!p.razorpayOrderId) {
        if (p.createdAt <= staleReservationBefore) {
          staleIds.push(p.id);
        } else {
          validPending.push(p);
        }
      } else {
        validPending.push(p);
      }
    }
    if (staleIds.length > 0) {
      await tx.subscription.updateMany({
        where: {
          id: { in: staleIds },
          userId,
          status: SubscriptionStatus.PENDING,
          razorpayOrderId: null,
          razorpayPaymentId: null,
        },
        data: { status: SubscriptionStatus.FAILED },
      });
    }

    if (validPending.length === 1) {
      const existing = validPending[0];
      if (existing.plan === planName && existing.billingPeriod === billingPeriod && existing.razorpayOrderId) {
        if (existing.razorpayPaymentId) {
          throw new Error("PAYMENT_CONFIRMATION_PENDING");
        }
        return { mode: "existing" as const, subscription: existing };
      }
    }

    if (validPending.length > 0) {
      return { mode: "conflict" as const, pendingRows: validPending };
    }

    const subscription = await tx.subscription.create({
      data: {
        userId,
        plan: planName as SubscriptionPlan,
        billingPeriod: billingPeriod as BillingPeriod,
        status: SubscriptionStatus.PENDING,
        amountPaise: offer.amountPaise,
        currency: "INR",
      },
    });
    await fenceOlderUnpaidSubscriptionOrders(tx, userId, subscription.id);

    return { mode: "created" as const, subscription };
  });

  type ReservationSubscription = Extract<
    typeof initialReservation,
    { subscription: unknown }
  >["subscription"];

  let reservation:
    | { subscription: ReservationSubscription; existingOrder: true }
    | { subscription: ReservationSubscription; existingOrder: false };

  if (initialReservation.mode === "conflict") {
    const inspected = await classifyPendingSubscriptionsForCleanup(initialReservation.pendingRows);
    const clearableIds = [...inspected.clearableIds];
    if (inspected.remainingCount === 0 && !inspected.hasPaid) {
      const reusablePending = initialReservation.pendingRows.find((row) =>
        row.plan === planName &&
        row.billingPeriod === billingPeriod &&
        Boolean(row.razorpayOrderId) &&
        clearableIds.includes(row.id),
      );
      if (reusablePending) {
        clearableIds.splice(clearableIds.indexOf(reusablePending.id), 1);
      }
    }
    const conflictingRemainingSingle =
      inspected.remainingCount === 1 &&
      (inspected.remainingRows[0].plan !== planName ||
        inspected.remainingRows[0].billingPeriod !== billingPeriod ||
        !inspected.remainingRows[0].razorpayOrderId);

    if (inspected.hasPaid || inspected.remainingCount > 1 || conflictingRemainingSingle) {
      if (clearableIds.length > 0) {
        await prisma.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${userId}), hashtext('subscription-order'))::text`;
          await tx.subscription.updateMany({
            where: {
              id: { in: clearableIds },
              userId,
              status: SubscriptionStatus.PENDING,
              razorpayPaymentId: null,
            },
            data: { status: SubscriptionStatus.FAILED },
          });
        });
      }
      if (inspected.hasPaid) {
        throw new Error("PAYMENT_CONFIRMATION_PENDING");
      }
      if (inspected.remainingCount > 1) {
        throw new Error("SUBSCRIPTION_ORDERS_REQUIRE_REVIEW");
      }
      throw new Error("SUBSCRIPTION_PAYMENT_PENDING");
    }

    const resolvedReservation = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${userId}), hashtext('subscription-order'))::text`;
      if (clearableIds.length > 0) {
        await tx.subscription.updateMany({
          where: {
            id: { in: clearableIds },
            userId,
            status: SubscriptionStatus.PENDING,
            razorpayPaymentId: null,
          },
          data: { status: SubscriptionStatus.CANCELLED },
        });
      }

      const remainingPending = await tx.subscription.findMany({
        where: { userId, status: SubscriptionStatus.PENDING },
        orderBy: { createdAt: "desc" },
        take: 5,
      });
      if (remainingPending.length > 1) throw new Error("SUBSCRIPTION_ORDERS_REQUIRE_REVIEW");
      if (remainingPending.length === 1) {
        const existing = remainingPending[0];
        if (existing.razorpayPaymentId) {
          throw new Error("PAYMENT_CONFIRMATION_PENDING");
        }
        if (existing.plan !== planName || existing.billingPeriod !== billingPeriod || !existing.razorpayOrderId) {
          throw new Error("SUBSCRIPTION_PAYMENT_PENDING");
        }
        return { subscription: existing, existingOrder: true as const };
      }

      const subscription = await tx.subscription.create({
        data: {
          userId,
          plan: planName as SubscriptionPlan,
          billingPeriod: billingPeriod as BillingPeriod,
          status: SubscriptionStatus.PENDING,
          amountPaise: offer.amountPaise,
          currency: "INR",
        },
      });
      await fenceOlderUnpaidSubscriptionOrders(tx, userId, subscription.id);
      return { subscription, existingOrder: false as const };
    });
    reservation = resolvedReservation;
  } else if (initialReservation.mode === "existing") {
    reservation = { subscription: initialReservation.subscription, existingOrder: true };
  } else {
    reservation = { subscription: initialReservation.subscription, existingOrder: false };
  }



  if (reservation.existingOrder) {

    const inspection = await inspectPendingRazorpaySubscription(reservation.subscription);
    if (inspection.state === "ALREADY_PAID") {
      throw new Error("PAYMENT_CONFIRMATION_PENDING");
    }
    if (inspection.state !== "NO_ACTIVE_PAYMENT" || !inspection.order) {
      throw new Error("SUBSCRIPTION_PAYMENT_PENDING");
    }
    const order = inspection.order;

    const stillPending = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${userId}), hashtext('subscription-order'))::text`;
      const current = await tx.subscription.findUnique({ where: { id: reservation.subscription.id } });
      return Boolean(
        current &&
        current.userId === userId &&
        current.status === SubscriptionStatus.PENDING &&
        current.razorpayOrderId === order.id &&
        current.razorpayPaymentId === null,
      );
    });
    if (!stillPending) throw new Error("SUBSCRIPTION_ORDER_RESERVATION_LOST");

    return {

      subscriptionId: reservation.subscription.id,

      orderId: order.id,

      amount: order.amount,

      currency: order.currency,

      plan: SUBSCRIPTION_PLANS[reservation.subscription.plan].name,

      billingPeriod: reservation.subscription.billingPeriod,

      keyId: process.env.RAZORPAY_KEY_ID,

      checkoutConfigId,

      resumed: true,

    };

  }



  const subscription = reservation.subscription;



  try {

    const order = await createRazorpayOrder(

      offer.amountPaise,

      subscription.id,

      checkoutConfigId,

    );

    if (
      !order ||
      typeof order.id !== "string" ||
      order.id.length === 0 ||
      order.receipt !== subscription.id ||
      order.amount !== offer.amountPaise ||
      order.amount_paid !== 0 ||
      order.currency !== "INR" ||
      order.attempts !== 0 ||
      order.status !== "created"
    ) {
      throw new Error("PAYMENT_ORDER_MISMATCH");
    }

    const attached = await prisma.subscription.updateMany({
      where: {
        id: subscription.id,
        userId,
        status: SubscriptionStatus.PENDING,
        razorpayOrderId: null,
        razorpayPaymentId: null,
      },
      data: { razorpayOrderId: order.id },
    });
    if (attached.count !== 1) throw new Error("SUBSCRIPTION_ORDER_RESERVATION_LOST");



    return {

      subscriptionId: subscription.id,

      orderId: order.id,

      amount: order.amount,

      currency: order.currency,

      plan: plan.name,

      billingPeriod,

      keyId: process.env.RAZORPAY_KEY_ID,
      checkoutConfigId: (order as { checkout_config_id?: string }).checkout_config_id !== undefined
        ? (order as { checkout_config_id?: string }).checkout_config_id
        : checkoutConfigId,
    };

  } catch (error) {

    await prisma.subscription.updateMany({

      where: {
        id: subscription.id,
        status: SubscriptionStatus.PENDING,
        razorpayOrderId: null,
        razorpayPaymentId: null,
      },

      data: { status: SubscriptionStatus.FAILED },

    });

    throw error;

  }

}



export async function verifySubscriptionPayment(

  userId: string,

  subscriptionId: string,

  orderId: string,

  paymentId: string,

  signature: string,

) {

  const subscription = await prisma.subscription.findFirst({

    where: {

      id: subscriptionId,

      userId,

      razorpayOrderId: orderId,

    },

  });



  if (!subscription) {

    throw new Error("SUBSCRIPTION_ORDER_NOT_FOUND");

  }



  if (!verifyRazorpayPayment(orderId, paymentId, signature)) throw new Error("INVALID_PAYMENT_SIGNATURE");

  if (subscription.status === SubscriptionStatus.ACTIVE) {

    if (subscription.razorpayPaymentId === paymentId) {

      return {

        success: true, plan: subscription.plan, billingPeriod: subscription.billingPeriod,

        activatedNow: false, paymentId, orderId, amountPaise: subscription.amountPaise,

        currency: subscription.currency, invoiceNumber: subscription.invoiceNumber,

        expiresAt: subscription.expiresAt,

      };

    }

    throw new Error("SUBSCRIPTION_ALREADY_ACTIVATED");

  }



  if (!isRecoverableSubscriptionStatus(subscription) && !isCancellationFencedSubscription(subscription)) {

    throw new Error("SUBSCRIPTION_NOT_PENDING");

  }



  return activateCapturedPayment(subscription, paymentId, signature);

}



async function activateCapturedPayment(

  subscription: { id: string; userId: string; plan: SubscriptionPlan; billingPeriod: BillingPeriod; amountPaise: number; currency: string; razorpayOrderId: string | null; status: SubscriptionStatus; createdAt: Date; razorpayPaymentId: string | null; invoiceNumber: string | null; expiresAt: Date | null },

  paymentId: string,

  checkoutSignature?: string,

) {

  const orderId = subscription.razorpayOrderId;

  if (!orderId) throw new Error("SUBSCRIPTION_ORDER_NOT_FOUND");

  if (subscription.status === SubscriptionStatus.ACTIVE) {

    if (subscription.razorpayPaymentId === paymentId) {

      return {

        success: true, plan: subscription.plan, billingPeriod: subscription.billingPeriod,

        activatedNow: false, paymentId, orderId, amountPaise: subscription.amountPaise,

        currency: subscription.currency, invoiceNumber: subscription.invoiceNumber, expiresAt: subscription.expiresAt,

      };

    }

    throw new Error("SUBSCRIPTION_ALREADY_ACTIVATED");

  }

  if (!isRecoverableSubscriptionStatus(subscription) && !isCancellationFencedSubscription(subscription)) {
    throw new Error("SUBSCRIPTION_NOT_PENDING");
  }

  if (subscription.razorpayPaymentId && subscription.razorpayPaymentId !== paymentId) {

    throw new Error("SUBSCRIPTION_ORDER_HAS_DIFFERENT_PAYMENT");

  }



  const [payment, order] = await Promise.all([fetchRazorpayPayment(paymentId), fetchRazorpayOrder(orderId)]);

  if (

    payment.id !== paymentId || payment.order_id !== orderId || payment.status !== "captured" ||

    payment.amount !== subscription.amountPaise || payment.currency !== subscription.currency ||

    order.id !== orderId || order.receipt !== subscription.id || order.amount !== subscription.amountPaise ||

    order.currency !== subscription.currency || order.status !== "paid"

  ) throw new Error("PAYMENT_NOT_CONFIRMED");



  const now = new Date();

  const invoiceNumber = `VID-${now.toISOString().slice(0, 10).replace(/-/gu, "")}-${subscription.id.slice(-8).toUpperCase()}`;



  const result = await prisma.$transaction(async (tx) => {

    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${subscription.userId}), hashtext('subscription-order'))::text`;

    const currentTarget = await tx.subscription.findUnique({ where: { id: subscription.id } });

    if (currentTarget?.status === SubscriptionStatus.ACTIVE && currentTarget.razorpayPaymentId === paymentId) {

      return {

        superseded: false as const, duplicate: true as const,

        invoiceNumber: currentTarget.invoiceNumber, expiresAt: currentTarget.expiresAt,

      };

    }

    if (
      !currentTarget ||
      (!isRecoverableSubscriptionStatus(currentTarget) && !isCancellationFencedSubscription(currentTarget))
    ) throw new Error("SUBSCRIPTION_ALREADY_PROCESSED");

    if (currentTarget.razorpayPaymentId && currentTarget.razorpayPaymentId !== paymentId) {

      throw new Error("SUBSCRIPTION_ORDER_HAS_DIFFERENT_PAYMENT");

    }

    if (isCancellationFencedSubscription(currentTarget)) {
      if (currentTarget.razorpayPaymentId === paymentId) {
        return { superseded: true as const };
      }

      const recorded = await tx.subscription.updateMany({
        where: {
          id: subscription.id,
          userId: subscription.userId,
          status: SubscriptionStatus.CANCELLED,
          razorpayOrderId: orderId,
          razorpayPaymentId: null,
          invoiceNumber: null,
        },
        data: {
          razorpayPaymentId: paymentId,
          ...(checkoutSignature ? { razorpaySignature: checkoutSignature } : {}),
        },
      });

      if (recorded.count !== 1) {
        const current = await tx.subscription.findUnique({ where: { id: subscription.id } });
        if (
          current &&
          isCancellationFencedSubscription(current) &&
          current.razorpayPaymentId === paymentId
        ) {
          return { superseded: true as const };
        }
        throw new Error("SUBSCRIPTION_ALREADY_PROCESSED");
      }

      return { superseded: true as const };
    }

    if (currentTarget.status === SubscriptionStatus.FAILED && currentTarget.razorpayPaymentId === paymentId) {

      const fenced = await tx.subscription.updateMany({
        where: {
          id: subscription.id,
          userId: subscription.userId,
          status: SubscriptionStatus.FAILED,
          razorpayOrderId: orderId,
          razorpayPaymentId: paymentId,
          invoiceNumber: null,
        },
        data: {
          status: SubscriptionStatus.CANCELLED,
          cancelledAt: now,
          renewalEnabled: false,
          nextRenewalAt: null,
        },
      });
      if (fenced.count !== 1) {
        const current = await tx.subscription.findUnique({ where: { id: subscription.id } });
        if (!current || !isCancellationFencedSubscription(current) || current.razorpayPaymentId !== paymentId) {
          throw new Error("SUBSCRIPTION_ALREADY_PROCESSED");
        }
      }

      return { superseded: true as const };

    }

    const newerPendingReservation = await tx.subscription.findFirst({
      where: {
        id: { not: subscription.id },
        userId: subscription.userId,
        status: SubscriptionStatus.PENDING,
      },
      select: { id: true },
    });

    const newerActive = await tx.subscription.findFirst({

      where: {

        id: { not: subscription.id },

        userId: subscription.userId,

        status: { in: [SubscriptionStatus.ACTIVE, SubscriptionStatus.CANCELLED] },

        startedAt: { gt: subscription.createdAt },

        expiresAt: { gt: now },

      },

      select: { id: true },

    });

    if (newerPendingReservation || newerActive) {

      const recorded = await tx.subscription.updateMany({

        where: {
          id: subscription.id,
          userId: subscription.userId,
          status: currentTarget.status,
          razorpayOrderId: orderId,
          invoiceNumber: null,
          OR: [{ razorpayPaymentId: null }, { razorpayPaymentId: paymentId }],
        },

        data: {
          status: SubscriptionStatus.CANCELLED,
          razorpayPaymentId: paymentId,
          cancelledAt: now,
          renewalEnabled: false,
          nextRenewalAt: null,
          ...(checkoutSignature ? { razorpaySignature: checkoutSignature } : {}),
        },

      });

      if (recorded.count !== 1) {
        const current = await tx.subscription.findUnique({ where: { id: subscription.id } });
        if (current && isCancellationFencedSubscription(current) && current.razorpayPaymentId === paymentId) {
          return { superseded: true as const };
        }
        throw new Error("SUBSCRIPTION_ALREADY_PROCESSED");
      }

      return { superseded: true as const };

    }

    // Manual renewals of the same plan extend access from its current expiry.
    // A plan change starts its new term today, so users never lose paid time.
    const currentSamePlan = await tx.subscription.findFirst({
      where: {
        userId: subscription.userId,
        plan: subscription.plan,
        status: { in: [SubscriptionStatus.ACTIVE, SubscriptionStatus.CANCELLED] },
        expiresAt: { gt: now },
      },
      orderBy: { expiresAt: "desc" },
      select: { id: true, expiresAt: true },
    });
    const renewalStartsAt = currentSamePlan?.expiresAt && currentSamePlan.expiresAt > now
      ? currentSamePlan.expiresAt
      : now;
    const expiresAt = addBillingMonths(renewalStartsAt, BILLING_OPTIONS[subscription.billingPeriod].months);

    await applySubscriptionPlanChange(tx, subscription.userId, subscription.plan, now, Boolean(currentSamePlan));

    const updated = await tx.subscription.updateMany({

      where: {

        id: subscription.id,

        status: currentTarget.status,

        razorpayOrderId: orderId,

        OR: [{ razorpayPaymentId: null }, { razorpayPaymentId: paymentId }],

      },

      data: {

        status: SubscriptionStatus.ACTIVE,

        razorpayPaymentId: paymentId,

        ...(checkoutSignature ? { razorpaySignature: checkoutSignature } : {}),

        invoiceNumber,

        renewalEnabled: false,
        nextRenewalAt: expiresAt,

        startedAt: now,

        expiresAt,

      },

    });



    if (updated.count !== 1) {

      const current = await tx.subscription.findUnique({ where: { id: subscription.id } });

      if (current?.status === SubscriptionStatus.ACTIVE && current.razorpayPaymentId === paymentId) {

        return {

          superseded: false as const, duplicate: true as const,

          invoiceNumber: current.invoiceNumber, expiresAt: current.expiresAt,

        };

      }

      throw new Error("SUBSCRIPTION_ALREADY_PROCESSED");

    }

    return { superseded: false as const, duplicate: false as const, invoiceNumber, expiresAt };

  });



  if (result.superseded) throw new Error("PAYMENT_CAPTURED_ORDER_SUPERSEDED");



  return {

    success: true,

    activatedNow: !result.duplicate,

    plan: subscription.plan,

    billingPeriod: subscription.billingPeriod,

    invoiceNumber: result.invoiceNumber,

    amountPaise: subscription.amountPaise,

    currency: subscription.currency,

    orderId,

    paymentId,

    expiresAt: result.expiresAt,

  };

}



export async function recoverSubscriptionPayment(orderId: string, paymentId: string) {

  const subscription = await prisma.subscription.findFirst({ where: { razorpayOrderId: orderId } });

  if (!subscription) throw new Error("SUBSCRIPTION_ORDER_NOT_FOUND");

  return activateCapturedPayment(subscription, paymentId);

}





export async function abandonPendingSubscriptionOrder(
  userId: string,
  subscriptionId: string,
) {
  const existing = await prisma.subscription.findFirst({
    where: { id: subscriptionId, userId },
    select: {
      id: true,
      status: true,
      razorpayOrderId: true,
      razorpayPaymentId: true,
      amountPaise: true,
      currency: true,
    },
  });

  if (!existing) {
    return { abandoned: false, status: null as SubscriptionStatus | null };
  }
  if (existing.status !== SubscriptionStatus.PENDING || existing.razorpayPaymentId) {
    return { abandoned: false, status: existing.status };
  }

  const state = await inspectPendingRazorpaySubscription(existing);
  if (state.state !== "NO_ACTIVE_PAYMENT") {
    return { abandoned: false, status: existing.status };
  }

  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${userId}), hashtext('subscription-order'))::text`;

    const current = await tx.subscription.findFirst({
      where: { id: existing.id, userId },
      select: {
        id: true,
        status: true,
        razorpayOrderId: true,
        razorpayPaymentId: true,
        amountPaise: true,
        currency: true,
      },
    });

    if (!current) {
      return { abandoned: false, status: null as SubscriptionStatus | null };
    }
    if (
      current.status !== SubscriptionStatus.PENDING ||
      current.razorpayPaymentId !== null ||
      current.razorpayOrderId !== existing.razorpayOrderId
    ) {
      return { abandoned: false, status: current.status };
    }

    const updated = await tx.subscription.updateMany({
      where: {
        id: current.id,
        userId,
        status: SubscriptionStatus.PENDING,
        razorpayOrderId: existing.razorpayOrderId,
        razorpayPaymentId: null,
      },
      data: { status: SubscriptionStatus.FAILED },
    });

    return {
      abandoned: updated.count === 1,
      status: updated.count === 1 ? SubscriptionStatus.FAILED : current.status,
    };
  });
}

export async function cancelSubscription(userId: string) {

  const now = new Date();
  const staleReservationBefore = new Date(now.getTime() - ORDER_CREATION_RESERVATION_TIMEOUT_MS);

  const preCheck = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${userId}), hashtext('subscription-order'))::text`;
    const pendingRows = await tx.subscription.findMany({
      where: { userId, status: SubscriptionStatus.PENDING },
      select: {
        id: true,
        razorpayOrderId: true,
        razorpayPaymentId: true,
        createdAt: true,
        amountPaise: true,
        currency: true,
      },
      take: 5,
    });
    const noOrderRows = pendingRows.filter((row) => !row.razorpayOrderId);
    const inFlightOrderCreation = noOrderRows.some(
      (row) => (row.createdAt ?? new Date(0)) > staleReservationBefore,
    );
    const noOrderIds = noOrderRows
      .filter((row) => (row.createdAt ?? new Date(0)) <= staleReservationBefore)
      .map((row) => row.id);
    if (noOrderIds.length > 0) {
      await tx.subscription.updateMany({
        where: {
          id: { in: noOrderIds },
          userId,
          status: SubscriptionStatus.PENDING,
          razorpayOrderId: null,
          razorpayPaymentId: null,
        },
        data: { status: SubscriptionStatus.FAILED },
      });
    }
    return {
      inFlightOrderCreation,
      pendingRows: pendingRows.filter((row) => Boolean(row.razorpayOrderId)),
    };
  });

  if (preCheck.inFlightOrderCreation) throw new Error("SUBSCRIPTION_PAYMENT_PENDING");

  let clearableIds: string[] = [];
  if (preCheck.pendingRows.length > 0) {
    const inspected = await classifyPendingSubscriptionsForCleanup(preCheck.pendingRows);
    clearableIds = inspected.clearableIds;
    if (inspected.remainingCount > 0) {
      if (clearableIds.length > 0) {
        await prisma.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${userId}), hashtext('subscription-order'))::text`;
          await tx.subscription.updateMany({
            where: { id: { in: clearableIds }, userId, status: SubscriptionStatus.PENDING, razorpayPaymentId: null },
            data: { status: SubscriptionStatus.FAILED },
          });
        });
      }
      if (inspected.hasPaid) {
        throw new Error("PAYMENT_CONFIRMATION_PENDING");
      }
      throw new Error("SUBSCRIPTION_PAYMENT_PENDING");
    }
  }

  return prisma.$transaction(async (tx) => {

    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${userId}), hashtext('subscription-order'))::text`;

    if (clearableIds.length > 0) {
      await tx.subscription.updateMany({
        where: { id: { in: clearableIds }, userId, status: SubscriptionStatus.PENDING, razorpayPaymentId: null },
        data: {
          status: SubscriptionStatus.CANCELLED,
          cancelledAt: now,
          renewalEnabled: false,
          nextRenewalAt: null,
        },
      });
    }

    const pending = await tx.subscription.findFirst({ where: { userId, status: SubscriptionStatus.PENDING }, select: { id: true } });

    if (pending) throw new Error("SUBSCRIPTION_PAYMENT_PENDING");

    const subscription = await tx.subscription.findFirst({

      where: { userId, status: SubscriptionStatus.ACTIVE, expiresAt: { gt: now } },

      orderBy: { expiresAt: "desc" },

    });

    if (!subscription) throw new Error("NO_ACTIVE_SUBSCRIPTION");



    const updated = await tx.subscription.updateMany({

      where: { id: subscription.id, userId, status: SubscriptionStatus.ACTIVE },

      data: { status: SubscriptionStatus.CANCELLED, cancelledAt: now, renewalEnabled: false, nextRenewalAt: null },

    });

    if (updated.count !== 1) throw new Error("SUBSCRIPTION_ALREADY_PROCESSED");



    return {

      plan: subscription.plan,

      status: SubscriptionStatus.CANCELLED,

      expiresAt: subscription.expiresAt,

      cancelledAt: now,

    };

  });

}



export async function expireSubscriptions(userId?: string) {
  const now = new Date();
  const expiredSubscriptions = await prisma.$transaction(async (tx) => {
    // Serialize scheduler instances so an expiry notice is not emitted twice
    // for the same subscription when multiple backend workers run the job.
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('subscription-expiry'), hashtext('daily-job'))::text`;
    const candidates = await tx.subscription.findMany({
      where: {
        ...(userId ? { userId } : {}),
        status: { in: [SubscriptionStatus.ACTIVE, SubscriptionStatus.CANCELLED] },
        expiresAt: { lte: now },
      },
      select: { id: true, userId: true, plan: true, expiresAt: true },
    });

    if (candidates.length > 0) {
      await tx.subscription.updateMany({
        where: {
          id: { in: candidates.map((subscription) => subscription.id) },
          ...(userId ? { userId } : {}),
          status: { in: [SubscriptionStatus.ACTIVE, SubscriptionStatus.CANCELLED] },
          expiresAt: { lte: now },
        },
        data: { status: SubscriptionStatus.EXPIRED },
      });
    }

    await tx.user.updateMany({
      where: {
        ...(userId ? { id: userId } : {}),
        plan: { in: [SubscriptionPlan.BRONZE, SubscriptionPlan.SILVER, SubscriptionPlan.GOLD] },
        subscriptions: {
          none: {
            status: { in: [SubscriptionStatus.ACTIVE, SubscriptionStatus.CANCELLED] },
            expiresAt: { gt: now },
          },
        },
      },
      data: { plan: SubscriptionPlan.FREE },
    });

    return candidates;
  });

  return { expiredCount: expiredSubscriptions.length, expiredSubscriptions };
}

