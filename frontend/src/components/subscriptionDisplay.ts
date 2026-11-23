export function getBillingRecordDisplayStatus(
  status: string,
  expiresAt: string | null,
  now = Date.now(),
): string {
  if ((status === "ACTIVE" || status === "CANCELLED") && expiresAt) {
    const expiry = Date.parse(expiresAt);
    if (Number.isFinite(expiry) && expiry <= now) return "EXPIRED";
  }
  return status;
}

export function isDemoBillingRecord(
  invoiceNumber: string | null,
  razorpayOrderId: string | null,
  razorpayPaymentId: string | null,
): boolean {
  return invoiceNumber?.startsWith("DEMO-") === true && !razorpayOrderId && !razorpayPaymentId;
}
