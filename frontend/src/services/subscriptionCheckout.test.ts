import { describe, expect, it } from "vitest";
import { getCheckoutStartError, isValidTestCheckoutOrder } from "./subscriptionCheckout";

describe("subscription checkout start errors", () => {
  it("explains the test-key configuration required for a 503 without implying a payment started", () => {
    const message = getCheckoutStartError(503, "Payment gateway is not configured yet.");
    expect(message).toContain("RAZORPAY_KEY_ID");
    expect(message).toContain("rzp_test_");
    expect(message).toContain("RAZORPAY_KEY_SECRET");
    expect(message).toContain("No payment was started");
  });

  it("shows safe server errors and network failures inline", () => {
    expect(getCheckoutStartError(400, "Choose a valid billing period.")).toContain("Choose a valid billing period.");
    expect(getCheckoutStartError(null, "Failed to fetch")).toContain("Failed to fetch");
    expect(getCheckoutStartError(500)).toContain("Could not create a valid payment order.");
  });

  it("accepts only complete INR orders backed by a Razorpay test key", () => {
    const order = { keyId: "rzp_test_example", orderId: "order_1", subscriptionId: "sub_1", amount: 19900, currency: "INR" };
    expect(isValidTestCheckoutOrder(order)).toBe(true);
    expect(isValidTestCheckoutOrder({ ...order, keyId: "rzp_live_example" })).toBe(false);
    expect(isValidTestCheckoutOrder({ ...order, amount: 0 })).toBe(false);
    expect(isValidTestCheckoutOrder({ ...order, currency: "USD" })).toBe(false);
    expect(isValidTestCheckoutOrder({ ...order, orderId: "" })).toBe(false);
    expect(isValidTestCheckoutOrder({ ...order, orderId: "DEMO-123" })).toBe(false);
  });
});
