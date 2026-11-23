import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { orderCreateMock } = vi.hoisted(() => ({ orderCreateMock: vi.fn() }));

vi.mock("razorpay", () => ({
  default: class RazorpayMock {
    orders = { create: orderCreateMock };
  },
}));

import { createRazorpayOrder } from "../src/services/razorpay.service.js";

const originalKeyId = process.env.RAZORPAY_KEY_ID;
const originalKeySecret = process.env.RAZORPAY_KEY_SECRET;

beforeEach(() => {
  process.env.RAZORPAY_KEY_ID = "rzp_test_unit_test_key";
  process.env.RAZORPAY_KEY_SECRET = "unit-test-secret";
  orderCreateMock.mockReset().mockResolvedValue({ id: "order_test_1" });
});

afterEach(() => {
  if (originalKeyId === undefined) delete process.env.RAZORPAY_KEY_ID;
  else process.env.RAZORPAY_KEY_ID = originalKeyId;
  if (originalKeySecret === undefined) delete process.env.RAZORPAY_KEY_SECRET;
  else process.env.RAZORPAY_KEY_SECRET = originalKeySecret;
});

describe("Razorpay order configuration", () => {
  it("includes the saved checkout configuration ID when configured", async () => {
    await createRazorpayOrder(19900, "subscription-1", "config_U2TRJ7IUTCtAcn");

    expect(orderCreateMock).toHaveBeenCalledWith({
      amount: 19900,
      currency: "INR",
      receipt: "subscription-1",
      checkout_config_id: "config_U2TRJ7IUTCtAcn",
    });
  });

  it("creates a standard order without a configuration ID when it is unset", async () => {
    await createRazorpayOrder(19900, "subscription-1");

    expect(orderCreateMock).toHaveBeenCalledWith({
      amount: 19900,
      currency: "INR",
      receipt: "subscription-1",
    });
  });
});
