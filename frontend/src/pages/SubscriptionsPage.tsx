import { useEffect, useState } from "react";
import SubscriptionHistory from "../components/SubscriptionHistory";
import {
  abandonRazorpayTestOrder,
  createRazorpaySubscriptionCheckoutOptions,
  createSubscriptionCheckoutLifecycle,
  loadRazorpayCheckout,
  requestRazorpayTestOrder,
} from "../services/subscriptionCheckout";
import { API_BASE_URL, apiFetch } from "../services/api";

export type BillingPeriod = "MONTHLY" | "QUARTERLY" | "YEARLY";

export type SubscriptionPlanView = {
  id: string;
  name: string;
  amountPaise: number;
  downloadsPerDay: number | null;
  downloadsPerMonth?: number | null;
  dailyWatchMinutes?: number | null;
  maxStreamingQuality?: "480p" | "720p" | "1080p";
  priorityContent?: boolean;
  adFree?: boolean;
  billingOptions: Array<{ period: string; amountPaise: number; months: number }>;
};

export interface SubscriptionsPageProps {
  token: string;
  currentPlan: string;
  user: { name: string; email: string };
  onPlanUpdated?: (newPlan: string) => void;
}

export const defaultPlans: SubscriptionPlanView[] = [
  {
    id: "FREE",
    name: "Free",
    amountPaise: 0,
    downloadsPerDay: 1,
    downloadsPerMonth: 30,
    dailyWatchMinutes: 120,
    maxStreamingQuality: "480p",
    priorityContent: false,
    adFree: true,
    billingOptions: [
      { period: "MONTHLY", amountPaise: 0, months: 1 },
      { period: "QUARTERLY", amountPaise: 0, months: 3 },
      { period: "YEARLY", amountPaise: 0, months: 12 },
    ],
  },
  {
    id: "BRONZE",
    name: "Bronze",
    amountPaise: 19900,
    downloadsPerDay: 5,
    downloadsPerMonth: 150,
    dailyWatchMinutes: 240,
    maxStreamingQuality: "720p",
    priorityContent: true,
    adFree: true,
    billingOptions: [
      { period: "MONTHLY", amountPaise: 19900, months: 1 },
      { period: "QUARTERLY", amountPaise: 53700, months: 3 },
      { period: "YEARLY", amountPaise: 191000, months: 12 },
    ],
  },
  {
    id: "SILVER",
    name: "Silver",
    amountPaise: 39900,
    downloadsPerDay: 15,
    downloadsPerMonth: 450,
    dailyWatchMinutes: 480,
    maxStreamingQuality: "1080p",
    priorityContent: true,
    adFree: true,
    billingOptions: [
      { period: "MONTHLY", amountPaise: 39900, months: 1 },
      { period: "QUARTERLY", amountPaise: 107700, months: 3 },
      { period: "YEARLY", amountPaise: 383000, months: 12 },
    ],
  },
  {
    id: "GOLD",
    name: "Gold",
    amountPaise: 69900,
    downloadsPerDay: null,
    downloadsPerMonth: null,
    dailyWatchMinutes: null,
    maxStreamingQuality: "1080p",
    priorityContent: true,
    adFree: true,
    billingOptions: [
      { period: "MONTHLY", amountPaise: 69900, months: 1 },
      { period: "QUARTERLY", amountPaise: 188700, months: 3 },
      { period: "YEARLY", amountPaise: 671000, months: 12 },
    ],
  },
];

function sleep(ms: number) {
  return new Promise<void>((resolve) => window.setTimeout(resolve, ms));
}

export default function SubscriptionsPage({
  token,
  currentPlan,
  user,
  onPlanUpdated,
}: SubscriptionsPageProps) {
  const [plans, setPlans] = useState<SubscriptionPlanView[]>(defaultPlans);
  const [billingPeriod, setBillingPeriod] = useState<BillingPeriod>("MONTHLY");
  const [checkoutPlan, setCheckoutPlan] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [subscriptionRefreshKey, setSubscriptionRefreshKey] = useState(0);

  useEffect(() => {
    let active = true;
    void fetch(`${API_BASE_URL}/subscriptions/plans`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((r) => r.json())
      .then((result: { success?: boolean; data?: SubscriptionPlanView[] }) => {
        if (active && result.success && Array.isArray(result.data)) {
          setPlans(result.data);
        }
      })
      .catch(() => {
        // Silently fall back to hardcoded default pricing
      });

    return () => {
      active = false;
    };
  }, [token]);

  const handleChoosePlan = async (targetPlanId: string) => {
    if (checkoutPlan) return;
    if (targetPlanId === currentPlan.toUpperCase()) return;

    setCheckoutPlan(targetPlanId);
    setError("");
    setNotice("");
    let lifecycle: ReturnType<typeof createSubscriptionCheckoutLifecycle> | null = null;

    try {
      // Switching to Free = cancel existing paid subscription
      if (targetPlanId === "FREE") {
        if (!window.confirm("Switch to the Free plan? Your paid access remains active until the billing period ends.")) {
          return;
        }
        try {
          await apiFetch("/subscriptions/cancel", token, { method: "POST" });
          setNotice("Your paid access remains available until the current billing period ends.");
          setSubscriptionRefreshKey((k) => k + 1);
        } catch {
          setError("Could not cancel subscription. Please try again.");
        }
        return;
      }

      // Create a Razorpay order on the backend
      const orderData = await requestRazorpayTestOrder(
        `${API_BASE_URL}/subscriptions/orders`,
        token,
        targetPlanId,
        billingPeriod,
      );

      // Load Razorpay checkout script and open the payment modal
      const Checkout = await loadRazorpayCheckout();
      const checkoutLifecycle = createSubscriptionCheckoutLifecycle({
        abandonOrder: () => abandonRazorpayTestOrder(`${API_BASE_URL}/subscriptions/orders`, token, orderData.subscriptionId),
        onError: setError,
        onRefresh: () => setSubscriptionRefreshKey((k) => k + 1),
        onUnlock: () => setCheckoutPlan(null),
        onAlert: (message) => window.alert(message),
      });
      lifecycle = checkoutLifecycle;

      const checkout = new Checkout(createRazorpaySubscriptionCheckoutOptions(
        orderData,
        targetPlanId,
        user,
        {
          onDismiss: () => {
            void checkoutLifecycle.onDismiss();
          },
          onPayment: (payment) => {
            checkoutLifecycle.beginPaymentVerification();
            void (async () => {
              let verified: { data: { plan: string } } | null = null;
              for (let attempt = 0; attempt < 3 && !verified; attempt += 1) {
                try {
                  const verifyResp = await fetch(`${API_BASE_URL}/subscriptions/verify`, {
                    method: "POST",
                    headers: {
                      "Content-Type": "application/json",
                      Authorization: `Bearer ${token}`,
                    },
                    body: JSON.stringify({
                      subscriptionId: orderData.subscriptionId,
                      orderId: payment.razorpay_order_id,
                      paymentId: payment.razorpay_payment_id,
                      signature: payment.razorpay_signature,
                    }),
                  });
                  const verifyResult = await verifyResp.json() as {
                    success?: boolean;
                    message?: string;
                    data?: { plan: string };
                  };
                  if (verifyResp.ok && verifyResult.success && verifyResult.data) {
                    verified = verifyResult as { data: { plan: string } };
                  } else if (verifyResp.status >= 500 && attempt < 2) {
                    await sleep(400 * (attempt + 1));
                  } else {
                    window.alert(verifyResult.message || "Payment verification failed. Contact support if your account was charged.");
                    return;
                  }
                } catch {
                  if (attempt < 2) await sleep(400 * (attempt + 1));
                }
              }
              if (!verified) {
                window.alert("Payment confirmation is pending. Do not pay again — contact support with your order ID.");
                return;
              }
              const activatedPlan = verified.data.plan.toUpperCase();
              setNotice(`✓ ${activatedPlan} plan activated!`);
              setSubscriptionRefreshKey((k) => k + 1);
              onPlanUpdated?.(activatedPlan);
            })()
              .catch(() => {
                window.alert("Payment confirmation is pending. Do not pay again.");
              })
              .finally(() => {
                checkoutLifecycle.finishPaymentVerification();
              });
          },
        },
      ));

      checkout.on("payment.failed", () => {
        checkoutLifecycle.onPaymentFailed();
      });

      checkout.open();
      checkoutLifecycle.markOpen();

    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not start checkout. Check that the backend is reachable.");
    } finally {
      if (!lifecycle?.isModalOpen()) setCheckoutPlan(null);
    }
  };

  return (
    <section className="subpage subscriptions-page">
      <div className="eyebrow">
        <span className="live-dot" /> VIDORA WORKSPACE
      </div>
      <h1>Choose your plan</h1>
      <p className="muted">
        Compare plans and choose a subscription that fits your learning.
      </p>

      {error && <p role="alert" className="checkout-error">{error}</p>}
      {notice && <p role="status" className="call-notice">{notice}</p>}
      {checkoutPlan && <p role="status">Preparing secure checkout for your {checkoutPlan} plan.</p>}

      <p className="current-plan" aria-live="polite">
        Current plan: <strong>{currentPlan.toUpperCase()}</strong>
      </p>

      <label htmlFor="billing-period-select">Billing period</label>
      <select
        id="billing-period-select"
        value={billingPeriod}
        onChange={(e) => {
          setBillingPeriod(e.target.value as BillingPeriod);
          setError("");
        }}
      >
        <option value="MONTHLY">Monthly</option>
        <option value="QUARTERLY">Quarterly · save 10%</option>
        <option value="YEARLY">Yearly · save 20%</option>
      </select>

      <div className="plans-grid">
        {plans.map((plan) => {
          const option = plan.billingOptions.find((opt) => opt.period === billingPeriod);
          const price = plan.id === "FREE" ? "INR 0" : `INR ${Math.round((option?.amountPaise ?? 0) / 100)}`;
          const isCurrent = plan.id === currentPlan.toUpperCase();

          return (
            <article className="plan-card" key={plan.id}>
              <span className="plan-spark">✦</span>
              <h2>{plan.name}</h2>
              <h3>
                {price}
                <small> / {billingPeriod.toLowerCase()}</small>
              </h3>
              <p>
                {plan.downloadsPerDay === null
                  ? "Unlimited downloads"
                  : `${plan.downloadsPerDay} downloads/day`}
              </p>
              <p>
                {plan.downloadsPerMonth === null
                  ? "Unlimited downloads each month"
                  : `${plan.downloadsPerMonth ?? (plan.downloadsPerDay === null ? "Unlimited" : plan.downloadsPerDay * 30)} downloads/month`}
              </p>

              <button
                type="button"
                className="continue-button"
                onClick={() => void handleChoosePlan(plan.id)}
                disabled={checkoutPlan !== null || isCurrent}
              >
                {isCurrent
                  ? "Current plan"
                  : plan.id === "FREE"
                    ? checkoutPlan === "FREE" ? "Switching..." : "Switch to Free at expiry"
                    : checkoutPlan === plan.id
                      ? "Preparing checkout…"
                      : "Choose Plan"}
              </button>
            </article>
          );
        })}
      </div>

      <SubscriptionHistory key={subscriptionRefreshKey} token={token} />
    </section>
  );
}
