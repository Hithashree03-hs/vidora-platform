import crypto from "node:crypto";
import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock, recoverMock, receiptMock } = vi.hoisted(() => ({
  prismaMock: {
    subscription: { findFirstOrThrow: vi.fn() },
    user: { findUnique: vi.fn() },
  },
  recoverMock: vi.fn(),
  receiptMock: vi.fn(),
}));

vi.mock("../src/config/prisma.js", () => ({ default: prismaMock }));
vi.mock("../src/services/email.service.js", () => ({ sendSubscriptionReceipt: receiptMock, sendLoginOtp: vi.fn() }));
vi.mock("../src/services/subscription.service.js", () => ({
  getCurrentSubscription: vi.fn(), getSubscriptionHistory: vi.fn(), getSubscriptionPlans: vi.fn(),
  createSubscriptionOrder: vi.fn(), abandonPendingSubscriptionOrder: vi.fn(), verifySubscriptionPayment: vi.fn(), cancelSubscription: vi.fn(),
  applySubscriptionPlanChange: vi.fn(), getSubscriptionOffer: vi.fn(), recoverSubscriptionPayment: recoverMock,
}));

import { handleRazorpayWebhook } from "../src/controllers/subscription.controller.js";

const secret = "webhook-unit-test-secret";
const payload = JSON.stringify({
  event: "payment.captured",
  payload: { payment: { entity: { id: "payment-1", order_id: "order-1" } } },
});

function signature(body: string) {
  return crypto.createHmac("sha256", secret).update(body).digest("hex");
}

function makeApp() {
  const app = express();
  app.use(express.json({ verify: (req, _res, body) => {
    if (req.url === "/webhook") (req as typeof req & { rawBody?: Buffer }).rawBody = Buffer.from(body);
  } }));
  app.post("/webhook", handleRazorpayWebhook);
  return app;
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.RAZORPAY_WEBHOOK_SECRET = secret;
  prismaMock.subscription.findFirstOrThrow.mockResolvedValue({ userId: "user-1" });
  prismaMock.user.findUnique.mockResolvedValue({ name: "Learner", email: "learner@example.test" });
  recoverMock.mockResolvedValue({ activatedNow: false, invoiceNumber: null, expiresAt: null });
});

describe("Razorpay payment recovery webhook", () => {
  it("rejects requests without a valid raw-body signature", async () => {
    const response = await request(makeApp()).post("/webhook").set("x-razorpay-signature", "bad").send(payload);
    expect(response.status).toBe(401);
    expect(recoverMock).not.toHaveBeenCalled();
  });

  it("uses authenticated captured-payment events to recover through provider verification", async () => {
    const response = await request(makeApp()).post("/webhook")
      .set("x-razorpay-signature", signature(payload))
      .set("Content-Type", "application/json")
      .send(payload);
    expect(response.status).toBe(200);
    expect(recoverMock).toHaveBeenCalledWith("order-1", "payment-1");
  });

  it("keeps duplicate superseded capture webhooks explicitly action-required", async () => {
    recoverMock.mockRejectedValue(new Error("PAYMENT_CAPTURED_ORDER_SUPERSEDED"));
    const app = makeApp();
    for (let delivery = 0; delivery < 2; delivery += 1) {
      const response = await request(app).post("/webhook")
        .set("x-razorpay-signature", signature(payload))
        .set("Content-Type", "application/json")
        .send(payload);
      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({ success: true, acknowledged: true, actionRequired: true });
      expect(response.body.recovered).not.toBe(true);
    }
    expect(recoverMock).toHaveBeenCalledTimes(2);
    expect(receiptMock).not.toHaveBeenCalled();
  });

  it("acknowledges unrelated valid Razorpay events without payment activation", async () => {
    const body = JSON.stringify({ event: "payment.failed", payload: {} });
    const response = await request(makeApp()).post("/webhook")
      .set("x-razorpay-signature", signature(body))
      .set("Content-Type", "application/json")
      .send(body);
    expect(response.status).toBe(200);
    expect(recoverMock).not.toHaveBeenCalled();
  });

  it("sends a receipt only for the request that performs the activation", async () => {
    recoverMock
      .mockResolvedValueOnce({
        activatedNow: true, plan: "BRONZE", billingPeriod: "MONTHLY", amountPaise: 19900,
        currency: "INR", invoiceNumber: "VID-1", orderId: "order-1", paymentId: "payment-1",
        expiresAt: new Date("2026-02-01T00:00:00.000Z"),
      })
      .mockResolvedValueOnce({ activatedNow: false, invoiceNumber: "VID-1", expiresAt: null });
    const app = makeApp();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await request(app).post("/webhook")
        .set("x-razorpay-signature", signature(payload))
        .set("Content-Type", "application/json")
        .send(payload)
        .expect(200);
    }
    expect(receiptMock).toHaveBeenCalledTimes(1);
  });
});
