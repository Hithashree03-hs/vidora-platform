
import type { Request, Response } from "express";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import prisma from "../config/prisma.js";
import { sendSubscriptionLifecycleNotification, sendSubscriptionReceipt } from "../services/email.service.js";
import {
  getCurrentSubscription,
  getSubscriptionHistory,
  getSubscriptionPlans,
  createSubscriptionOrder,
  abandonPendingSubscriptionOrder,
  verifySubscriptionPayment,
  cancelSubscription,
  getSubscriptionOffer,
  recoverSubscriptionPayment,
  addBillingMonths,
} from "../services/subscription.service.js";
import { verifyRazorpayWebhookSignature } from "../services/razorpay.service.js";
import { getPaidSubscriptionForUser, renderPaymentReceiptHtml } from "../services/billing-document.service.js";
import { isDemoPaymentsEnabled, isDemoSubscriptionRecord } from "../services/subscription-access.js";


type AuthenticatedRequest = Request & { userId?: string };
type WebhookRequest = Request & { rawBody?: Buffer };

async function sendReceiptForActivation(userId: string, result: Awaited<ReturnType<typeof verifySubscriptionPayment>>) {
  if (!result.activatedNow || !result.invoiceNumber || !result.expiresAt) return;
  try {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { name: true, email: true } });
    if (!user) return;
    const delivery = await sendSubscriptionReceipt({
      ...user,
      plan: result.plan,
      billingPeriod: result.billingPeriod,
      amountPaise: result.amountPaise,
      currency: result.currency,
      invoiceNumber: result.invoiceNumber,
      orderId: result.orderId,
      paymentId: result.paymentId,
      expiresAt: result.expiresAt,
    });
    if (!delivery.sent) console.error("Subscription receipt email is not configured.");
  } catch {
    console.error("Subscription receipt email failed.");
  }
}

async function sendSubscriptionStatusNotification(
  userId: string,
  event: "CANCELLED" | "EXPIRED",
  plan: string,
  expiresAt: Date,
): Promise<void> {
  try {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { name: true, email: true } });
    if (!user) return;
    const delivery = await sendSubscriptionLifecycleNotification({ ...user, plan, event, expiresAt });
    if (!delivery.sent) console.error("Subscription status email was not delivered.");
  } catch {
    console.error("Subscription status email failed.");
  }
}

export async function retryMySubscriptionReceipt(req: AuthenticatedRequest, res: Response): Promise<void> {
  if (!req.userId) {
    res.status(401).json({ success: false, message: "Authentication required." });
    return;
  }
  const id = z.string().trim().min(1).max(100).safeParse(req.params.subscriptionId);
  if (!id.success) {
    res.status(400).json({ success: false, message: "A valid subscription ID is required." });
    return;
  }
  try {
    const subscription = await getPaidSubscriptionForUser(req.userId, id.data);
    if (!subscription || !subscription.invoiceNumber || !subscription.razorpayPaymentId || !subscription.expiresAt) {
      res.status(404).json({ success: false, message: "A paid receipt was not found." });
      return;
    }
    const delivery = await sendSubscriptionReceipt({
      ...subscription.user,
      plan: subscription.plan,
      billingPeriod: subscription.billingPeriod,
      amountPaise: subscription.amountPaise,
      currency: subscription.currency,
      invoiceNumber: subscription.invoiceNumber,
      orderId: subscription.razorpayOrderId ?? "Unavailable",
      paymentId: subscription.razorpayPaymentId,
      expiresAt: subscription.expiresAt,
    });
    if (!delivery.sent) {
      res.status(503).json({ success: false, message: "Receipt email is not configured for the active email provider." });
      return;
    }
    res.json({ success: true, message: "Receipt email sent." });
  } catch {
    console.error("Subscription receipt retry failed.");
    res.status(502).json({ success: false, message: "Receipt email could not be sent. You can retry later." });
  }
}

export async function downloadMySubscriptionInvoice(req: AuthenticatedRequest, res: Response): Promise<void> {
  if (!req.userId) {
    res.status(401).json({ success: false, message: "Authentication required." });
    return;
  }
  const id = z.string().trim().min(1).max(100).safeParse(req.params.subscriptionId);
  if (!id.success) {
    res.status(400).json({ success: false, message: "A valid subscription ID is required." });
    return;
  }
  try {
    const subscription = await getPaidSubscriptionForUser(req.userId, id.data);
    if (!subscription || !subscription.invoiceNumber || !subscription.razorpayPaymentId) {
      res.status(404).json({ success: false, message: "A paid invoice document was not found." });
      return;
    }
    const html = renderPaymentReceiptHtml({
      invoiceNumber: subscription.invoiceNumber,
      ...subscription.user,
      plan: subscription.plan,
      billingPeriod: subscription.billingPeriod,
      amountPaise: subscription.amountPaise,
      currency: subscription.currency,
      orderId: subscription.razorpayOrderId,
      paymentId: subscription.razorpayPaymentId,
      startedAt: subscription.startedAt,
      expiresAt: subscription.expiresAt,
    });
    const filename = subscription.invoiceNumber.replace(/[^A-Za-z0-9_-]/gu, "_");
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}.html"`);
    res.type("html").send(html);
  } catch {
    console.error("Subscription invoice generation failed.");
    res.status(500).json({ success: false, message: "Unable to generate the invoice document." });
  }
}

export async function listPlans(
  _req: Request,
  res: Response,
): Promise<void> {
  res.status(200).json({
    success: true,
    data: await getSubscriptionPlans(),
  });
}

export async function getMySubscription(
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> {
  try {
    if (!req.userId) {
      res.status(401).json({
        success: false,
        message: "Authentication required.",
      });
      return;
    }

    const subscription = await getCurrentSubscription(req.userId);

    res.status(200).json({
      success: true,
      data: subscription,
    });
  } catch (error) {
    console.error("Subscription lookup error:", error);
    res.status(500).json({
      success: false,
      message: "Could not retrieve your subscription.",
    });
  }
}

export async function getMySubscriptionHistory(req: AuthenticatedRequest, res: Response): Promise<void> {
  if (!req.userId) {
    res.status(401).json({ success: false, message: "Authentication required." });
    return;
  }
  try {
    res.status(200).json({ success: true, data: await getSubscriptionHistory(req.userId) });
  } catch (error) {
    console.error("Subscription history error:", error);
    res.status(500).json({ success: false, message: "Could not retrieve billing history." });
  }
}

export async function createOrder(
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> {
  try {
    if (!req.userId) {
      res.status(401).json({
        success: false,
        message: "Authentication required.",
      });
      return;
    }

    const { plan, billingPeriod = "MONTHLY" } = req.body as { plan?: unknown; billingPeriod?: unknown };

    if (
      typeof plan !== "string" ||
      !["BRONZE", "SILVER", "GOLD"].includes(plan)
    ) {
      res.status(400).json({
        success: false,
        message: "Choose a valid paid subscription plan.",
      });
      return;
    }

    if (
      typeof billingPeriod !== "string" ||
      !["MONTHLY", "QUARTERLY", "YEARLY"].includes(billingPeriod)
    ) {
      res.status(400).json({ success: false, message: "Choose a valid billing period." });
      return;
    }

    const order = await createSubscriptionOrder(req.userId, plan, billingPeriod);

    res.status(201).json({
      success: true,
      message: "Payment order created.",
      data: order,
    });
  } catch (error) {
    if (error instanceof Error && error.message === "INVALID_PLAN") {
      res.status(400).json({
        success: false,
        message: "Invalid subscription plan.",
      });
      return;
    }

    if (
      error instanceof Error &&
      error.message === "FREE_PLAN_NO_PAYMENT"
    ) {
      res.status(400).json({
        success: false,
        message: "The Free plan does not require payment.",
      });
      return;
    }

    if (
      error instanceof Error &&
      error.message === "RAZORPAY_NOT_CONFIGURED"
    ) {
      res.status(503).json({
        success: false,
        message: "Payment gateway is not configured yet.",
      });
      return;
    }

    if (error instanceof Error && error.message === "SUBSCRIPTION_PAYMENT_PENDING") {
      res.status(409).json({ success: false, message: "A prior payment attempt is still unresolved. Check your subscription status or wait for confirmation before paying again." });
      return;
    }
    if (error instanceof Error && error.message === "SUBSCRIPTION_ORDER_RESERVATION_LOST") {
      res.status(409).json({ success: false, message: "This payment attempt changed while checkout was starting. Refresh your subscription status before retrying." });
      return;
    }
    if (error instanceof Error && error.message === "SUBSCRIPTION_ORDERS_REQUIRE_REVIEW") {
      res.status(409).json({ success: false, message: "Several earlier payment attempts need review before another order can be created." });
      return;
    }
    if (error instanceof Error && error.message === "PAYMENT_CONFIRMATION_PENDING") {
      res.status(409).json({ success: false, message: "This order is already paid and is awaiting confirmation. Do not pay again." });
      return;
    }
    if (error instanceof Error && error.message === "PAYMENT_ORDER_MISMATCH") {
      res.status(409).json({ success: false, message: "The existing payment order did not match this subscription. It was not reused." });
      return;
    }

    console.error("Create subscription order failed:", error);
    const details = error instanceof Error ? error.message : "Could not create payment order.";
    res.status(500).json({
      success: false,
      message: details.includes("connect") || details.includes("network")
        ? "Payment gateway is currently unreachable. Check your network or retry in a few moments."
        : "Could not create payment order.",
    });
  }
}

export async function abandonOrder(
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> {
  try {
    if (!req.userId) {
      res.status(401).json({
        success: false,
        message: "Authentication required.",
      });
      return;
    }

    const parsedId = z.string().trim().min(1).max(100).regex(/^[A-Za-z0-9_-]+$/u).safeParse(req.params.subscriptionId);
    if (!parsedId.success) {
      res.status(400).json({
        success: false,
        message: "A valid subscription ID is required.",
      });
      return;
    }

    const result = await abandonPendingSubscriptionOrder(req.userId, parsedId.data);
    res.status(200).json({
      success: true,
      data: result,
    });
  } catch (error) {
    console.error("Abandon subscription order failed:", error);
    res.status(500).json({
      success: false,
      message: "Could not update cancelled payment attempt.",
    });
  }
}

export async function verifyPayment(
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> {
  try {
    if (!req.userId) {
      res.status(401).json({
        success: false,
        message: "Authentication required.",
      });
      return;
    }

    const {
      subscriptionId,
      orderId,
      paymentId,
      signature,
    } = req.body as {
      subscriptionId?: unknown;
      orderId?: unknown;
      paymentId?: unknown;
      signature?: unknown;
    };

    if (
      typeof subscriptionId !== "string" ||
      typeof orderId !== "string" ||
      typeof paymentId !== "string" ||
      typeof signature !== "string"
    ) {
      res.status(400).json({
        success: false,
        message: "Payment verification details are incomplete.",
      });
      return;
    }

    const result = await verifySubscriptionPayment(
      req.userId,
      subscriptionId,
      orderId,
      paymentId,
      signature,
    );

    await sendReceiptForActivation(req.userId, result);

    res.status(200).json({
      success: true,
      message: "Payment verified and subscription activated.",
      data: result,
    });
  } catch (error) {
    const knownErrors: Record<string, { status: number; message: string }> = {
      SUBSCRIPTION_ORDER_NOT_FOUND: {
        status: 404,
        message: "Subscription order not found.",
      },
      INVALID_PAYMENT_SIGNATURE: {
        status: 400,
        message: "Payment signature is invalid.",
      },
      PAYMENT_NOT_CONFIRMED: {
        status: 400,
        message: "Payment has not been confirmed as captured.",
      },
      SUBSCRIPTION_NOT_PENDING: {
        status: 409,
        message: "This subscription order cannot be verified.",
      },
      SUBSCRIPTION_ALREADY_ACTIVATED: {
        status: 409,
        message: "This subscription has already been activated.",
      },
      SUBSCRIPTION_ALREADY_PROCESSED: {
        status: 409,
        message: "This subscription order has already been processed.",
      },
      PAYMENT_CAPTURED_ORDER_SUPERSEDED: {
        status: 409,
        message: "Payment was captured after this checkout was cancelled or superseded. Contact support to reconcile this payment; it was not used to change your access.",
      },
      SUBSCRIPTION_ORDER_HAS_DIFFERENT_PAYMENT: {
        status: 409,
        message: "This order has a different captured payment and requires support review.",
      },
      RAZORPAY_NOT_CONFIGURED: {
        status: 503,
        message: "Payment gateway is not configured yet.",
      },
    };

    const known =
      error instanceof Error ? knownErrors[error.message] : undefined;

    if (known) {
      res.status(known.status).json({
        success: false,
        message: known.message,
      });
      return;
    }

    console.error("Payment verification failed.");
    res.status(500).json({
      success: false,
      message: "Could not verify payment.",
    });
  }
}

export async function handleRazorpayWebhook(req: WebhookRequest, res: Response): Promise<void> {
  const signature = req.get("x-razorpay-signature") ?? "";
  if (!process.env.RAZORPAY_WEBHOOK_SECRET) {
    res.status(503).json({ success: false, message: "Payment recovery webhook is not configured." });
    return;
  }
  if (!req.rawBody || !verifyRazorpayWebhookSignature(req.rawBody, signature)) {
    res.status(401).json({ success: false, message: "Invalid payment webhook signature." });
    return;
  }

  const body = req.body as {
    event?: unknown;
    payload?: { payment?: { entity?: { id?: unknown; order_id?: unknown } } };
  };
  if (body.event !== "payment.captured") {
    res.status(200).json({ success: true, ignored: true });
    return;
  }
  const payment = body.payload?.payment?.entity;
  if (typeof payment?.id !== "string" || typeof payment.order_id !== "string") {
    res.status(400).json({ success: false, message: "Payment event is incomplete." });
    return;
  }
  try {
    const result = await recoverSubscriptionPayment(payment.order_id, payment.id);
    await sendReceiptForActivation(
      (await prisma.subscription.findFirstOrThrow({ where: { razorpayOrderId: payment.order_id }, select: { userId: true } })).userId,
      result,
    );
    res.status(200).json({ success: true, recovered: result.activatedNow });
  } catch (error) {
    if (error instanceof Error && error.message === "PAYMENT_CAPTURED_ORDER_SUPERSEDED") {
      res.status(200).json({ success: true, acknowledged: true, actionRequired: true });
      return;
    }
    console.error("Payment webhook processing failed.");
    res.status(500).json({ success: false, message: "Payment recovery could not be completed." });
  }
}


export async function cancelMySubscription(
  req: Request & { userId?: string },
  res: Response,
): Promise<void> {
  try {
    if (!req.userId) {
      res.status(401).json({
        success: false,
        message: "Authentication required.",
      });
      return;
    }

    const result = await cancelSubscription(req.userId);
    if (result.expiresAt) {
      await sendSubscriptionStatusNotification(req.userId, "CANCELLED", result.plan, result.expiresAt);
    }

    res.status(200).json({
      success: true,
      message: "Subscription cancelled. Access continues until expiry.",
      data: result,
    });
  } catch (error) {
    if (error instanceof Error && error.message === "PAYMENT_CONFIRMATION_PENDING") {
      res.status(409).json({ success: false, message: "A recent payment is already paid and awaiting confirmation. Wait for it to settle before switching to Free." });
      return;
    }
    if (error instanceof Error && error.message === "SUBSCRIPTION_PAYMENT_PENDING") {
      res.status(409).json({ success: false, message: "A payment is still pending. Finish or wait for it to settle before switching to Free." });
      return;
    }
    if (
      error instanceof Error &&
      error.message === "NO_ACTIVE_SUBSCRIPTION"
    ) {
      res.status(404).json({
        success: false,
        message: "No active subscription was found.",
      });
      return;
    }

    console.error("Subscription cancellation error:", error);
    res.status(500).json({
      success: false,
      message: "Could not cancel subscription.",
    });
  }
}

export async function demoPayment(
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> {
  // Simulation is available only when a developer explicitly enables it in a development or test environment.
  if (!isDemoPaymentsEnabled()) {
    res.status(403).json({
      success: false,
      message: "Demo payments are disabled.",
    });
    return;
  }

  const userId = req.userId;
  const plan = req.body?.plan as "BRONZE" | "SILVER" | "GOLD";
  const billingPeriod = (req.body?.billingPeriod ?? "MONTHLY") as "MONTHLY" | "QUARTERLY" | "YEARLY";
  const outcome = req.body?.outcome;

  if (!userId) {
    res.status(401).json({
      success: false,
      message: "Please log in.",
    });
    return;
  }

  if (!Object.hasOwn({ BRONZE: 1, SILVER: 1, GOLD: 1 }, plan) || !["MONTHLY", "QUARTERLY", "YEARLY"].includes(billingPeriod)) {
    res.status(400).json({
      success: false,
      message: "Invalid subscription plan.",
    });
    return;
  }

  if (outcome !== "success" && outcome !== "failure") {
    res.status(400).json({
      success: false,
      message: "Choose an explicit demo success or failure outcome.",
    });
    return;
  }

  // Simulated failures must not update the account.
  if (outcome === "failure") {
    res.status(402).json({
      success: false,
      message: "Demo payment failed. No subscription was activated.",
    });
    return;
  }

  try {
    const now = new Date();
    const offer = getSubscriptionOffer(plan, billingPeriod);
    const expiresAt = addBillingMonths(now, billingPeriod === "MONTHLY" ? 1 : billingPeriod === "QUARTERLY" ? 3 : 12);

    const subscription = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${userId}), hashtext('subscription-order'))::text`;
      const pending = await tx.subscription.findFirst({
        where: { userId, status: "PENDING" },
        select: { id: true },
      });
      if (pending) throw new Error("DEMO_PAYMENT_PENDING");

      const current = await tx.subscription.findMany({
        where: {
          userId,
          plan: { not: "FREE" },
          status: { in: ["ACTIVE", "CANCELLED"] },
          expiresAt: { gt: now },
        },
        select: { razorpayOrderId: true, razorpayPaymentId: true, invoiceNumber: true },
      });
      if (current.some((record) => !isDemoSubscriptionRecord(record))) {
        throw new Error("DEMO_EXISTING_PAID_SUBSCRIPTION");
      }

      return tx.subscription.create({
        data: {
          userId,
          plan,
          billingPeriod,
          status: "ACTIVE",
          amountPaise: offer.amountPaise,
          currency: "INR",
          startedAt: now,
          expiresAt,
          invoiceNumber: `DEMO-${Date.now()}-${randomUUID().slice(0, 8).toUpperCase()}`,
        },
      });
    });

    res.status(201).json({
      success: true,
      message: "Demo subscription activated. No real payment was made.",
      data: {
        plan: subscription.plan,
        status: subscription.status,
        expiresAt: subscription.expiresAt,
        billingPeriod: subscription.billingPeriod,
        invoiceNumber: subscription.invoiceNumber,
        demo: true,
      },
    });
  } catch (error) {
    if (error instanceof Error && error.message === "DEMO_PAYMENT_PENDING") {
      res.status(409).json({ success: false, message: "A payment order is pending. Complete or resolve it before using a demo payment." });
      return;
    }
    if (error instanceof Error && error.message === "DEMO_EXISTING_PAID_SUBSCRIPTION") {
      res.status(409).json({ success: false, message: "A demo payment cannot replace an active paid subscription." });
      return;
    }
    console.error("Demo subscription error:", error);

    res.status(500).json({
      success: false,
      message: "Unable to activate the demo subscription.",
    });
  }
}
