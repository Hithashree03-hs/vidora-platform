import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock, txMock, razorpayMock } = vi.hoisted(() => {
  const tx = {
    $queryRaw: vi.fn(),
    subscription: { create: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn() },
    user: { update: vi.fn() },
  };
  return {
    txMock: tx,
    prismaMock: {
      subscription: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
      $transaction: vi.fn(async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx)),
    },
    razorpayMock: {
      createRazorpayOrder: vi.fn(),
      fetchRazorpayOrder: vi.fn(),
      fetchRazorpayOrderPayments: vi.fn(),
      fetchRazorpayPayment: vi.fn(),
      verifyRazorpayPayment: vi.fn(),
    },
  };
});

vi.mock("../src/config/prisma.js", () => ({ default: prismaMock }));
vi.mock("../src/services/razorpay.service.js", () => razorpayMock);

import { SubscriptionPlan, SubscriptionStatus } from "@prisma/client";
import {
  abandonPendingSubscriptionOrder,
  addBillingMonths,
  cancelSubscription,
  createSubscriptionOrder,
  recoverSubscriptionPayment,
  verifySubscriptionPayment,
} from "../src/services/subscription.service.js";

const baseSubscription = {
  id: "subscription-1", userId: "user-1", plan: SubscriptionPlan.BRONZE,
  billingPeriod: "MONTHLY", status: SubscriptionStatus.PENDING,
  amountPaise: 19900, currency: "INR", razorpayOrderId: "order-1",
  razorpayPaymentId: null, razorpaySignature: null, invoiceNumber: null,
  expiresAt: null, createdAt: new Date("2026-01-01T00:00:00.000Z"),
};

function paymentCollection(items: unknown[], overrides: Record<string, unknown> = {}) {
  return { entity: "collection", count: items.length, items, ...overrides };
}

function setCapturedPayment(overrides: Record<string, unknown> = {}) {
  razorpayMock.fetchRazorpayPayment.mockResolvedValue({
    id: "payment-1", order_id: "order-1", status: "captured", amount: 19900, currency: "INR", ...overrides,
  });
  razorpayMock.fetchRazorpayOrder.mockResolvedValue({
    id: "order-1", receipt: "subscription-1", status: "paid", amount: 19900, currency: "INR",
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.subscription.findFirst.mockResolvedValue({ ...baseSubscription });
  txMock.$queryRaw.mockResolvedValue([]);
  txMock.subscription.findUnique.mockResolvedValue({ ...baseSubscription });
  txMock.subscription.findFirst.mockResolvedValue(null);
  txMock.subscription.updateMany.mockResolvedValue({ count: 1 });
  prismaMock.subscription.updateMany.mockResolvedValue({ count: 1 });
  txMock.user.update.mockResolvedValue({});
  razorpayMock.verifyRazorpayPayment.mockReturnValue(true);
  razorpayMock.fetchRazorpayOrderPayments.mockResolvedValue(paymentCollection([]));
  setCapturedPayment();
});

describe("subscription payment reliability", () => {
  it("uses calendar billing months and clamps month-end dates", () => {
    expect(addBillingMonths(new Date("2026-01-31T10:00:00.000Z"), 1).toISOString())
      .toBe("2026-02-28T10:00:00.000Z");
    expect(addBillingMonths(new Date("2024-02-29T10:00:00.000Z"), 12).toISOString())
      .toBe("2025-02-28T10:00:00.000Z");
    expect(addBillingMonths(new Date("2026-02-08T10:00:00.000Z"), 1).toISOString())
      .toBe("2026-03-08T10:00:00.000Z");
  });

  it("activates only after a valid signature and captured matching payment/order", async () => {
    const result = await verifySubscriptionPayment("user-1", "subscription-1", "order-1", "payment-1", "valid-signature");
    expect(result).toMatchObject({ success: true, activatedNow: true, plan: SubscriptionPlan.BRONZE });
    expect(razorpayMock.verifyRazorpayPayment).toHaveBeenCalledWith("order-1", "payment-1", "valid-signature");
    expect(razorpayMock.fetchRazorpayPayment).toHaveBeenCalledWith("payment-1");
  });

  it("extends a same-plan manual renewal from the current expiry and records the next renewal date", async () => {
    const currentExpiry = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000);
    txMock.subscription.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: "current-subscription", expiresAt: currentExpiry });

    await verifySubscriptionPayment("user-1", "subscription-1", "order-1", "payment-1", "valid-signature");

    const activation = txMock.subscription.updateMany.mock.calls
      .map(([args]) => args)
      .find((args) => args.where.id === "subscription-1" && args.data.status === SubscriptionStatus.ACTIVE);
    expect(activation).toBeDefined();
    expect(activation!.data.expiresAt.getTime()).toBeGreaterThan(currentExpiry.getTime());
    expect(activation!.data.nextRenewalAt).toEqual(activation!.data.expiresAt);
    expect(activation!.data.renewalEnabled).toBe(false);
    const retainedAccess = txMock.subscription.updateMany.mock.calls
      .map(([args]) => args)
      .find((args) => args.where.id === undefined && args.where.plan === SubscriptionPlan.BRONZE &&
        args.where.status === SubscriptionStatus.ACTIVE && args.data.status === SubscriptionStatus.CANCELLED);
    expect(retainedAccess).toBeDefined();
    expect(retainedAccess!.data).not.toHaveProperty("expiresAt");
  });

  it("reuses the same pending order instead of creating another one", async () => {
    prismaMock.$transaction.mockImplementationOnce(async (callback: (client: typeof txMock) => Promise<unknown>) => {
      txMock.subscription.findMany.mockResolvedValueOnce([{ ...baseSubscription }]);
      return callback(txMock);
    });
    razorpayMock.fetchRazorpayOrder.mockResolvedValue({
      id: "order-1", receipt: "subscription-1", status: "created", attempts: 0, amount_paid: 0, amount: 19900, currency: "INR",
    });
    const result = await createSubscriptionOrder("user-1", "BRONZE", "MONTHLY");
    expect(result).toMatchObject({ orderId: "order-1", resumed: true });
    expect(razorpayMock.fetchRazorpayOrderPayments).toHaveBeenCalledWith("order-1");
    expect(razorpayMock.createRazorpayOrder).not.toHaveBeenCalled();
    expect(prismaMock.subscription.create).not.toHaveBeenCalled();
  });

  it.each([
    ["missing payment list", undefined, "SUBSCRIPTION_PAYMENT_PENDING"],
    ["malformed items", { items: "not-an-array" }, "SUBSCRIPTION_PAYMENT_PENDING"],
    ["missing collection entity", { count: 0, items: [] }, "SUBSCRIPTION_PAYMENT_PENDING"],
    ["missing collection count", { entity: "collection", items: [] }, "SUBSCRIPTION_PAYMENT_PENDING"],
    ["mismatched payment count", { entity: "collection", count: 1, items: [] }, "SUBSCRIPTION_PAYMENT_PENDING"],
    ["incomplete payment page", paymentCollection([], { has_more: true }), "SUBSCRIPTION_PAYMENT_PENDING"],
    ["created payment entry", paymentCollection([{ entity: "payment", id: "pay-created", order_id: "order-1", amount: 19900, currency: "INR", status: "created" }]), "SUBSCRIPTION_PAYMENT_PENDING"],
    ["authorized payment entry", paymentCollection([{ entity: "payment", id: "pay-authorized", order_id: "order-1", amount: 19900, currency: "INR", status: "authorized" }]), "SUBSCRIPTION_PAYMENT_PENDING"],
    ["malformed payment entity", paymentCollection([{ id: "pay-malformed", order_id: "order-1", amount: 19900, currency: "INR", status: "failed" }]), "SUBSCRIPTION_PAYMENT_PENDING"],
    ["captured payment entry", paymentCollection([{ entity: "payment", id: "pay-captured", order_id: "order-1", amount: 19900, currency: "INR", status: "captured" }]), "PAYMENT_CONFIRMATION_PENDING"],
  ])("does not reuse a created zero-attempt order with %s", async (_label, paymentList, expectedError) => {
    prismaMock.$transaction.mockImplementationOnce(async (callback: (client: typeof txMock) => Promise<unknown>) => {
      txMock.subscription.findMany.mockResolvedValueOnce([{ ...baseSubscription }]);
      return callback(txMock);
    });
    razorpayMock.fetchRazorpayOrder.mockResolvedValueOnce({
      id: "order-1", receipt: "subscription-1", status: "created", attempts: 0,
      amount_paid: 0, amount: 19900, currency: "INR",
    });
    razorpayMock.fetchRazorpayOrderPayments.mockResolvedValueOnce(paymentList);

    await expect(createSubscriptionOrder("user-1", "BRONZE", "MONTHLY")).rejects.toThrow(expectedError);
    expect(razorpayMock.fetchRazorpayOrderPayments).toHaveBeenCalledWith("order-1");
    expect(razorpayMock.createRazorpayOrder).not.toHaveBeenCalled();
  });

  it.each([
    ["same-plan", "BRONZE"],
    ["conflicting-plan", "SILVER"],
  ])("uses the same fail-closed list policy for %s checkout reuse", async (_path, requestedPlan) => {
    txMock.subscription.findMany.mockResolvedValueOnce([{ ...baseSubscription }]);
    razorpayMock.fetchRazorpayOrder.mockResolvedValueOnce({
      id: "order-1", receipt: "subscription-1", status: "created", attempts: 0,
      amount_paid: 0, amount: 19900, currency: "INR",
    });
    razorpayMock.fetchRazorpayOrderPayments.mockResolvedValueOnce(undefined);

    await expect(createSubscriptionOrder("user-1", requestedPlan, "MONTHLY"))
      .rejects.toThrow("SUBSCRIPTION_PAYMENT_PENDING");
    expect(razorpayMock.fetchRazorpayOrderPayments).toHaveBeenCalledWith("order-1");
    expect(razorpayMock.createRazorpayOrder).not.toHaveBeenCalled();
    expect(txMock.subscription.updateMany).not.toHaveBeenCalled();
  });

  it("does not reuse a contradictory paid order snapshot", async () => {
    txMock.subscription.findMany.mockResolvedValueOnce([{ ...baseSubscription }]);
    razorpayMock.fetchRazorpayOrder.mockResolvedValueOnce({
      id: "order-1", receipt: "subscription-1", status: "paid", attempts: 0,
      amount_paid: 0, amount: 19900, currency: "INR",
    });

    await expect(createSubscriptionOrder("user-1", "BRONZE", "MONTHLY"))
      .rejects.toThrow("PAYMENT_CONFIRMATION_PENDING");
    expect(razorpayMock.createRazorpayOrder).not.toHaveBeenCalled();
  });

  it.each([
    ["a captured payment", { entity: "payment", id: "pay-captured", order_id: "order-1", amount: 19900, currency: "INR", status: "captured" }, "PAYMENT_CONFIRMATION_PENDING"],
    ["an authorized payment", { entity: "payment", id: "pay-authorized", order_id: "order-1", amount: 19900, currency: "INR", status: "authorized" }, "SUBSCRIPTION_PAYMENT_PENDING"],
    ["a failed attempt that may later capture", { entity: "payment", id: "pay-failed", order_id: "order-1", amount: 19900, currency: "INR", status: "failed" }, "SUBSCRIPTION_PAYMENT_PENDING"],
    ["an unknown payment state", { entity: "payment", id: "pay-unknown", order_id: "order-1", amount: 19900, currency: "INR", status: "queued" }, "SUBSCRIPTION_PAYMENT_PENDING"],
    ["a malformed payment record", { entity: "payment", id: "pay-malformed", amount: 19900, currency: "INR", status: "failed" }, "SUBSCRIPTION_PAYMENT_PENDING"],
  ])("does not reuse an attempted order with %s", async (_label, payment, expectedError) => {
    prismaMock.$transaction.mockImplementationOnce(async (callback: (client: typeof txMock) => Promise<unknown>) => {
      txMock.subscription.findMany.mockResolvedValueOnce([{ ...baseSubscription }]);
      return callback(txMock);
    });
    razorpayMock.fetchRazorpayOrder.mockResolvedValueOnce({
      id: "order-1", receipt: "subscription-1", status: "attempted", attempts: 1,
      amount_paid: 0, amount: 19900, currency: "INR",
    });
    razorpayMock.fetchRazorpayOrderPayments.mockResolvedValueOnce(paymentCollection([payment]));

    await expect(createSubscriptionOrder("user-1", "BRONZE", "MONTHLY")).rejects.toThrow(expectedError);
    expect(razorpayMock.createRazorpayOrder).not.toHaveBeenCalled();
    expect(prismaMock.subscription.updateMany).not.toHaveBeenCalled();
  });

  it.each([undefined, "0", -1, 1.5])("does not reuse an order with malformed or missing amount_paid (%s)", async (amountPaid) => {
    prismaMock.$transaction.mockImplementationOnce(async (callback: (client: typeof txMock) => Promise<unknown>) => {
      txMock.subscription.findMany.mockResolvedValueOnce([{ ...baseSubscription }]);
      return callback(txMock);
    });
    const order = {
      id: "order-1", receipt: "subscription-1", status: "created", attempts: 0,
      amount: 19900, currency: "INR",
      ...(amountPaid === undefined ? {} : { amount_paid: amountPaid }),
    };
    razorpayMock.fetchRazorpayOrder.mockResolvedValueOnce(order);

    await expect(createSubscriptionOrder("user-1", "BRONZE", "MONTHLY"))
      .rejects.toThrow("SUBSCRIPTION_PAYMENT_PENDING");
    expect(razorpayMock.createRazorpayOrder).not.toHaveBeenCalled();
  });

  it("passes the saved Razorpay Checkout configuration ID with a new order", async () => {
    const originalConfigId = process.env.RAZORPAY_CHECKOUT_CONFIG_ID;
    process.env.RAZORPAY_CHECKOUT_CONFIG_ID = "config_U2TRJ7IUTCtAcn";
    try {
      txMock.subscription.findMany.mockResolvedValueOnce([]);
      txMock.subscription.create.mockResolvedValueOnce({ ...baseSubscription, razorpayOrderId: null });
      prismaMock.subscription.updateMany.mockResolvedValueOnce({ count: 1 });
      razorpayMock.createRazorpayOrder.mockResolvedValueOnce({
        id: "order-new", receipt: "subscription-1", status: "created", attempts: 0, amount_paid: 0, amount: 19900, currency: "INR",
      });

      await expect(createSubscriptionOrder("user-1", "BRONZE", "MONTHLY"))
        .resolves.toMatchObject({ checkoutConfigId: "config_U2TRJ7IUTCtAcn", orderId: "order-new" });
      expect(razorpayMock.createRazorpayOrder).toHaveBeenCalledWith(
        19900,
        "subscription-1",
        "config_U2TRJ7IUTCtAcn",
      );
    } finally {
      if (originalConfigId === undefined) delete process.env.RAZORPAY_CHECKOUT_CONFIG_ID;
      else process.env.RAZORPAY_CHECKOUT_CONFIG_ID = originalConfigId;
    }
  });

  it("does not treat a fresh order-creation reservation as stale or start a second order", async () => {
    txMock.subscription.findMany.mockResolvedValueOnce([{
      ...baseSubscription,
      razorpayOrderId: null,
      createdAt: new Date(),
    }]);

    await expect(createSubscriptionOrder("user-1", "SILVER", "MONTHLY"))
      .rejects.toThrow("SUBSCRIPTION_PAYMENT_PENDING");
    expect(txMock.subscription.updateMany).not.toHaveBeenCalled();
    expect(txMock.subscription.create).not.toHaveBeenCalled();
    expect(razorpayMock.createRazorpayOrder).not.toHaveBeenCalled();
  });

  it("does not cancel while a fresh order-creation reservation is in flight", async () => {
    txMock.subscription.findMany.mockResolvedValueOnce([{
      id: "subscription-creating",
      razorpayOrderId: null,
      razorpayPaymentId: null,
      createdAt: new Date(),
    }]);

    await expect(cancelSubscription("user-1")).rejects.toThrow("SUBSCRIPTION_PAYMENT_PENDING");
    expect(txMock.subscription.updateMany).not.toHaveBeenCalled();
    expect(txMock.subscription.findFirst).not.toHaveBeenCalled();
  });

  it("rejects malformed order creation responses before attaching or returning them", async () => {
    txMock.subscription.findMany.mockResolvedValueOnce([]);
    txMock.subscription.create.mockResolvedValueOnce({ ...baseSubscription, razorpayOrderId: null });
    razorpayMock.createRazorpayOrder.mockResolvedValueOnce({
      id: "order-wrong-amount", receipt: "subscription-1", status: "created", attempts: 0, amount_paid: 0, amount: 1, currency: "INR",
    });

    await expect(createSubscriptionOrder("user-1", "BRONZE", "MONTHLY"))
      .rejects.toThrow("PAYMENT_ORDER_MISMATCH");
    expect(prismaMock.subscription.updateMany).toHaveBeenCalledOnce();
    expect(prismaMock.subscription.updateMany.mock.calls[0][0].data).toEqual({ status: SubscriptionStatus.FAILED });
  });

  it("withholds checkout credentials when the reservation was lost during the Razorpay request", async () => {
    txMock.subscription.findMany.mockResolvedValueOnce([]);
    txMock.subscription.create.mockResolvedValueOnce({
      ...baseSubscription,
      razorpayOrderId: null,
      createdAt: new Date(),
    });
    prismaMock.subscription.updateMany.mockResolvedValueOnce({ count: 0 });
    razorpayMock.createRazorpayOrder.mockResolvedValueOnce({
      id: "order-orphaned", receipt: "subscription-1", status: "created", attempts: 0, amount_paid: 0, amount: 19900, currency: "INR",
    });

    await expect(createSubscriptionOrder("user-1", "BRONZE", "MONTHLY"))
      .rejects.toThrow("SUBSCRIPTION_ORDER_RESERVATION_LOST");
  });

  it("does not issue a different order while a payment is pending", async () => {
    prismaMock.$transaction.mockImplementationOnce(async (callback: (client: typeof txMock) => Promise<unknown>) => {
      txMock.subscription.findMany.mockResolvedValueOnce([{ ...baseSubscription }]);
      return callback(txMock);
    });
    razorpayMock.fetchRazorpayOrder.mockResolvedValueOnce({
      id: "order-1", receipt: "subscription-1", status: "attempted", attempts: 1, amount_paid: 0, amount: 19900, currency: "INR",
    });
    razorpayMock.fetchRazorpayOrderPayments.mockResolvedValueOnce(paymentCollection([
      { entity: "payment", id: "pay_created_1", order_id: "order-1", amount: 19900, currency: "INR", status: "created" },
    ]));
    await expect(createSubscriptionOrder("user-1", "SILVER", "MONTHLY"))
      .rejects.toThrow("SUBSCRIPTION_PAYMENT_PENDING");
    expect(razorpayMock.createRazorpayOrder).not.toHaveBeenCalled();
  });

  it("rejects invalid signatures before contacting the provider or activating", async () => {
    razorpayMock.verifyRazorpayPayment.mockReturnValue(false);
    await expect(verifySubscriptionPayment("user-1", "subscription-1", "order-1", "payment-1", "bad"))
      .rejects.toThrow("INVALID_PAYMENT_SIGNATURE");
    expect(razorpayMock.fetchRazorpayPayment).not.toHaveBeenCalled();
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it.each([
    ["payment id", { id: "other-payment" }],
    ["payment order", { order_id: "other-order" }],
    ["payment status", { status: "authorized" }],
    ["payment amount", { amount: 19901 }],
    ["payment currency", { currency: "USD" }],
  ])("rejects a mismatched %s", async (_label, overrides) => {
    setCapturedPayment(overrides);
    await expect(verifySubscriptionPayment("user-1", "subscription-1", "order-1", "payment-1", "valid-signature"))
      .rejects.toThrow("PAYMENT_NOT_CONFIRMED");
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it.each([
    ["order id", { id: "other-order" }],
    ["order receipt", { receipt: "other-subscription" }],
    ["order status", { status: "attempted" }],
    ["order amount", { amount: 19901 }],
    ["order currency", { currency: "USD" }],
  ])("rejects a mismatched %s", async (_label, overrides) => {
    razorpayMock.fetchRazorpayOrder.mockResolvedValue({
      id: "order-1", receipt: "subscription-1", status: "paid", amount: 19900, currency: "INR", ...overrides,
    });
    await expect(verifySubscriptionPayment("user-1", "subscription-1", "order-1", "payment-1", "valid-signature"))
      .rejects.toThrow("PAYMENT_NOT_CONFIRMED");
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it("does not activate pending or failed payments", async () => {
    setCapturedPayment({ status: "failed" });
    await expect(verifySubscriptionPayment("user-1", "subscription-1", "order-1", "payment-1", "valid-signature"))
      .rejects.toThrow("PAYMENT_NOT_CONFIRMED");
    expect(txMock.user.update).not.toHaveBeenCalled();
  });

  it("returns idempotently for the same already-active payment", async () => {
    prismaMock.subscription.findFirst.mockResolvedValue({
      ...baseSubscription, status: SubscriptionStatus.ACTIVE,
      razorpayPaymentId: "payment-1", invoiceNumber: "VID-123", expiresAt: new Date("2026-02-01T00:00:00.000Z"),
    });
    const result = await verifySubscriptionPayment("user-1", "subscription-1", "order-1", "payment-1", "valid-signature");
    expect(result).toMatchObject({ activatedNow: false, invoiceNumber: "VID-123" });
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
    expect(razorpayMock.fetchRazorpayPayment).not.toHaveBeenCalled();
  });

  it("does not activate twice when the same successful checkout callback is repeated", async () => {
    const activeSubscription = {
      ...baseSubscription,
      status: SubscriptionStatus.ACTIVE,
      razorpayPaymentId: "payment-1",
      invoiceNumber: "VID-20260101-ION-1",
      expiresAt: new Date("2026-02-01T00:00:00.000Z"),
    };
    prismaMock.subscription.findFirst
      .mockResolvedValueOnce({ ...baseSubscription })
      .mockResolvedValueOnce(activeSubscription);

    const first = await verifySubscriptionPayment("user-1", "subscription-1", "order-1", "payment-1", "valid-signature");
    const duplicate = await verifySubscriptionPayment("user-1", "subscription-1", "order-1", "payment-1", "valid-signature");

    expect(first.activatedNow).toBe(true);
    expect(duplicate.activatedNow).toBe(false);
    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
    expect(txMock.user.update).toHaveBeenCalledTimes(1);
    expect(razorpayMock.fetchRazorpayPayment).toHaveBeenCalledTimes(1);
  });

  it("rejects a different payment ID for an already-active subscription", async () => {
    prismaMock.subscription.findFirst.mockResolvedValue({
      ...baseSubscription,
      status: SubscriptionStatus.ACTIVE,
      razorpayPaymentId: "payment-original",
    });

    await expect(verifySubscriptionPayment("user-1", "subscription-1", "order-1", "payment-other", "valid-signature"))
      .rejects.toThrow("SUBSCRIPTION_ALREADY_ACTIVATED");
    expect(razorpayMock.fetchRazorpayPayment).not.toHaveBeenCalled();
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it("recovers a captured payment through the trusted webhook service path", async () => {
    const result = await recoverSubscriptionPayment("order-1", "payment-1");
    expect(result).toMatchObject({ activatedNow: true, paymentId: "payment-1" });
    expect(razorpayMock.verifyRazorpayPayment).not.toHaveBeenCalled();
    expect(razorpayMock.fetchRazorpayPayment).toHaveBeenCalledWith("payment-1");
  });

  it("records but does not apply a captured older payment over a newer active subscription", async () => {
    txMock.subscription.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: "newer-subscription" });
    await expect(recoverSubscriptionPayment("order-1", "payment-1"))
      .rejects.toThrow("PAYMENT_CAPTURED_ORDER_SUPERSEDED");
    expect(txMock.subscription.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: "subscription-1", status: SubscriptionStatus.PENDING }),
      data: expect.objectContaining({ status: SubscriptionStatus.CANCELLED, razorpayPaymentId: "payment-1" }),
    }));
    expect(txMock.user.update).not.toHaveBeenCalled();
  });

  it("records an older verification capture for reconciliation while a newer checkout is pending", async () => {
    const oldFailedOrder = { ...baseSubscription, status: SubscriptionStatus.FAILED };
    const fencedOrder = {
      ...oldFailedOrder,
      status: SubscriptionStatus.CANCELLED,
      razorpayPaymentId: "payment-1",
      invoiceNumber: null,
    };
    prismaMock.subscription.findFirst
      .mockResolvedValueOnce(oldFailedOrder)
      .mockResolvedValueOnce(fencedOrder);
    txMock.subscription.findUnique
      .mockResolvedValueOnce(oldFailedOrder)
      .mockResolvedValueOnce(fencedOrder);
    txMock.subscription.findFirst.mockResolvedValueOnce({ id: "newer-pending-reservation" });

    await expect(verifySubscriptionPayment("user-1", "subscription-1", "order-1", "payment-1", "valid-signature"))
      .rejects.toThrow("PAYMENT_CAPTURED_ORDER_SUPERSEDED");
    expect(txMock.subscription.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        id: "subscription-1",
        userId: "user-1",
        status: SubscriptionStatus.FAILED,
        razorpayOrderId: "order-1",
        invoiceNumber: null,
        OR: [
          { razorpayPaymentId: null },
          { razorpayPaymentId: "payment-1" },
        ],
      }),
      data: expect.objectContaining({
        status: SubscriptionStatus.CANCELLED,
        razorpayPaymentId: "payment-1",
        cancelledAt: expect.any(Date),
        renewalEnabled: false,
        nextRenewalAt: null,
        razorpaySignature: "valid-signature",
      }),
    }));
    expect(txMock.user.update).not.toHaveBeenCalled();

    await expect(recoverSubscriptionPayment("order-1", "payment-1"))
      .rejects.toThrow("PAYMENT_CAPTURED_ORDER_SUPERSEDED");
    expect(txMock.subscription.updateMany).toHaveBeenCalledTimes(1);
    expect(txMock.user.update).not.toHaveBeenCalled();
  });

  it("retires an abandoned unpaid pending order and lets the user start a different plan", async () => {
    txMock.subscription.findMany
      .mockResolvedValueOnce([{ ...baseSubscription }])
      .mockResolvedValueOnce([]);
    txMock.subscription.updateMany.mockResolvedValueOnce({ count: 1 });
    txMock.subscription.create.mockResolvedValueOnce({
      ...baseSubscription,
      id: "subscription-silver",
      plan: SubscriptionPlan.SILVER,
      amountPaise: 39900,
      razorpayOrderId: null,
    });
    prismaMock.subscription.updateMany.mockResolvedValueOnce({ count: 1 });
    razorpayMock.fetchRazorpayOrder.mockResolvedValueOnce({
      id: "order-1", receipt: "subscription-1", status: "created", attempts: 0, amount_paid: 0, amount: 19900, currency: "INR",
    });
    razorpayMock.createRazorpayOrder.mockResolvedValueOnce({
      id: "order-silver", receipt: "subscription-silver", status: "created", attempts: 0, amount_paid: 0, amount: 39900, currency: "INR",
    });

    const result = await createSubscriptionOrder("user-1", "SILVER", "MONTHLY");
    expect(result).toMatchObject({ subscriptionId: "subscription-silver", orderId: "order-silver", amount: 39900 });
    expect(txMock.subscription.updateMany).toHaveBeenCalledWith({
      where: {
        id: { in: ["subscription-1"] },
        userId: "user-1",
        status: SubscriptionStatus.PENDING,
        razorpayPaymentId: null,
      },
      data: { status: SubscriptionStatus.CANCELLED },
    });
  });

  it("keeps an attempted order unresolved when all currently listed payment attempts are failed", async () => {
    txMock.subscription.findMany.mockResolvedValueOnce([{ ...baseSubscription }]);
    razorpayMock.fetchRazorpayOrder.mockResolvedValueOnce({
      id: "order-1", receipt: "subscription-1", status: "attempted", attempts: 1, amount_paid: 0, amount: 19900, currency: "INR",
    });
    razorpayMock.fetchRazorpayOrderPayments.mockResolvedValueOnce(paymentCollection([
      { entity: "payment", id: "pay_failed_1", order_id: "order-1", amount: 19900, currency: "INR", status: "failed" },
    ]));

    await expect(createSubscriptionOrder("user-1", "GOLD", "MONTHLY"))
      .rejects.toThrow("SUBSCRIPTION_PAYMENT_PENDING");
    expect(razorpayMock.createRazorpayOrder).not.toHaveBeenCalled();
    expect(txMock.subscription.updateMany).not.toHaveBeenCalled();

    txMock.subscription.findMany.mockResolvedValueOnce([{
      ...baseSubscription,
      id: "subscription-stale",
      razorpayOrderId: "order-stale",
      razorpayPaymentId: null,
      createdAt: new Date(),
    }]);
    razorpayMock.fetchRazorpayOrder.mockResolvedValueOnce({
      id: "order-stale", receipt: "subscription-stale", status: "attempted", attempts: 1,
      amount_paid: 0, amount: 19900, currency: "INR",
    });
    razorpayMock.fetchRazorpayOrderPayments.mockResolvedValueOnce(paymentCollection([
      { entity: "payment", id: "pay_failed_1", order_id: "order-stale", amount: 19900, currency: "INR", status: "failed" },
    ]));

    await expect(cancelSubscription("user-1")).rejects.toThrow("SUBSCRIPTION_PAYMENT_PENDING");
    expect(txMock.subscription.updateMany).not.toHaveBeenCalled();
  });

  it("blocks switching plans when an attempted order has an authorized or created payment in progress", async () => {
    txMock.subscription.findMany.mockResolvedValueOnce([{ ...baseSubscription }]);
    razorpayMock.fetchRazorpayOrder.mockResolvedValueOnce({
      id: "order-1", receipt: "subscription-1", status: "attempted", attempts: 1, amount_paid: 0, amount: 19900, currency: "INR",
    });
    razorpayMock.fetchRazorpayOrderPayments.mockResolvedValueOnce(paymentCollection([
      { entity: "payment", id: "pay_auth_1", order_id: "order-1", amount: 19900, currency: "INR", status: "authorized" },
    ]));

    await expect(createSubscriptionOrder("user-1", "SILVER", "MONTHLY"))
      .rejects.toThrow("SUBSCRIPTION_PAYMENT_PENDING");
    expect(razorpayMock.createRazorpayOrder).not.toHaveBeenCalled();
  });

  it("marks abandoned unpaid orders as FAILED on dismiss/failure inside an advisory lock without modifying paid/pending payments", async () => {
    prismaMock.subscription.findFirst.mockResolvedValueOnce({
      ...baseSubscription,
      id: "subscription-1",
      status: SubscriptionStatus.PENDING,
      razorpayOrderId: "order-1",
      razorpayPaymentId: null,
    });
    txMock.subscription.findFirst.mockResolvedValueOnce({
      id: "subscription-1",
      status: SubscriptionStatus.PENDING,
      razorpayOrderId: "order-1",
      razorpayPaymentId: null,
    });
    razorpayMock.fetchRazorpayOrder.mockResolvedValueOnce({
      id: "order-1", receipt: "subscription-1", status: "created", attempts: 0,
      amount_paid: 0, amount: 19900, currency: "INR",
    });
    txMock.subscription.updateMany.mockResolvedValueOnce({ count: 1 });

    await expect(abandonPendingSubscriptionOrder("user-1", "subscription-1")).resolves.toEqual({
      abandoned: true,
      status: SubscriptionStatus.FAILED,
    });
    expect(txMock.$queryRaw).toHaveBeenCalled();
    expect(txMock.subscription.updateMany).toHaveBeenCalledWith({
      where: {
        id: "subscription-1",
        userId: "user-1",
        status: SubscriptionStatus.PENDING,
        razorpayOrderId: "order-1",
        razorpayPaymentId: null,
      },
      data: { status: SubscriptionStatus.FAILED },
    });

    // Does NOT mark paid/authorized order FAILED
    prismaMock.subscription.findFirst.mockResolvedValueOnce({
      ...baseSubscription,
      id: "subscription-paid",
      status: SubscriptionStatus.PENDING,
      razorpayOrderId: "order-paid",
      razorpayPaymentId: null,
    });
    razorpayMock.fetchRazorpayOrder.mockResolvedValueOnce({
      id: "order-paid", receipt: "subscription-paid", status: "paid", attempts: 1,
      amount_paid: 19900, amount: 19900, currency: "INR",
    });

    await expect(abandonPendingSubscriptionOrder("user-1", "subscription-paid")).resolves.toEqual({
      abandoned: false,
      status: SubscriptionStatus.PENDING,
    });
    expect(txMock.subscription.updateMany).toHaveBeenCalledTimes(1);

    prismaMock.subscription.findFirst.mockResolvedValueOnce({
      ...baseSubscription,
      id: "subscription-late-capture",
      status: SubscriptionStatus.PENDING,
      razorpayOrderId: "order-late-capture",
      razorpayPaymentId: null,
    });
    razorpayMock.fetchRazorpayOrder.mockResolvedValueOnce({
      id: "order-late-capture", receipt: "subscription-late-capture", status: "attempted", attempts: 1,
      amount_paid: 0, amount: 19900, currency: "INR",
    });
    razorpayMock.fetchRazorpayOrderPayments.mockResolvedValueOnce(paymentCollection([
      { entity: "payment", id: "pay-late-capture", order_id: "order-late-capture", amount: 19900, currency: "INR", status: "failed" },
    ]));
    await expect(abandonPendingSubscriptionOrder("user-1", "subscription-late-capture")).resolves.toEqual({
      abandoned: false,
      status: SubscriptionStatus.PENDING,
    });
    expect(txMock.subscription.updateMany).toHaveBeenCalledTimes(1);
  });

  it("prevents abandon TOCTOU overwrite when payment activates before acquiring the lock", async () => {
    prismaMock.subscription.findFirst.mockResolvedValueOnce({
      ...baseSubscription,
      id: "subscription-race",
      status: SubscriptionStatus.PENDING,
      razorpayOrderId: "order-race",
      razorpayPaymentId: null,
    });
    razorpayMock.fetchRazorpayOrder.mockResolvedValueOnce({
      id: "order-race", receipt: "subscription-race", status: "created", attempts: 0,
      amount_paid: 0, amount: 19900, currency: "INR",
    });
    txMock.subscription.findFirst.mockResolvedValueOnce({
      id: "subscription-race",
      status: SubscriptionStatus.ACTIVE,
      razorpayOrderId: "order-race",
      razorpayPaymentId: "pay-race",
    });

    await expect(abandonPendingSubscriptionOrder("user-1", "subscription-race")).resolves.toEqual({
      abandoned: false,
      status: SubscriptionStatus.ACTIVE,
    });
    expect(txMock.subscription.updateMany).not.toHaveBeenCalled();

    // Duplicate abandon on already-FAILED order returns idempotently without re-fetching Razorpay
    prismaMock.subscription.findFirst.mockResolvedValueOnce({
      id: "subscription-failed",
      status: SubscriptionStatus.FAILED,
      razorpayOrderId: "order-failed",
      razorpayPaymentId: null,
    });
    await expect(abandonPendingSubscriptionOrder("user-1", "subscription-failed")).resolves.toEqual({
      abandoned: false,
      status: SubscriptionStatus.FAILED,
    });
    expect(razorpayMock.fetchRazorpayOrder).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["created order response missing its ID", { status: "created", attempts: 0 }, undefined],
    ["malformed payments payload without items array", { id: "order-1", receipt: "subscription-1", amount: 19900, currency: "INR", status: "attempted", attempts: 1, amount_paid: 0 }, {}],
    ["unknown Razorpay order status", { id: "order-1", receipt: "subscription-1", amount: 19900, currency: "INR", status: "mystery_state", attempts: 0, amount_paid: 0 }, undefined],
    ["attempted order with empty payments items list", { id: "order-1", receipt: "subscription-1", amount: 19900, currency: "INR", status: "attempted", attempts: 1, amount_paid: 0 }, paymentCollection([])],
    ["refunded payment item remains unresolved", { id: "order-1", receipt: "subscription-1", amount: 19900, currency: "INR", status: "attempted", attempts: 1, amount_paid: 0 }, paymentCollection([{ entity: "payment", id: "pay-1", order_id: "order-1", amount: 19900, currency: "INR", status: "refunded" }])],
  ])("fails safely (preserves PENDING) when inspecting %s", async (_label, orderResp, paymentsResp) => {
    prismaMock.subscription.findFirst.mockResolvedValueOnce({
      ...baseSubscription,
      id: "subscription-1",
      status: SubscriptionStatus.PENDING,
      razorpayOrderId: "order-1",
      razorpayPaymentId: null,
    });
    razorpayMock.fetchRazorpayOrder.mockResolvedValueOnce(orderResp);
    if (paymentsResp !== undefined) {
      razorpayMock.fetchRazorpayOrderPayments.mockResolvedValueOnce(paymentsResp);
    }

    await expect(abandonPendingSubscriptionOrder("user-1", "subscription-1")).resolves.toEqual({
      abandoned: false,
      status: SubscriptionStatus.PENDING,
    });
    expect(txMock.subscription.updateMany).not.toHaveBeenCalled();
  });

  it("throws PAYMENT_CONFIRMATION_PENDING when inspecting an already-paid pending order", async () => {
    txMock.subscription.findMany.mockResolvedValueOnce([{ ...baseSubscription }]);
    razorpayMock.fetchRazorpayOrder.mockResolvedValueOnce({
      id: "order-1", receipt: "subscription-1", status: "attempted", attempts: 1,
      amount_paid: 0, amount: 19900, currency: "INR",
    });
    razorpayMock.fetchRazorpayOrderPayments.mockResolvedValueOnce(paymentCollection([
      { entity: "payment", id: "pay_cap_1", order_id: "order-1", amount: 19900, currency: "INR", status: "captured" },
    ]));

    await expect(createSubscriptionOrder("user-1", "SILVER", "MONTHLY"))
      .rejects.toThrow("PAYMENT_CONFIRMATION_PENDING");
    expect(razorpayMock.createRazorpayOrder).not.toHaveBeenCalled();
  });

  it("clears abandoned sibling orders and resumes matching pending plan or surfaces review/paid conflicts", async () => {
    const bronzePending = { ...baseSubscription, id: "sub-bronze", plan: SubscriptionPlan.BRONZE, razorpayOrderId: "order-bronze" };
    const staleSilver = { ...baseSubscription, id: "sub-stale", plan: SubscriptionPlan.SILVER, razorpayOrderId: "order-stale" };

    txMock.subscription.findMany
      .mockResolvedValueOnce([bronzePending, staleSilver])
      .mockResolvedValueOnce([bronzePending]);
    razorpayMock.fetchRazorpayOrder
      .mockResolvedValueOnce({ id: "order-bronze", receipt: "sub-bronze", amount: 19900, currency: "INR", status: "created", attempts: 0, amount_paid: 0 })
      .mockResolvedValueOnce({ id: "order-stale", receipt: "sub-stale", amount: 19900, currency: "INR", status: "created", attempts: 0, amount_paid: 0 })
      .mockResolvedValueOnce({ id: "order-bronze", receipt: "sub-bronze", status: "created", attempts: 0, amount_paid: 0, amount: 19900, currency: "INR" });
    txMock.subscription.findUnique.mockResolvedValueOnce(bronzePending);

    const resumed = await createSubscriptionOrder("user-1", "BRONZE", "MONTHLY");
    expect(resumed).toMatchObject({ subscriptionId: "sub-bronze", orderId: "order-bronze", resumed: true });
    expect(txMock.subscription.updateMany).toHaveBeenCalledWith({
      where: {
        id: { in: ["sub-stale"] },
        userId: "user-1",
        status: SubscriptionStatus.PENDING,
        razorpayPaymentId: null,
      },
      data: { status: SubscriptionStatus.CANCELLED },
    });

    // Clears abandoned sibling even when remaining orders include an already-paid one
    txMock.subscription.findMany.mockResolvedValueOnce([bronzePending, staleSilver]);
    razorpayMock.fetchRazorpayOrder
      .mockResolvedValueOnce({ id: "order-bronze", receipt: "sub-bronze", amount: 19900, currency: "INR", status: "paid", attempts: 1, amount_paid: 19900 })
      .mockResolvedValueOnce({ id: "order-stale", receipt: "sub-stale", amount: 19900, currency: "INR", status: "created", attempts: 0, amount_paid: 0 });
    await expect(createSubscriptionOrder("user-1", "GOLD", "MONTHLY")).rejects.toThrow("PAYMENT_CONFIRMATION_PENDING");
    expect(txMock.subscription.updateMany).toHaveBeenCalledTimes(2);
  });

  it("keeps cancellation final when it wins a race with provider verification and records the late capture", async () => {
    const cancelledOrder = {
      ...baseSubscription,
      id: "subscription-cancel-race",
      status: SubscriptionStatus.PENDING,
      razorpayOrderId: "order-cancel-race",
      razorpayPaymentId: null,
      invoiceNumber: null,
    };
    const currentActive = {
      ...baseSubscription,
      id: "active-subscription",
      status: SubscriptionStatus.ACTIVE,
      razorpayOrderId: "order-active",
      razorpayPaymentId: "payment-active",
      invoiceNumber: "VID-ACTIVE",
      startedAt: new Date("2025-01-01T00:00:00.000Z"),
      expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    };
    const capturedPayment = {
      id: "payment-cancel-race", order_id: "order-cancel-race", status: "captured", amount: 19900, currency: "INR",
    };
    const paidOrder = {
      id: "order-cancel-race", receipt: "subscription-cancel-race", status: "paid", attempts: 1,
      amount_paid: 19900, amount: 19900, currency: "INR",
    };
    let finishPaymentFetch!: (payment: typeof capturedPayment) => void;
    let finishOrderFetch!: (order: typeof paidOrder) => void;
    let signalPaymentFetchStarted!: () => void;
    const paymentFetchStarted = new Promise<void>((resolve) => { signalPaymentFetchStarted = resolve; });
    const paymentFetch = new Promise<typeof capturedPayment>((resolve) => { finishPaymentFetch = resolve; });
    const orderFetch = new Promise<typeof paidOrder>((resolve) => { finishOrderFetch = resolve; });
    const providerOrderCreated = {
      id: "order-cancel-race", receipt: "subscription-cancel-race", status: "created", attempts: 0,
      amount_paid: 0, amount: 19900, currency: "INR",
    };
    let orderFetchCount = 0;
    let cancelledReservation = { ...cancelledOrder };
    let activeSubscriptionWasCancelled = false;

    prismaMock.subscription.findFirst.mockResolvedValueOnce({ ...cancelledOrder });
    txMock.subscription.findMany.mockResolvedValueOnce([{ ...cancelledOrder }]);
    txMock.subscription.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(currentActive);
    txMock.subscription.findUnique.mockImplementation(async () => ({ ...cancelledReservation }));
    txMock.subscription.updateMany.mockImplementation(async (args: {
      where: { id?: string | { in?: string[] } };
      data: Record<string, unknown>;
    }) => {
      const targetsCancelledOrder = args.where.id === cancelledOrder.id ||
        (typeof args.where.id === "object" && args.where.id?.in?.includes(cancelledOrder.id));
      if (targetsCancelledOrder) {
        cancelledReservation = { ...cancelledReservation, ...args.data } as typeof cancelledReservation;
      }
      if (args.where.id === currentActive.id) {
        activeSubscriptionWasCancelled = args.data.status === SubscriptionStatus.CANCELLED;
      }
      return { count: 1 };
    });
    razorpayMock.fetchRazorpayPayment.mockImplementationOnce(() => {
      signalPaymentFetchStarted();
      return paymentFetch;
    });
    razorpayMock.fetchRazorpayOrder.mockImplementation(async () => {
      orderFetchCount += 1;
      return orderFetchCount === 1 ? orderFetch : providerOrderCreated;
    });

    const recovery = recoverSubscriptionPayment("order-cancel-race", "payment-cancel-race");
    await paymentFetchStarted;
    await expect(cancelSubscription("user-1")).resolves.toMatchObject({ status: SubscriptionStatus.CANCELLED });
    expect(cancelledReservation.status).toBe(SubscriptionStatus.CANCELLED);
    expect(activeSubscriptionWasCancelled).toBe(true);

    finishPaymentFetch(capturedPayment);
    finishOrderFetch(paidOrder);
    await expect(recovery).rejects.toThrow("PAYMENT_CAPTURED_ORDER_SUPERSEDED");
    expect(cancelledReservation).toMatchObject({
      status: SubscriptionStatus.CANCELLED,
      razorpayPaymentId: "payment-cancel-race",
      invoiceNumber: null,
    });
    expect(txMock.user.update).not.toHaveBeenCalled();
    expect(txMock.$queryRaw).toHaveBeenCalled();
  });

  it("records a cancelled reservation capture from verification and makes duplicate recovery idempotent", async () => {
    const cancelledReservation = {
      ...baseSubscription,
      status: SubscriptionStatus.CANCELLED,
      razorpayOrderId: "order-cancelled",
      razorpayPaymentId: null,
      invoiceNumber: null,
    };
    const recordedReservation = { ...cancelledReservation, razorpayPaymentId: "payment-1" };
    prismaMock.subscription.findFirst
      .mockResolvedValueOnce(cancelledReservation)
      .mockResolvedValueOnce(recordedReservation);
    txMock.subscription.findUnique
      .mockResolvedValueOnce(cancelledReservation)
      .mockResolvedValueOnce(recordedReservation);
    razorpayMock.fetchRazorpayPayment.mockResolvedValue({
      id: "payment-1", order_id: "order-cancelled", status: "captured", amount: 19900, currency: "INR",
    });
    razorpayMock.fetchRazorpayOrder.mockResolvedValue({
      id: "order-cancelled", receipt: "subscription-1", status: "paid", attempts: 1,
      amount_paid: 19900, amount: 19900, currency: "INR",
    });
    txMock.subscription.updateMany.mockResolvedValueOnce({ count: 1 });

    await expect(verifySubscriptionPayment("user-1", "subscription-1", "order-cancelled", "payment-1", "valid-signature"))
      .rejects.toThrow("PAYMENT_CAPTURED_ORDER_SUPERSEDED");
    expect(txMock.subscription.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        id: "subscription-1",
        status: SubscriptionStatus.CANCELLED,
        razorpayPaymentId: null,
        invoiceNumber: null,
      }),
      data: expect.objectContaining({ razorpayPaymentId: "payment-1" }),
    }));

    await expect(recoverSubscriptionPayment("order-cancelled", "payment-1"))
      .rejects.toThrow("PAYMENT_CAPTURED_ORDER_SUPERSEDED");
    expect(txMock.subscription.updateMany).toHaveBeenCalledTimes(1);
    expect(txMock.user.update).not.toHaveBeenCalled();
  });

  it("recovers a prematurely marked FAILED order when Razorpay captured payment, while blocking EXPIRED/CANCELLED and superseded orders", async () => {
    const failedOrderSub = { ...baseSubscription, status: SubscriptionStatus.FAILED };
    prismaMock.subscription.findFirst.mockResolvedValueOnce({ ...failedOrderSub });
    txMock.subscription.findUnique.mockResolvedValueOnce({ ...failedOrderSub });
    txMock.subscription.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null);

    const verified = await verifySubscriptionPayment("user-1", "subscription-1", "order-1", "payment-1", "valid-signature");
    expect(verified).toMatchObject({ success: true, activatedNow: true, plan: SubscriptionPlan.BRONZE });
    expect(txMock.subscription.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: "subscription-1", status: SubscriptionStatus.FAILED, razorpayOrderId: "order-1" }),
      data: expect.objectContaining({ status: SubscriptionStatus.ACTIVE, razorpayPaymentId: "payment-1" }),
    }));

    // Webhook recovery on prematurely FAILED order succeeds too
    prismaMock.subscription.findFirst.mockResolvedValueOnce({ ...failedOrderSub });
    txMock.subscription.findUnique.mockResolvedValueOnce({ ...failedOrderSub });
    txMock.subscription.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null);
    const webhookRecovered = await recoverSubscriptionPayment("order-1", "payment-1");
    expect(webhookRecovered).toMatchObject({ success: true, activatedNow: true });

    // Superseded FAILED order does NOT activate
    prismaMock.subscription.findFirst.mockResolvedValueOnce({ ...failedOrderSub });
    txMock.subscription.findUnique.mockResolvedValueOnce({ ...failedOrderSub });
    txMock.subscription.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: "newer-active-sub" });
    await expect(recoverSubscriptionPayment("order-1", "payment-1")).rejects.toThrow("PAYMENT_CAPTURED_ORDER_SUPERSEDED");

    // CANCELLED / EXPIRED orders must NEVER reactivate
    prismaMock.subscription.findFirst.mockResolvedValueOnce({
      ...baseSubscription,
      status: SubscriptionStatus.CANCELLED,
      invoiceNumber: "VID-CANCELLED-PAID",
      razorpayPaymentId: "payment-1",
    });
    await expect(verifySubscriptionPayment("user-1", "subscription-1", "order-1", "payment-1", "valid-signature"))
      .rejects.toThrow("SUBSCRIPTION_NOT_PENDING");
    prismaMock.subscription.findFirst.mockResolvedValueOnce({ ...baseSubscription, status: SubscriptionStatus.EXPIRED });
    await expect(recoverSubscriptionPayment("order-1", "payment-1")).rejects.toThrow("SUBSCRIPTION_NOT_PENDING");
  });

  it("fences an older checkout across a deterministic capture and reservation interleaving, then activates the newer checkout", async () => {
    type StoredRow = Record<string, unknown>;
    const olderRow: StoredRow = {
      ...baseSubscription,
      status: SubscriptionStatus.PENDING,
      razorpayOrderId: "order-1",
      razorpayPaymentId: null,
      invoiceNumber: null,
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
    };
    const rows: StoredRow[] = [olderRow];

    const matchesFilter = (actual: unknown, filter: unknown): boolean => {
      if (Array.isArray(filter)) return filter.includes(actual);
      if (filter && typeof filter === "object") {
        const objectFilter = filter as Record<string, unknown>;
        if ("in" in objectFilter && Array.isArray(objectFilter.in)) return objectFilter.in.includes(actual);
        if ("not" in objectFilter) return actual !== objectFilter.not;
        if ("gt" in objectFilter) {
          return actual instanceof Date && objectFilter.gt instanceof Date && actual > objectFilter.gt;
        }
        return true;
      }
      return actual === filter;
    };
    const matchesWhere = (row: StoredRow, where: Record<string, unknown>): boolean => {
      for (const [key, filter] of Object.entries(where)) {
        if (key === "OR") {
          if (!Array.isArray(filter) || !filter.some((clause) =>
            clause && typeof clause === "object" && Object.entries(clause as Record<string, unknown>)
              .every(([field, expected]) => matchesFilter(row[field], expected)))) return false;
        } else if (!matchesFilter(row[key], filter)) {
          return false;
        }
      }
      return true;
    };

    txMock.subscription.findMany.mockImplementation(async (args: { where: Record<string, unknown> }) =>
      rows.filter((row) => matchesWhere(row, args.where)).map((row) => ({ ...row })),
    );
    txMock.subscription.findUnique.mockImplementation(async (args: { where: { id: string } }) => {
      const row = rows.find((item) => item.id === args.where.id);
      return row ? { ...row } : null;
    });
    txMock.subscription.findFirst.mockResolvedValue(null);
    txMock.subscription.create.mockImplementation(async (args: { data: Record<string, unknown> }) => {
      const row: StoredRow = {
        ...args.data,
        id: "subscription-new",
        userId: "user-1",
        createdAt: new Date("2026-01-02T00:00:00.000Z"),
        razorpayOrderId: null,
        razorpayPaymentId: null,
        invoiceNumber: null,
        startedAt: null,
        expiresAt: null,
      };
      rows.push(row);
      return { ...row };
    });
    txMock.subscription.updateMany.mockImplementation(async (args: {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    }) => {
      const matchesId = (row: StoredRow) => matchesFilter(row.id, args.where.id);
      const matched = rows.filter((row) => matchesId(row) && matchesWhere(row, args.where));
      for (const row of matched) Object.assign(row, args.data);
      return { count: matched.length };
    });
    prismaMock.subscription.findFirst.mockImplementation(async (args: { where: Record<string, unknown> }) => {
      const row = rows.find((item) => matchesWhere(item, args.where));
      return row ? { ...row } : null;
    });
    prismaMock.subscription.updateMany.mockImplementation(async (args: {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    }) => {
      const matched = rows.filter((row) => matchesWhere(row, args.where));
      for (const row of matched) Object.assign(row, args.data);
      return { count: matched.length };
    });

    let signalPaymentFetch!: () => void;
    let releaseOlderCapture!: (payment: Record<string, unknown>) => void;
    const paymentFetchStarted = new Promise<void>((resolve) => { signalPaymentFetch = resolve; });
    const olderCapture = new Promise<Record<string, unknown>>((resolve) => { releaseOlderCapture = resolve; });
    razorpayMock.fetchRazorpayPayment.mockImplementation((paymentId: string) => {
      if (paymentId === "payment-1") {
        signalPaymentFetch();
        return olderCapture;
      }
      return Promise.resolve({
        id: paymentId, order_id: "order-new", status: "captured", amount: 39900, currency: "INR",
      });
    });
    let olderOrderFetchCount = 0;
    razorpayMock.fetchRazorpayOrder.mockImplementation(async (orderId: string) => {
      if (orderId === "order-1") {
        olderOrderFetchCount += 1;
        return olderOrderFetchCount === 2
          ? { id: "order-1", receipt: "subscription-1", status: "created", attempts: 0, amount_paid: 0, amount: 19900, currency: "INR" }
          : { id: "order-1", receipt: "subscription-1", status: "paid", attempts: 1, amount_paid: 19900, amount: 19900, currency: "INR" };
      }
      return { id: "order-new", receipt: "subscription-new", status: "paid", attempts: 1, amount_paid: 39900, amount: 39900, currency: "INR" };
    });
    razorpayMock.createRazorpayOrder.mockResolvedValueOnce({
      id: "order-new", receipt: "subscription-new", status: "created", attempts: 0,
      amount_paid: 0, amount: 39900, currency: "INR",
    });

    // The old recovery is waiting on the provider when the new reservation takes
    // the user lock, retires the zero-attempt order, and creates its own order.
    const olderRecovery = recoverSubscriptionPayment("order-1", "payment-1");
    await paymentFetchStarted;
    const newCheckout = await createSubscriptionOrder("user-1", "SILVER", "MONTHLY");
    expect(newCheckout).toMatchObject({ subscriptionId: "subscription-new", orderId: "order-new" });
    expect(olderRow).toMatchObject({ status: SubscriptionStatus.CANCELLED, razorpayOrderId: "order-1" });
    expect(rows.find((row) => row.id === "subscription-new")).toMatchObject({ status: SubscriptionStatus.PENDING });

    releaseOlderCapture({
      id: "payment-1", order_id: "order-1", status: "captured", amount: 19900, currency: "INR",
    });
    await expect(olderRecovery).rejects.toThrow("PAYMENT_CAPTURED_ORDER_SUPERSEDED");
    expect(olderRow).toMatchObject({
      status: SubscriptionStatus.CANCELLED,
      razorpayPaymentId: "payment-1",
      invoiceNumber: null,
    });
    expect(txMock.user.update).not.toHaveBeenCalled();

    // The legitimate newest checkout still activates after the older capture is
    // durably recorded for reconciliation.
    const newerRecovery = await recoverSubscriptionPayment("order-new", "payment-new");
    expect(newerRecovery).toMatchObject({ activatedNow: true, plan: SubscriptionPlan.SILVER });
    expect(rows.find((row) => row.id === "subscription-new")).toMatchObject({
      status: SubscriptionStatus.ACTIVE,
      razorpayPaymentId: "payment-new",
      razorpayOrderId: "order-new",
    });
    expect(olderRow.status).toBe(SubscriptionStatus.CANCELLED);

    const updatesBeforeDuplicate = txMock.subscription.updateMany.mock.calls.length;
    await expect(recoverSubscriptionPayment("order-1", "payment-1"))
      .rejects.toThrow("PAYMENT_CAPTURED_ORDER_SUPERSEDED");
    expect(txMock.subscription.updateMany).toHaveBeenCalledTimes(updatesBeforeDuplicate);
    expect(olderRow).toMatchObject({ razorpayPaymentId: "payment-1", invoiceNumber: null });
  });
});
