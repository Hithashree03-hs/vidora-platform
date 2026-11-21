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
      subscription: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn() },
      $transaction: vi.fn(async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx)),
    },
    razorpayMock: {
      createRazorpayOrder: vi.fn(), fetchRazorpayOrder: vi.fn(), fetchRazorpayPayment: vi.fn(), verifyRazorpayPayment: vi.fn(),
    },
  };
});

vi.mock("../src/config/prisma.js", () => ({ default: prismaMock }));
vi.mock("../src/services/razorpay.service.js", () => razorpayMock);

import { SubscriptionPlan, SubscriptionStatus } from "@prisma/client";
import { addBillingMonths, createSubscriptionOrder, recoverSubscriptionPayment, verifySubscriptionPayment } from "../src/services/subscription.service.js";

const baseSubscription = {
  id: "subscription-1", userId: "user-1", plan: SubscriptionPlan.BRONZE,
  billingPeriod: "MONTHLY", status: SubscriptionStatus.PENDING,
  amountPaise: 19900, currency: "INR", razorpayOrderId: "order-1",
  razorpayPaymentId: null, razorpaySignature: null, invoiceNumber: null,
  expiresAt: null, createdAt: new Date("2026-01-01T00:00:00.000Z"),
};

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
  txMock.user.update.mockResolvedValue({});
  razorpayMock.verifyRazorpayPayment.mockReturnValue(true);
  setCapturedPayment();
});

describe("subscription payment reliability", () => {
  it("uses calendar billing months and clamps month-end dates", () => {
    expect(addBillingMonths(new Date("2026-01-31T10:00:00.000Z"), 1).toISOString())
      .toBe("2026-02-28T10:00:00.000Z");
    expect(addBillingMonths(new Date("2024-02-29T10:00:00.000Z"), 12).toISOString())
      .toBe("2025-02-28T10:00:00.000Z");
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
      id: "order-1", receipt: "subscription-1", status: "created", amount: 19900, currency: "INR",
    });
    const result = await createSubscriptionOrder("user-1", "BRONZE", "MONTHLY");
    expect(result).toMatchObject({ orderId: "order-1", resumed: true });
    expect(razorpayMock.createRazorpayOrder).not.toHaveBeenCalled();
    expect(prismaMock.subscription.create).not.toHaveBeenCalled();
  });

  it("passes the saved Razorpay Checkout configuration ID with a new order", async () => {
    const originalConfigId = process.env.RAZORPAY_CHECKOUT_CONFIG_ID;
    process.env.RAZORPAY_CHECKOUT_CONFIG_ID = "config_U2TRJ7IUTCtAcn";
    try {
      txMock.subscription.findMany.mockResolvedValueOnce([]);
      txMock.subscription.create.mockResolvedValueOnce({ ...baseSubscription, razorpayOrderId: null });
      prismaMock.subscription.update.mockResolvedValueOnce({});
      razorpayMock.createRazorpayOrder.mockResolvedValueOnce({
        id: "order-new", amount: 19900, currency: "INR",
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

  it("does not issue a different order while a payment is pending", async () => {
    prismaMock.$transaction.mockImplementationOnce(async (callback: (client: typeof txMock) => Promise<unknown>) => {
      txMock.subscription.findMany.mockResolvedValueOnce([{ ...baseSubscription }]);
      return callback(txMock);
    });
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
    txMock.subscription.findFirst.mockResolvedValue({ id: "newer-subscription" });
    await expect(recoverSubscriptionPayment("order-1", "payment-1"))
      .rejects.toThrow("PAYMENT_CAPTURED_ORDER_SUPERSEDED");
    expect(txMock.subscription.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: "subscription-1", status: SubscriptionStatus.PENDING }),
      data: expect.objectContaining({ razorpayPaymentId: "payment-1" }),
    }));
    expect(txMock.user.update).not.toHaveBeenCalled();
  });
});
