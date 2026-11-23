import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import {
  CHECKOUT_START_TIMEOUT_MS,
  type CheckoutConstructor,
  createRazorpaySubscriptionCheckoutOptions,
  getInvalidTestCheckoutOrderFields,
  getRazorpayCheckoutConfig,
  getCheckoutStartError,
  isValidTestCheckoutOrder,
  loadRazorpayCheckout,
  requestRazorpayTestOrder,
} from "./subscriptionCheckout";

const appSource = readFileSync(new URL("../App.tsx", import.meta.url), "utf8");

describe("subscription checkout start errors", () => {
  it("adds UPI as a Standard Checkout block and retains Razorpay's default methods", () => {
    expect(getRazorpayCheckoutConfig()).toEqual({
      display: {
        blocks: {
          vidora_upi: { name: "UPI", instruments: [{ method: "upi" }] },
        },
        sequence: ["block.vidora_upi"],
        preferences: { show_default_blocks: true },
      },
    });
  });

  it("routes the app subscription checkout through options that include the UPI configuration", () => {
    expect(appSource).toMatch(/new Checkout\(createRazorpaySubscriptionCheckoutOptions\(/);
    const options = createRazorpaySubscriptionCheckoutOptions(
      { keyId: "rzp_test_example", orderId: "order_1", subscriptionId: "sub_1", amount: 19900, currency: "INR" },
      "BRONZE",
      { name: "Learner", email: "learner@example.test" },
      { onPayment: vi.fn(), onDismiss: vi.fn() },
    );
    expect(options.config).toEqual(getRazorpayCheckoutConfig());
  });

  it("uses the saved Test Mode checkout configuration ID when the backend supplies it", () => {
    const options = createRazorpaySubscriptionCheckoutOptions(
      {
        keyId: "rzp_test_example",
        orderId: "order_1",
        subscriptionId: "sub_1",
        amount: 19900,
        currency: "INR",
        checkoutConfigId: "config_U2TRJ7IUTCtAcn",
      },
      "BRONZE",
      { name: "Learner", email: "learner@example.test" },
      { onPayment: vi.fn(), onDismiss: vi.fn() },
    );

    expect(options).not.toHaveProperty("checkout_config_id");
    expect(options.config).toBeUndefined();
  });

  it("does not run payment verification when Checkout is dismissed", () => {
    const onPayment = vi.fn();
    const onDismiss = vi.fn();
    const options = createRazorpaySubscriptionCheckoutOptions(
      { keyId: "rzp_test_example", orderId: "order_1", subscriptionId: "sub_1", amount: 19900, currency: "INR" },
      "BRONZE",
      { name: "Learner", email: "learner@example.test" },
      { onPayment, onDismiss },
    );

    options.modal?.ondismiss?.();

    expect(onDismiss).toHaveBeenCalledOnce();
    expect(onPayment).not.toHaveBeenCalled();
  });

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
    expect(isValidTestCheckoutOrder({ ...order, checkoutConfigId: "config_U2TRJ7IUTCtAcn" })).toBe(true);
    expect(isValidTestCheckoutOrder({ ...order, checkoutConfigId: "not-a-config-id" })).toBe(false);
    expect(isValidTestCheckoutOrder({ ...order, keyId: "rzp_live_example" })).toBe(false);
    expect(isValidTestCheckoutOrder({ ...order, amount: 0 })).toBe(false);
    expect(isValidTestCheckoutOrder({ ...order, currency: "USD" })).toBe(false);
    expect(isValidTestCheckoutOrder({ ...order, orderId: "" })).toBe(false);
    expect(isValidTestCheckoutOrder({ ...order, orderId: "DEMO-123" })).toBe(false);
  });

  it("identifies only invalid response field names when an order cannot open Checkout", async () => {
    const invalidFields = getInvalidTestCheckoutOrderFields({
      keyId: "rzp_test_example",
      orderId: "order_1",
      subscriptionId: "sub_1",
      amount: 19900,
      currency: "USD",
      checkoutConfigId: "not-a-config-id",
    });
    expect(invalidFields).toEqual(["currency", "checkoutConfigId"]);

    const fetcher = vi.fn(async () => new Response(JSON.stringify({
      success: true,
      data: { keyId: "rzp_test_example", orderId: "", subscriptionId: "sub_1", amount: 19900, currency: "INR" },
    }), { status: 201 }));
    await expect(requestRazorpayTestOrder(
      "http://localhost:5000/api/v1/subscriptions/orders",
      "session-token",
      "BRONZE",
      "MONTHLY",
      fetcher as unknown as typeof fetch,
    )).rejects.toThrow("Invalid fields: orderId.");
  });

  it.each([
    ["BRONZE", "MONTHLY", 19900],
    ["SILVER", "MONTHLY", 39900],
    ["GOLD", "MONTHLY", 69900],
    ["BRONZE", "QUARTERLY", 53700],
    ["SILVER", "QUARTERLY", 107700],
    ["GOLD", "QUARTERLY", 188700],
    ["BRONZE", "YEARLY", 191000],
    ["SILVER", "YEARLY", 383000],
    ["GOLD", "YEARLY", 671000],
  ])("requests the server order for %s %s and returns the test Checkout order", async (plan, billingPeriod, amount) => {
    const order = {
      keyId: "rzp_test_example",
      orderId: `order_${plan}`,
      subscriptionId: `subscription_${plan}`,
      amount,
      currency: "INR",
    };
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ success: true, data: order }), { status: 201 }));

    await expect(requestRazorpayTestOrder(
      "http://localhost:5000/api/v1/subscriptions/orders",
      "session-token",
      plan,
      billingPeriod,
      fetcher as unknown as typeof fetch,
    )).resolves.toEqual(order);

    expect(fetcher).toHaveBeenCalledWith(
      "http://localhost:5000/api/v1/subscriptions/orders",
      expect.objectContaining({
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer session-token",
        },
        body: JSON.stringify({ plan, billingPeriod }),
        signal: expect.any(AbortSignal),
      }),
    );
  });

  it("shows the missing test-key response inline without opening Checkout", async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({
      success: false,
      message: "Payment gateway is not configured yet.",
    }), { status: 503 }));

    await expect(requestRazorpayTestOrder(
      "http://localhost:5000/api/v1/subscriptions/orders",
      "session-token",
      "BRONZE",
      "MONTHLY",
      fetcher as unknown as typeof fetch,
    )).rejects.toThrow("Razorpay test checkout is not configured");
  });

  it("turns a stalled order request into a visible retryable error", async () => {
    vi.useFakeTimers();
    try {
      const fetcher = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("Request aborted", "AbortError")), { once: true });
      }));
      const request = requestRazorpayTestOrder(
        "http://localhost:5000/api/v1/subscriptions/orders",
        "session-token",
        "BRONZE",
        "MONTHLY",
        fetcher as typeof fetch,
      );
      const rejection = expect(request).rejects.toThrow("did not respond in time");

      await vi.advanceTimersByTimeAsync(CHECKOUT_START_TIMEOUT_MS);
      await rejection;
      expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits for the Checkout script to define Razorpay before returning it", async () => {
    const script = {
      src: "",
      async: false,
      onload: null as (() => void) | null,
      onerror: null as (() => void) | null,
    };
    const browserWindow = { Razorpay: undefined } as unknown as Window & { Razorpay?: CheckoutConstructor };
    const browserDocument = {
      createElement: vi.fn(() => script as unknown as HTMLScriptElement),
      body: { appendChild: vi.fn() },
    } as unknown as Document;
    const loading = loadRazorpayCheckout(browserWindow, browserDocument);
    const Checkout = class {} as unknown as CheckoutConstructor;
    browserWindow.Razorpay = Checkout;
    script.onload?.();

    await expect(loading).resolves.toBe(Checkout);
    expect(script.src).toBe("https://checkout.razorpay.com/v1/checkout.js");
    expect(script.async).toBe(true);
  });

  it("shows a visible error when the Checkout script fails to load", async () => {
    const script = {
      src: "",
      async: false,
      onload: null as (() => void) | null,
      onerror: null as (() => void) | null,
    };
    const browserWindow = { Razorpay: undefined } as unknown as Window & { Razorpay?: CheckoutConstructor };
    const browserDocument = {
      createElement: vi.fn(() => script as unknown as HTMLScriptElement),
      body: { appendChild: vi.fn() },
    } as unknown as Document;
    const loading = loadRazorpayCheckout(browserWindow, browserDocument);
    script.onerror?.();

    await expect(loading).rejects.toThrow("Could not load Razorpay Checkout");
  });

  it("times out if the Checkout script never finishes loading", async () => {
    vi.useFakeTimers();
    try {
      const script = {
        src: "",
        async: false,
        onload: null as (() => void) | null,
        onerror: null as (() => void) | null,
      };
      const browserWindow = { Razorpay: undefined } as unknown as Window & { Razorpay?: CheckoutConstructor };
      const browserDocument = {
        createElement: vi.fn(() => script as unknown as HTMLScriptElement),
        body: { appendChild: vi.fn() },
      } as unknown as Document;
      const loading = loadRazorpayCheckout(browserWindow, browserDocument);
      const rejection = expect(loading).rejects.toThrow("did not load in time");

      await vi.advanceTimersByTimeAsync(CHECKOUT_START_TIMEOUT_MS);
      await rejection;
    } finally {
      vi.useRealTimers();
    }
  });
});

afterEach(() => {
  vi.useRealTimers();
});
