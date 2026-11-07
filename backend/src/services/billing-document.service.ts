import prisma from "../config/prisma.js";

export async function getPaidSubscriptionForUser(userId: string, subscriptionId: string) {
  return prisma.subscription.findFirst({
    where: {
      id: subscriptionId,
      userId,
      invoiceNumber: { not: null },
      razorpayPaymentId: { not: null },
    },
    select: {
      id: true,
      plan: true,
      billingPeriod: true,
      amountPaise: true,
      currency: true,
      invoiceNumber: true,
      razorpayOrderId: true,
      razorpayPaymentId: true,
      startedAt: true,
      expiresAt: true,
      user: { select: { name: true, email: true } },
    },
  });
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/gu, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;",
  })[character]!);
}

function formatDate(value: Date | null) {
  return value
    ? escapeHtml(value.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "long" }))
    : "Not available";
}

export function renderPaymentReceiptHtml(input: {
  invoiceNumber: string;
  name: string;
  email: string;
  plan: string;
  billingPeriod: string;
  amountPaise: number;
  currency: string;
  orderId: string | null;
  paymentId: string | null;
  startedAt: Date | null;
  expiresAt: Date | null;
}) {
  const amount = new Intl.NumberFormat("en-IN", { style: "currency", currency: input.currency }).format(input.amountPaise / 100);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Vidora receipt ${escapeHtml(input.invoiceNumber)}</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:720px;margin:48px auto;padding:0 20px;color:#172033}h1{margin-bottom:4px}.muted{color:#596579}table{border-collapse:collapse;width:100%;margin:24px 0}th,td{text-align:left;padding:10px;border-bottom:1px solid #ccd3df}@media print{body{margin:0;max-width:none}}</style></head>
<body><main><h1>Vidora payment receipt</h1><p class="muted">Invoice ${escapeHtml(input.invoiceNumber)}</p>
<p><strong>Customer</strong><br>${escapeHtml(input.name)}<br>${escapeHtml(input.email)}</p>
<table><tbody><tr><th>Plan</th><td>${escapeHtml(input.plan)}</td></tr><tr><th>Billing period</th><td>${escapeHtml(input.billingPeriod)}</td></tr>
<tr><th>Amount paid</th><td>${escapeHtml(amount)}</td></tr><tr><th>Payment date</th><td>${formatDate(input.startedAt)}</td></tr>
<tr><th>Access until</th><td>${formatDate(input.expiresAt)}</td></tr><tr><th>Payment reference</th><td>${escapeHtml(input.paymentId ?? "Unavailable")}</td></tr>
<tr><th>Order reference</th><td>${escapeHtml(input.orderId ?? "Unavailable")}</td></tr></tbody></table>
<p class="muted">This receipt reflects the payment details stored by Vidora. Use your browser's Print command to save a copy.</p></main></body></html>`;
}
