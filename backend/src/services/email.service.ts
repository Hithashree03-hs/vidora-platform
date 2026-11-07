export async function sendSubscriptionReceipt(input: {
  email: string;
  name: string;
  plan: string;
  billingPeriod: string;
  amountPaise: number;
  currency: string;
  invoiceNumber: string;
  orderId: string;
  paymentId: string;
  expiresAt: Date;
}) {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM;
  if (!apiKey || !from) return { sent: false, reason: "EMAIL_NOT_CONFIGURED" } as const;
  const amount = new Intl.NumberFormat("en-IN", { style: "currency", currency: input.currency }).format(input.amountPaise / 100);
  const date = input.expiresAt.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "long" });
  const text = [
    `Hello ${input.name},`,
    `Your Vidora ${input.plan} subscription is active.`,
    `Billing period: ${input.billingPeriod}`,
    `Amount: ${amount}`,
    `Invoice: ${input.invoiceNumber}`,
    `Razorpay order: ${input.orderId}`,
    `Razorpay payment: ${input.paymentId}`,
    `Access expires: ${date}`,
    `Support: ${process.env.SUPPORT_EMAIL ?? from}`,
  ].join("\n");
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from, to: [input.email], subject: `Vidora ${input.plan} receipt ${input.invoiceNumber}`, text }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`Receipt email provider returned ${response.status}`);
  return { sent: true } as const;
}

export async function sendLoginOtp(email: string, name: string, code: string) {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM;
  if (!apiKey || !from) throw new Error("OTP_EMAIL_NOT_CONFIGURED");
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from,
      to: [email],
      subject: "Your Vidora sign-in verification code",
      text: `Hello ${name}, your Vidora verification code is ${code}. It expires in 10 minutes. If you did not request this, secure your account immediately.`,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    const details = await response.text();
    console.error("Resend OTP error:", response.status, details);
    throw new Error(`OTP email provider returned ${response.status}`);
  }
}
