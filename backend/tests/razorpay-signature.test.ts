import crypto from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { isRazorpayTestKeyId, verifyRazorpayPayment, verifyRazorpayWebhookSignature } from "../src/services/razorpay.service.js";

const paymentSecret = "unit-test-payment-secret";
const webhookSecret = "unit-test-webhook-secret";
const originalPaymentSecret = process.env.RAZORPAY_KEY_SECRET;
const originalWebhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;

afterEach(() => {
  if (originalPaymentSecret === undefined) delete process.env.RAZORPAY_KEY_SECRET;
  else process.env.RAZORPAY_KEY_SECRET = originalPaymentSecret;
  if (originalWebhookSecret === undefined) delete process.env.RAZORPAY_WEBHOOK_SECRET;
  else process.env.RAZORPAY_WEBHOOK_SECRET = originalWebhookSecret;
});

describe("Razorpay signature validation", () => {
  it("accepts only test-mode key IDs for checkout", () => {
    expect(isRazorpayTestKeyId("rzp_test_example")).toBe(true);
    expect(isRazorpayTestKeyId("rzp_live_example")).toBe(false);
    expect(isRazorpayTestKeyId(undefined)).toBe(false);
  });

  it("validates checkout signatures using the configured API secret", () => {
    process.env.RAZORPAY_KEY_SECRET = paymentSecret;
    const signature = crypto.createHmac("sha256", paymentSecret).update("order-1|payment-1").digest("hex");
    expect(verifyRazorpayPayment("order-1", "payment-1", signature)).toBe(true);
    const changedLastDigit = signature.endsWith("0") ? "1" : "0";
    expect(verifyRazorpayPayment("order-1", "payment-1", `${signature.slice(0, -1)}${changedLastDigit}`)).toBe(false);
    expect(verifyRazorpayPayment("order-1", "payment-1", `x${signature.slice(1)}`)).toBe(false);
  });

  it("validates webhook signatures against the exact raw request bytes", () => {
    process.env.RAZORPAY_WEBHOOK_SECRET = webhookSecret;
    const body = Buffer.from('{"event":"payment.captured"}');
    const signature = crypto.createHmac("sha256", webhookSecret).update(body).digest("hex");
    expect(verifyRazorpayWebhookSignature(body, signature)).toBe(true);
    expect(verifyRazorpayWebhookSignature(Buffer.from(`${body.toString()} `), signature)).toBe(false);
    expect(verifyRazorpayWebhookSignature(body, "bad-signature")).toBe(false);
  });
});
