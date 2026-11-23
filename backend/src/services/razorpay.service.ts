
import Razorpay from "razorpay";
import crypto from "node:crypto";

function getRazorpayClient(): Razorpay {
  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;

  if (
    !keyId ||
    !isRazorpayTestKeyId(keyId) ||
    !keySecret ||
    keySecret.length < 1
  ) {
    throw new Error("RAZORPAY_NOT_CONFIGURED");
  }

  return new Razorpay({ key_id: keyId, key_secret: keySecret });
}

export function isRazorpayTestKeyId(keyId: string | undefined): boolean {
  return Boolean(keyId?.startsWith("rzp_test_"));
}

export async function createRazorpayOrder(
  amountPaise: number,
  receipt: string,
  checkoutConfigId?: string,
) {
  const razorpay = getRazorpayClient();

  const orderPayload = {
    amount: amountPaise,
    currency: "INR",
    receipt,
    ...(checkoutConfigId ? { checkout_config_id: checkoutConfigId } : {}),
  };

  return razorpay.orders.create(orderPayload);
}

export function verifyRazorpayPayment(
  orderId: string,
  paymentId: string,
  signature: string,
): boolean {
  const secret = process.env.RAZORPAY_KEY_SECRET;

  if (!secret || !orderId || !paymentId || !/^[\da-f]{64}$/iu.test(signature)) {
    return false;
  }

  const expected = crypto
    .createHmac("sha256", secret)
    .update(`${orderId}|${paymentId}`)
    .digest();

  let received: Buffer;

  try {
    received = Buffer.from(signature, "hex");
  } catch {
    return false;
  }

  return (
    received.length === expected.length &&
    crypto.timingSafeEqual(received, expected)
  );
}

export function verifyRazorpayWebhookSignature(
  body: Buffer,
  signature: string,
): boolean {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
  if (!secret || !signature || !/^[\da-f]{64}$/iu.test(signature)) return false;

  const expected = crypto.createHmac("sha256", secret).update(body).digest();
  const received = Buffer.from(signature, "hex");
  return received.length === expected.length && crypto.timingSafeEqual(received, expected);
}


export async function fetchRazorpayPayment(paymentId: string) {
  const razorpay = getRazorpayClient();
  return razorpay.payments.fetch(paymentId);
}

export async function fetchRazorpayOrder(orderId: string) {
  const razorpay = getRazorpayClient();
  return razorpay.orders.fetch(orderId);
}
