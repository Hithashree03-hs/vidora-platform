import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { abandonOrderMock, cancelSubscriptionMock, createOrderMock, lifecycleNotificationMock, prismaMock } = vi.hoisted(() => ({
  abandonOrderMock: vi.fn(),
  cancelSubscriptionMock: vi.fn(),
  createOrderMock: vi.fn(),
  lifecycleNotificationMock: vi.fn(),
  prismaMock: {
    subscription: { findFirst: vi.fn(), findFirstOrThrow: vi.fn() },
    user: { findUnique: vi.fn() },
  },
}));

vi.mock("../src/config/prisma.js", () => ({ default: prismaMock }));
vi.mock("../src/services/email.service.js", () => ({ sendSubscriptionReceipt: vi.fn(), sendSubscriptionLifecycleNotification: lifecycleNotificationMock }));
vi.mock("../src/services/subscription.service.js", () => ({
  getCurrentSubscription: vi.fn(),
  getSubscriptionHistory: vi.fn(),
  getSubscriptionPlans: vi.fn(),
  createSubscriptionOrder: createOrderMock,
  abandonPendingSubscriptionOrder: abandonOrderMock,
  verifySubscriptionPayment: vi.fn(),
  cancelSubscription: cancelSubscriptionMock,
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

import { abandonOrder, cancelMySubscription, createOrder } from "../src/controllers/subscription.controller.js";

function makeApp(userId: string | null = "user-1") {
  const app = express();
  app.use(express.json());
  app.post("/subscriptions/orders", (req, res) => {
    if (userId) (req as typeof req & { userId?: string }).userId = userId;
    return createOrder(req as typeof req & { userId?: string }, res);
  });
  app.post("/subscriptions/orders/:subscriptionId/abandon", (req, res) => {
    if (userId) (req as typeof req & { userId?: string }).userId = userId;
    return abandonOrder(req as typeof req & { userId?: string }, res);
  });
  app.post("/subscriptions/cancel", (req, res) => {
    if (userId) (req as typeof req & { userId?: string }).userId = userId;
    return cancelMySubscription(req as typeof req & { userId?: string }, res);
  });
  return app;
}

beforeEach(() => {
  vi.clearAllMocks();
  lifecycleNotificationMock.mockResolvedValue({ sent: true });
});

describe("Razorpay order creation response", () => {
  it("confirms cancellation and emails the remaining paid access date without changing the API result", async () => {
    const expiresAt = new Date("2027-01-03T00:00:00.000Z");
    cancelSubscriptionMock.mockResolvedValueOnce({ plan: "BRONZE", status: "CANCELLED", expiresAt });
    prismaMock.user.findUnique.mockResolvedValueOnce({ name: "Learner", email: "learner@example.test" });

    const response = await request(makeApp()).post("/subscriptions/cancel").expect(200);

    expect(response.body).toMatchObject({ success: true, data: { plan: "BRONZE", status: "CANCELLED" } });
    expect(lifecycleNotificationMock).toHaveBeenCalledWith({
      name: "Learner", email: "learner@example.test", plan: "BRONZE", event: "CANCELLED", expiresAt,
    });
  });

  it("keeps a completed cancellation when lifecycle email delivery fails", async () => {
    cancelSubscriptionMock.mockResolvedValueOnce({ plan: "SILVER", status: "CANCELLED", expiresAt: new Date("2027-02-01T00:00:00.000Z") });
    prismaMock.user.findUnique.mockResolvedValueOnce({ name: "Learner", email: "learner@example.test" });
    lifecycleNotificationMock.mockRejectedValueOnce(new Error("mock delivery failure"));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    const response = await request(makeApp()).post("/subscriptions/cancel").expect(200);

    expect(response.body).toMatchObject({ success: true, data: { plan: "SILVER", status: "CANCELLED" } });
    expect(error).toHaveBeenCalledWith("Subscription status email failed.");
  });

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

  it("abandons a cancelled unpaid subscription order and validates the ID", async () => {
    abandonOrderMock.mockResolvedValueOnce({ abandoned: true, status: "FAILED" });

    const response = await request(makeApp())
      .post("/subscriptions/orders/sub-pending-1/abandon");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      success: true,
      data: { abandoned: true, status: "FAILED" },
    });
    expect(abandonOrderMock).toHaveBeenCalledWith("user-1", "sub-pending-1");
  });

  it("rejects unauthenticated or invalid abandon requests and handles cross-user or duplicate calls safely", async () => {
    const unauth = await request(makeApp(null))
      .post("/subscriptions/orders/sub-pending-1/abandon");
    expect(unauth.status).toBe(401);
    expect(abandonOrderMock).not.toHaveBeenCalled();

    const invalid = await request(makeApp())
      .post("/subscriptions/orders/invalid%20id!/abandon");
    expect(invalid.status).toBe(400);
    expect(abandonOrderMock).not.toHaveBeenCalled();

    abandonOrderMock.mockResolvedValueOnce({ abandoned: false, status: null });
    const otherUser = await request(makeApp())
      .post("/subscriptions/orders/other-users-sub/abandon");
    expect(otherUser.status).toBe(200);
    expect(otherUser.body).toEqual({ success: true, data: { abandoned: false, status: null } });

    abandonOrderMock.mockResolvedValueOnce({ abandoned: false, status: "FAILED" });
    const duplicate = await request(makeApp())
      .post("/subscriptions/orders/sub-pending-1/abandon");
    expect(duplicate.status).toBe(200);
    expect(duplicate.body).toEqual({ success: true, data: { abandoned: false, status: "FAILED" } });
  });

  it("returns 409 confirmation-pending messaging on createOrder and cancelMySubscription", async () => {
    createOrderMock.mockRejectedValueOnce(new Error("PAYMENT_CONFIRMATION_PENDING"));
    const orderRes = await request(makeApp())
      .post("/subscriptions/orders")
      .send({ plan: "SILVER", billingPeriod: "MONTHLY" });
    expect(orderRes.status).toBe(409);
    expect(orderRes.body.message).toContain("already paid");

    cancelSubscriptionMock.mockRejectedValueOnce(new Error("PAYMENT_CONFIRMATION_PENDING"));
    const cancelRes = await request(makeApp()).post("/subscriptions/cancel");
    expect(cancelRes.status).toBe(409);
    expect(cancelRes.body.message).toContain("already paid");
  });
});
