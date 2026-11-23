import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { createOrderMock, prismaMock } = vi.hoisted(() => ({
  createOrderMock: vi.fn(),
  prismaMock: {
    subscription: { findFirst: vi.fn(), findFirstOrThrow: vi.fn() },
    user: { findUnique: vi.fn() },
  },
}));

vi.mock("../src/config/prisma.js", () => ({ default: prismaMock }));
vi.mock("../src/services/email.service.js", () => ({ sendSubscriptionReceipt: vi.fn() }));
vi.mock("../src/services/subscription.service.js", () => ({
  getCurrentSubscription: vi.fn(),
  getSubscriptionHistory: vi.fn(),
  getSubscriptionPlans: vi.fn(),
  createSubscriptionOrder: createOrderMock,
  verifySubscriptionPayment: vi.fn(),
  cancelSubscription: vi.fn(),
  getSubscriptionOffer: vi.fn(),
  recoverSubscriptionPayment: vi.fn(),
  addBillingMonths: vi.fn(),
}));
vi.mock("../src/services/razorpay.service.js", () => ({ verifyRazorpayWebhookSignature: vi.fn() }));
vi.mock("../src/services/billing-document.service.js", () => ({
  getPaidSubscriptionForUser: vi.fn(),
  renderPaymentReceiptHtml: vi.fn(),
}));
vi.mock("../src/services/subscription-access.js", () => ({
  isDemoPaymentsEnabled: vi.fn(),
  isDemoSubscriptionRecord: vi.fn(),
}));

import { createOrder } from "../src/controllers/subscription.controller.js";

function makeApp() {
  const app = express();
  app.use(express.json());
  app.post("/subscriptions/orders", (req, res) => {
    (req as typeof req & { userId?: string }).userId = "user-1";
    return createOrder(req as typeof req & { userId?: string }, res);
  });
  return app;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("Razorpay order creation response", () => {
  it("returns a visible 503 when test credentials are not configured", async () => {
    createOrderMock.mockRejectedValueOnce(new Error("RAZORPAY_NOT_CONFIGURED"));

    const response = await request(makeApp())
      .post("/subscriptions/orders")
      .send({ plan: "BRONZE", billingPeriod: "MONTHLY" });

    expect(response.status).toBe(503);
    expect(response.body).toEqual({
      success: false,
      message: "Payment gateway is not configured yet.",
    });
    expect(createOrderMock).toHaveBeenCalledWith("user-1", "BRONZE", "MONTHLY");
  });

  it.each([
    ["BRONZE", 19900],
    ["SILVER", 39900],
    ["GOLD", 69900],
  ])("returns the backend-created test order for %s without demo fallback", async (plan, amount) => {
    const order = {
      keyId: "rzp_test_example",
      orderId: `order_test_${plan}`,
      subscriptionId: `subscription_${plan}`,
      amount,
      currency: "INR",
    };
    createOrderMock.mockResolvedValueOnce(order);

    const response = await request(makeApp())
      .post("/subscriptions/orders")
      .send({ plan, billingPeriod: "MONTHLY" });

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({ success: true, data: order });
    expect(createOrderMock).toHaveBeenCalledWith("user-1", plan, "MONTHLY");
  });

  it("rejects a non-paid plan before requesting an order", async () => {
    const response = await request(makeApp())
      .post("/subscriptions/orders")
      .send({ plan: "FREE", billingPeriod: "MONTHLY" });

    expect(response.status).toBe(400);
    expect(createOrderMock).not.toHaveBeenCalled();
  });
});
