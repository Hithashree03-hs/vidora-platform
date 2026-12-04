# Vidora subscription and Razorpay status

## Current renewal behavior

Vidora currently uses Razorpay Standard Checkout orders for one-time payments. It does not create Razorpay Subscription plans or authorize a recurring-payment mandate. A captured, server-verified payment activates access; renewing the same plan manually extends access from its current expiry. Newly activated subscriptions keep automatic renewal disabled, and the account page tells the user to renew manually by the displayed expiry date.

The server verifies the checkout signature and then checks the provider payment and order for ownership, captured/paid state, INR currency, amount, receipt, and order identifiers before activation. Repeated verification of the same captured payment is idempotent. The backend accepts only Razorpay key IDs beginning with `rzp_test_` and rejects Live key IDs, so live payments are not enabled by the current code.

## Requirements before automatic renewal

Automatic renewal must remain off until all of the following are implemented and verified in Razorpay test mode:

1. Create and maintain Razorpay Subscription plans for each Vidora plan and billing period.
2. Start a subscription checkout that collects explicit customer authorization for the supported recurring-payment mandate.
3. Verify subscription and payment webhook signatures using the configured `RAZORPAY_WEBHOOK_SECRET`, and handle authenticated, charged, failed/halted, cancelled, and duplicate or out-of-order events idempotently.
4. Record the mandate and provider subscription identifiers, renewal attempts, final charge state, next billing date, and cancellation state in Vidora.
5. Send renewal success/failure notices through a safe test email sink, and provide a user action to stop future renewals while preserving paid access through its expiry.
6. Run concurrency, replay, recovery, cancellation, and failed-renewal tests before enabling the feature for customers.

Do not implement recurring charges by reusing a stored payment ID or by setting the `renewalEnabled` database flag alone. Customer authorization and provider-side subscription state are required.

## Webhook recovery configuration

The current payment-recovery endpoint handles signed `payment.captured` events for existing Vidora orders. It returns an unavailable response when `RAZORPAY_WEBHOOK_SECRET` is not configured. Set that value only in the matching local/test environment while configuring the matching test-mode Razorpay webhook; never copy a live webhook secret into local or test settings.

## Email behavior and delivery limits

Verified purchase receipts are sent after activation and can be retried from the user's billing history. Receipt delivery failure does not undo a captured payment or subscription activation. Cancellation and expiry notices are best-effort emails; the account page remains the source for current status and dates. A durable retry queue for failed subscription lifecycle emails is not currently implemented.
