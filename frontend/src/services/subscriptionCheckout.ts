export type TestCheckoutOrder = {
  keyId: string;
  orderId: string;
  subscriptionId: string;
  amount: number;
  currency: "INR";
  checkoutConfigId?: string;
};

export type CheckoutPayment = {
  razorpay_payment_id: string;
  razorpay_order_id: string;
  razorpay_signature: string;
};

export type CheckoutOptions = {
  key: string;
  amount: number;
  currency: string;
  name: string;
  description: string;
  order_id: string;
  prefill: { name: string; email: string };
  config?: RazorpayCheckoutConfig;
  handler: (payment: CheckoutPayment) => void;
  modal?: { ondismiss?: () => void };
};

export type SubscriptionCheckoutHandlers = {
  onPayment: (payment: CheckoutPayment) => void;
  onDismiss: () => void;
};

export type RazorpayCheckoutConfig = {
  display: {
    blocks: {
      vidora_upi: { name: string; instruments: [{ method: "upi" }] };
    };
    sequence: ["block.vidora_upi"];
    preferences: { show_default_blocks: true };
  };
};

export type CheckoutConstructor = new (options: CheckoutOptions) => {
  open: () => void;
  on: (event: "payment.failed", handler: () => void) => void;
};

export const CHECKOUT_START_TIMEOUT_MS = 15_000;
export const CHECKOUT_ABANDON_TIMEOUT_MS = 10_000;

export type SubscriptionCheckoutLifecycleDeps = {
  abandonOrder: () => Promise<boolean>;
  onError: (message: string) => void;
  onRefresh: () => void;
  onUnlock: () => void;
  onAlert: (message: string) => void;
};

export function createSubscriptionCheckoutLifecycle(deps: SubscriptionCheckoutLifecycleDeps) {
  let modalOpen = false;
  let paymentFailed = false;
  let paymentSubmitted = false;
  let dismissPromise: Promise<void> | null = null;

  return {
    markOpen: () => {
      modalOpen = true;
    },
    isModalOpen: () => modalOpen,
    onPaymentFailed: () => {
      if (!modalOpen || paymentSubmitted || dismissPromise) return;
      paymentFailed = true;
      deps.onError("Payment was not confirmed. No subscription access was granted.");
      deps.onAlert("Payment was not confirmed. No subscription access was granted.");
    },
    onDismiss: (): Promise<void> => {
      if (paymentSubmitted) return Promise.resolve();
      if (dismissPromise) return dismissPromise;
      if (!paymentFailed) {
        deps.onError("");
      }
      dismissPromise = (async () => {
        try {
          const abandoned = await deps.abandonOrder().catch(() => false);
          deps.onRefresh();
          deps.onAlert(
            abandoned
              ? paymentFailed
                ? "Checkout was closed after an unsuccessful payment attempt. Check your subscription status before paying again."
                : "Checkout was closed. Check your subscription status before starting another payment."
              : "Checkout was closed. If a payment attempt is still processing or completed, check your subscription status before paying again.",
          );
        } finally {
          modalOpen = false;
          deps.onUnlock();
        }
      })();
      return dismissPromise;
    },
    beginPaymentVerification: () => {
      paymentSubmitted = true;
      deps.onError("");
    },
    finishPaymentVerification: () => {
      modalOpen = false;
      deps.onUnlock();
    },
  };
}

export function getRazorpayCheckoutConfig(): RazorpayCheckoutConfig {
  return {
    display: {
      blocks: {
        vidora_upi: { name: "UPI", instruments: [{ method: "upi" }] },
      },
      // Keep UPI in its custom block and retain Checkout's default methods.
      sequence: ["block.vidora_upi"],
      preferences: { show_default_blocks: true },
    },
  };
}

export function createRazorpaySubscriptionCheckoutOptions(
  order: TestCheckoutOrder,
  plan: string,
  prefill: { name: string; email: string },
  handlers: SubscriptionCheckoutHandlers,
): CheckoutOptions {
  return {
    key: order.keyId,
    amount: order.amount,
    currency: order.currency,
    name: "Vidora",
    description: `${plan} subscription`,
    order_id: order.orderId,
    prefill,
    // Saved configurations are attached to the Razorpay Order by the backend.
    // `checkout_config_id` is not a Standard Checkout.js option; only send the
    // runtime display config when there is no saved order-level configuration.
    ...(!order.checkoutConfigId ? { config: getRazorpayCheckoutConfig() } : {}),
    handler: handlers.onPayment,
    modal: { ondismiss: handlers.onDismiss },
  };
}

let checkoutScriptPromise: Promise<CheckoutConstructor> | null = null;

export function isValidTestCheckoutOrder(value: unknown): value is TestCheckoutOrder {
  return getInvalidTestCheckoutOrderFields(value).length === 0;
}

export function getInvalidTestCheckoutOrderFields(value: unknown): string[] {
  if (!value || typeof value !== "object") return ["data"];
  const order = value as Record<string, unknown>;
  const invalid: string[] = [];
  if (typeof order.keyId !== "string" || !order.keyId.startsWith("rzp_test_")) invalid.push("keyId");
  if (typeof order.orderId !== "string" || order.orderId.length === 0 || order.orderId.startsWith("DEMO-")) invalid.push("orderId");
  if (typeof order.subscriptionId !== "string" || order.subscriptionId.length === 0) invalid.push("subscriptionId");
  if (typeof order.amount !== "number" || !Number.isSafeInteger(order.amount) || order.amount <= 0) invalid.push("amount");
  if (order.currency !== "INR") invalid.push("currency");
  if (order.checkoutConfigId !== undefined &&
    (typeof order.checkoutConfigId !== "string" || !/^config_[a-z\d]+$/iu.test(order.checkoutConfigId))) {
    invalid.push("checkoutConfigId");
  }
  return invalid;
}

export function getCheckoutStartError(status: number | null, message?: string): string {
  if (status === 503) {
    return "Razorpay test checkout is not configured. Set RAZORPAY_KEY_ID to an rzp_test_ key and RAZORPAY_KEY_SECRET in the backend environment, then restart the backend. No payment was started.";
  }
  if (status === null) {
    return `Could not start checkout${message ? `: ${message}` : ". Check that the backend is reachable and retry."} No payment was started.`;
  }
  const trimmed = message?.trim();
  if (status === 409 && trimmed && /pending|unresolved|awaiting confirmation|already paid|review/iu.test(trimmed)) {
    return trimmed;
  }
  return `${trimmed || "Could not create a valid payment order."} No payment was started.`;
}

export async function abandonRazorpayTestOrder(
  endpointBase: string,
  token: string,
  subscriptionId: string,
  fetcher: typeof fetch = fetch,
): Promise<boolean> {
  if (!subscriptionId) return false;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), CHECKOUT_ABANDON_TIMEOUT_MS);
  try {
    const response = await fetcher(
      `${endpointBase}/${encodeURIComponent(subscriptionId)}/abandon`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
        },
        signal: controller.signal,
      },
    );
    if (!response.ok) return false;
    const result = await response.json().catch(() => null) as { success?: boolean; data?: { abandoned?: boolean } } | null;
    return Boolean(result?.success && result?.data?.abandoned);
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

export async function requestRazorpayTestOrder(
  endpoint: string,
  token: string,
  plan: string,
  billingPeriod: string,
  fetcher: typeof fetch = fetch,
): Promise<TestCheckoutOrder> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), CHECKOUT_START_TIMEOUT_MS);
  let response: Response | undefined;
  let result: { success?: boolean; message?: unknown; data?: unknown };

  try {
    response = await fetcher(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ plan, billingPeriod }),
      signal: controller.signal,
    });
    try {
      result = await response.json() as typeof result;
    } catch {
      throw new Error(getCheckoutStartError(response.status, "The server returned an unreadable payment order response."));
    }
  } catch (cause) {
    if (controller.signal.aborted) {
      throw new Error("The payment server did not respond in time. No payment was started; check the backend and retry.");
    }
    if (response) throw cause;
    throw new Error(getCheckoutStartError(null, cause instanceof Error ? cause.message : undefined));
  } finally {
    clearTimeout(timeout);
  }

  const message = typeof result?.message === "string" ? result.message : undefined;
  if (!response.ok || !result?.success) {
    throw new Error(getCheckoutStartError(response.status, message));
  }
  if (!isValidTestCheckoutOrder(result.data)) {
    const invalidFields = getInvalidTestCheckoutOrderFields(result.data);
    const details = invalidFields.length > 0 ? ` Invalid fields: ${invalidFields.join(", ")}.` : "";
    throw new Error(getCheckoutStartError(response.status, `The payment order response was incomplete.${details}`));
  }

  return result.data;
}

export function loadRazorpayCheckout(
  browserWindow: Window & { Razorpay?: CheckoutConstructor } = window as Window & { Razorpay?: CheckoutConstructor },
  browserDocument: Document = document,
): Promise<CheckoutConstructor> {
  if (browserWindow.Razorpay) return Promise.resolve(browserWindow.Razorpay);
  if (checkoutScriptPromise) return checkoutScriptPromise;

  let timeout: ReturnType<typeof setTimeout> | undefined;
  const pending = new Promise<CheckoutConstructor>((resolve, reject) => {
    const script = browserDocument.createElement("script");
    script.src = "https://checkout.razorpay.com/v1/checkout.js";
    script.async = true;
    script.onload = () => {
      if (browserWindow.Razorpay) resolve(browserWindow.Razorpay);
      else reject(new Error("Razorpay Checkout is unavailable after loading."));
    };
    script.onerror = () => reject(new Error("Could not load Razorpay Checkout. Check your network and retry."));
    timeout = setTimeout(() => reject(new Error("Razorpay Checkout did not load in time. Check your network and retry.")), CHECKOUT_START_TIMEOUT_MS);
    browserDocument.body.appendChild(script);
  });

  checkoutScriptPromise = pending.finally(() => {
    if (timeout !== undefined) clearTimeout(timeout);
    checkoutScriptPromise = null;
  });
  return checkoutScriptPromise;
}
