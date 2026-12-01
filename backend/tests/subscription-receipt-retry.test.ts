import express from "express";
import type { Request } from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { paidMock, renderMock, receiptMock } = vi.hoisted(() => ({
  paidMock: vi.fn(),
  renderMock: vi.fn(),
  receiptMock: vi.fn(),
}));
vi.mock("../src/config/prisma.js", () => ({ default: { user: { findUnique: vi.fn() } } }));
vi.mock("../src/services/email.service.js", () => ({ sendSubscriptionReceipt: receiptMock }));
vi.mock("../src/services/billing-document.service.js", () => ({
  getPaidSubscriptionForUser: paidMock,
  renderPaymentReceiptHtml: renderMock,
}));
vi.mock("../src/services/subscription.service.js", () => ({
  getCurrentSubscription: vi.fn(), getSubscriptionHistory: vi.fn(), getSubscriptionPlans: vi.fn(),
  createSubscriptionOrder: vi.fn(), abandonPendingSubscriptionOrder: vi.fn(), verifySubscriptionPayment: vi.fn(), cancelSubscription: vi.fn(),
  applySubscriptionPlanChange: vi.fn(), getSubscriptionOffer: vi.fn(), recoverSubscriptionPayment: vi.fn(),
  addBillingMonths: vi.fn(),
}));
vi.mock("../src/services/razorpay.service.js", () => ({ verifyRazorpayWebhookSignature: vi.fn() }));

import { downloadMySubscriptionInvoice, retryMySubscriptionReceipt } from "../src/controllers/subscription.controller.js";

const paidSubscription = {
  plan: "BRONZE", billingPeriod: "MONTHLY", amountPaise: 19900, currency: "INR",
  invoiceNumber: "VID-1", razorpayOrderId: "order-1", razorpayPaymentId: "payment-1",
  startedAt: new Date("2026-10-20T00:00:00.000Z"), expiresAt: new Date("2026-11-20T00:00:00.000Z"),
  user: { name: "Learner", email: "learner@example.test" },
};

function makeApp() {
  const app = express();
  app.use((req, _res, next) => { (req as Request & { userId: string }).userId = "user-1"; next(); });
  app.get("/:subscriptionId/invoice", downloadMySubscriptionInvoice);
  app.post("/:subscriptionId/receipt", retryMySubscriptionReceipt);
  return app;
}

describe("subscription receipt recovery", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    paidMock.mockResolvedValue(paidSubscription);
    receiptMock.mockResolvedValue({ sent: true });
    renderMock.mockReturnValue("<!doctype html><title>Receipt</title>");
  });

  it("retries email delivery only for the authenticated user's paid receipt", async () => {
    await request(makeApp()).post("/subscription-1/receipt").expect(200)
      .expect(({ body }) => expect(body).toMatchObject({ success: true }));
    expect(paidMock).toHaveBeenCalledWith("user-1", "subscription-1");
    expect(receiptMock).toHaveBeenCalledWith(expect.objectContaining({
      invoiceNumber: "VID-1", paymentId: "payment-1", email: "learner@example.test",
    }));
  });

  it("returns configuration guidance and a retryable server response when email is unavailable", async () => {
    receiptMock.mockResolvedValue({ sent: false, reason: "EMAIL_NOT_CONFIGURED" });
    const response = await request(makeApp()).post("/subscription-1/receipt");
    expect(response.status).toBe(503);
    expect(response.body.message).toContain("active email provider");
  });

  it("does not email when no owner-scoped paid record exists", async () => {
    paidMock.mockResolvedValue(null);
    const response = await request(makeApp()).post("/subscription-1/receipt");
    expect(response.status).toBe(404);
    expect(receiptMock).not.toHaveBeenCalled();
  });

  it("returns a no-store printable invoice document for the paid record", async () => {
    const response = await request(makeApp()).get("/subscription-1/invoice").expect(200);
    expect(response.headers["cache-control"]).toBe("private, no-store");
    expect(response.headers["content-disposition"]).toContain("VID-1.html");
    expect(renderMock).toHaveBeenCalledWith(expect.objectContaining({ invoiceNumber: "VID-1", paymentId: "payment-1" }));
  });
});
