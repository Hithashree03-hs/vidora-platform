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
import { parseSubscriptionPlansResponse } from "../services/subscriptionPlans";
import type { BillingPeriod, SubscriptionPlanView } from "../services/subscriptionPlans";

export interface SubscriptionsPageProps {
  token: string;
  currentPlan: string;
  user: { name: string; email: string };
  onPlanUpdated?: (newPlan: string) => void;
}

function sleep(ms: number) {
  return new Promise<void>((resolve) => window.setTimeout(resolve, ms));
}

export default function SubscriptionsPage({
  token,
  currentPlan,
  user,
  onPlanUpdated,
}: SubscriptionsPageProps) {
  const [plans, setPlans] = useState<SubscriptionPlanView[]>([]);
  const [plansLoading, setPlansLoading] = useState(true);
  const [plansError, setPlansError] = useState("");
  const [plansRevision, setPlansRevision] = useState(0);
  const [billingPeriod, setBillingPeriod] = useState<BillingPeriod>("MONTHLY");
  const [checkoutPlan, setCheckoutPlan] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [subscriptionRefreshKey, setSubscriptionRefreshKey] = useState(0);

  useEffect(() => {
    let active = true;
    setPlans([]);
    setPlansLoading(true);
    setPlansError("");
    void fetch(`${API_BASE_URL}/subscriptions/plans`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then(async (response) => {
        if (!response.ok) throw new Error("Plan request failed");
        const result = parseSubscriptionPlansResponse(await response.json());
        if (!result) throw new Error("Invalid plan response");
        if (active) setPlans(result);
      })
      .catch(() => {
        if (active) setPlansError("Plan and price information is unavailable. Retry before choosing a plan.");
      })
      .finally(() => { if (active) setPlansLoading(false); });

    return () => {
      active = false;
    };
  }, [token, plansRevision]);

  const handleChoosePlan = async (targetPlanId: string) => {
    if (checkoutPlan) return;
    if (targetPlanId === "FREE" && targetPlanId === currentPlan.toUpperCase()) return;
    const selectedPlan = plans.find((plan) => plan.id === targetPlanId);
    if (plansLoading || plansError || !selectedPlan || (targetPlanId !== "FREE" && !selectedPlan.billingOptions.some((option) => option.period === billingPeriod))) {
      setError("Current plan and price information is unavailable. Retry the plan check before continuing.");
      return;
    }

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

      {plansLoading && <p role="status">Loading current plan and price information…</p>}
      {plansError && <p role="alert">{plansError} <button type="button" onClick={() => setPlansRevision((revision) => revision + 1)}>Retry plans</button></p>}

      <label htmlFor="billing-period-select">Billing period</label>
      <select
        id="billing-period-select"
        value={billingPeriod}
        disabled={plansLoading || Boolean(plansError)}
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
        {!plansLoading && !plansError && plans.map((plan) => {
          const option = plan.billingOptions.find((opt) => opt.period === billingPeriod);
          const price = plan.id === "FREE" ? "INR 0" : option ? `INR ${Math.round(option.amountPaise / 100)}` : "Unavailable";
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
                  : `${plan.downloadsPerMonth} downloads/month`}
              </p>

              <button
                type="button"
                className="continue-button"
                onClick={() => void handleChoosePlan(plan.id)}
                disabled={plansLoading || Boolean(plansError) || checkoutPlan !== null || (isCurrent && plan.id === "FREE") || (plan.id !== "FREE" && !option)}
              >
                {isCurrent
                  ? plan.id === "FREE" ? "Current plan" : "Renew plan"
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
