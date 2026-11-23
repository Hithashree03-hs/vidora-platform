import {

  BillingPeriod,

  SubscriptionPlan,

  SubscriptionStatus,

} from "@prisma/client";

import type { Prisma } from "@prisma/client";

import prisma from "../config/prisma.js";





import {

  createRazorpayOrder,

  fetchRazorpayOrder,

  fetchRazorpayPayment,

  verifyRazorpayPayment,

} from "./razorpay.service.js";

import { hasCurrentPaidSubscriptionAccess } from "./subscription-access.js";
import { getMonthlyDownloadLimit } from "./download.service.js";
import { getPlanEntitlements } from "./plan-entitlements.js";









export const SUBSCRIPTION_PLANS = {

  FREE: {

    name: "Free",

    amountPaise: 0,

    durationDays: 0,

    downloadsPerDay: 1,

  },

  BRONZE: {

    name: "Bronze",

    amountPaise: 19900,

    durationDays: 30,

    downloadsPerDay: 5,

  },

  SILVER: {

    name: "Silver",

    amountPaise: 39900,

    durationDays: 30,

    downloadsPerDay: 15,

  },

  GOLD: {

    name: "Gold",

    amountPaise: 69900,

    durationDays: 30,

    downloadsPerDay: null,

  },

} as const;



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

  const day = result.getDate();

  result.setDate(1);

  result.setMonth(result.getMonth() + months);

  const finalDay = new Date(result.getFullYear(), result.getMonth() + 1, 0).getDate();

  result.setDate(Math.min(day, finalDay));

  return result;

}



export async function getSubscriptionPlans() {

  return Object.entries(SUBSCRIPTION_PLANS).map(([id, plan]) => {

    const monthlyDownloadLimit = getMonthlyDownloadLimit(id as keyof typeof SUBSCRIPTION_PLANS);
    const entitlements = getPlanEntitlements(id);

    return {

    id,

    ...plan,

    downloadsPerMonth: Number.isFinite(monthlyDownloadLimit) ? monthlyDownloadLimit : null,
    dailyWatchMinutes: entitlements.dailyWatchMinutes,
    maxStreamingQuality: entitlements.maxStreamingQuality,
    priorityContent: entitlements.priorityContent,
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

  const reservation = await prisma.$transaction(async (tx) => {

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
        staleIds.push(p.id);
      } else {
        validPending.push(p);
      }
    }
    if (staleIds.length > 0) {
      await tx.subscription.updateMany({
        where: { id: { in: staleIds } },
        data: { status: SubscriptionStatus.FAILED },
      });
    }

    if (validPending.length > 1) throw new Error("SUBSCRIPTION_ORDERS_REQUIRE_REVIEW");

    if (validPending.length === 1) {

      const existing = validPending[0];

      if (existing.plan !== planName || existing.billingPeriod !== billingPeriod || !existing.razorpayOrderId) {

        throw new Error("SUBSCRIPTION_PAYMENT_PENDING");

      }

      return { subscription: existing, existingOrder: true };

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

    return { subscription, existingOrder: false };

  });



  if (reservation.existingOrder) {

    const order = await fetchRazorpayOrder(reservation.subscription.razorpayOrderId!);

    if (order.id !== reservation.subscription.razorpayOrderId || order.receipt !== reservation.subscription.id ||

      order.amount !== reservation.subscription.amountPaise || order.currency !== reservation.subscription.currency) {

      throw new Error("PAYMENT_ORDER_MISMATCH");

    }

    if (order.status === "paid") throw new Error("PAYMENT_CONFIRMATION_PENDING");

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



    await prisma.subscription.update({

      where: { id: subscription.id },

      data: { razorpayOrderId: order.id },

    });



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

    await prisma.subscription.update({

      where: { id: subscription.id },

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



  if (subscription.status !== SubscriptionStatus.PENDING) {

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

  if (subscription.status !== SubscriptionStatus.PENDING) throw new Error("SUBSCRIPTION_NOT_PENDING");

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

    if (currentTarget?.status !== SubscriptionStatus.PENDING) throw new Error("SUBSCRIPTION_ALREADY_PROCESSED");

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

    if (newerActive) {

      await tx.subscription.updateMany({

        where: { id: subscription.id, status: SubscriptionStatus.PENDING, razorpayPaymentId: null },

        data: { razorpayPaymentId: paymentId, ...(checkoutSignature ? { razorpaySignature: checkoutSignature } : {}) },

      });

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

        status: SubscriptionStatus.PENDING,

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





export async function cancelSubscription(userId: string) {

  const now = new Date();

  return prisma.$transaction(async (tx) => {

    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${userId}), hashtext('subscription-order'))::text`;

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

  // If userId is provided (integration tests), only process that user.
  // If omitted (daily scheduler), process all users as before.
  const expired = await prisma.subscription.updateMany({
    where: {
      ...(userId ? { userId } : {}),
      status: {
        in: [SubscriptionStatus.ACTIVE, SubscriptionStatus.CANCELLED],
      },
      expiresAt: { lte: now },
    },
    data: {
      status: SubscriptionStatus.EXPIRED,
    },
  });

  await prisma.user.updateMany({
    where: {
      ...(userId ? { id: userId } : {}),
      plan: {
        in: [
          SubscriptionPlan.BRONZE,
          SubscriptionPlan.SILVER,
          SubscriptionPlan.GOLD,
        ],
      },
      subscriptions: {
        none: {
          status: {
            in: [SubscriptionStatus.ACTIVE, SubscriptionStatus.CANCELLED],
          },
          expiresAt: { gt: now },
        },
      },
    },
    data: { plan: SubscriptionPlan.FREE },
  });

  return { expiredCount: expired.count };
}

