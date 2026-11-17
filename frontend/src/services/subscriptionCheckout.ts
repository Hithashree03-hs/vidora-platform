export type TestCheckoutOrder = {
  keyId: string;
  orderId: string;
  subscriptionId: string;
  amount: number;
  currency: "INR";
};

export function isValidTestCheckoutOrder(value: unknown): value is TestCheckoutOrder {
  if (!value || typeof value !== "object") return false;
  const order = value as Record<string, unknown>;
  return typeof order.keyId === "string" && order.keyId.startsWith("rzp_test_") &&
    typeof order.orderId === "string" && order.orderId.length > 0 &&
    !order.orderId.startsWith("DEMO-") &&
    typeof order.subscriptionId === "string" && order.subscriptionId.length > 0 &&
    typeof order.amount === "number" && Number.isSafeInteger(order.amount) && order.amount > 0 &&
    order.currency === "INR";
}

export function getCheckoutStartError(status: number | null, message?: string): string {
  if (status === 503) {
    return "Razorpay test checkout is not configured. Set RAZORPAY_KEY_ID to an rzp_test_ key and RAZORPAY_KEY_SECRET in the backend environment, then restart the backend. No payment was started.";
  }
  if (status === null) {
    return `Could not start checkout${message ? `: ${message}` : ". Check that the backend is reachable and retry."} No payment was started.`;
  }
  return `${message?.trim() || "Could not create a valid payment order."} No payment was started.`;
}
