import nodemailer from "nodemailer";

export type OtpEmailDeliveryErrorCode =
  | "OTP_EMAIL_NOT_CONFIGURED"
  | "OTP_EMAIL_PROVIDER_INVALID"
  | "OTP_SMTP_CONFIGURATION_INVALID"
  | "OTP_SMTP_AUTH_FAILED"
  | "OTP_SMTP_CONNECTION_FAILED"
  | "OTP_RECIPIENT_REJECTED"
  | "OTP_DELIVERY_FAILED";

export class OtpEmailDeliveryError extends Error {
  constructor(
    public readonly code: OtpEmailDeliveryErrorCode,
    public readonly providerStatus?: number,
  ) {
    super(code);
    this.name = "OtpEmailDeliveryError";
  }
}

interface EmailMessage {
  to: string;
  subject: string;
  text: string;
}

function getEmailProvider(): "smtp" | "resend" | "apps_script" {
  const provider = (process.env.EMAIL_PROVIDER ?? "resend").trim().toLowerCase();
  if (provider === "smtp" || provider === "resend" || provider === "apps_script") return provider;
  throw new OtpEmailDeliveryError("OTP_EMAIL_PROVIDER_INVALID");
}

function getSmtpConfiguration() {
  const host = process.env.SMTP_HOST?.trim();
  const user = process.env.SMTP_USER?.trim();
  const pass = process.env.SMTP_PASS;
  const port = Number(process.env.SMTP_PORT ?? "465");
  const secureValue = process.env.SMTP_SECURE?.trim().toLowerCase();

  if (!host || !user || !pass) throw new OtpEmailDeliveryError("OTP_EMAIL_NOT_CONFIGURED");
  if (!Number.isInteger(port) || (port !== 465 && port !== 587)) {
    throw new OtpEmailDeliveryError("OTP_SMTP_CONFIGURATION_INVALID");
  }

  let secure: boolean;
  if (secureValue === undefined || secureValue === "") secure = port === 465;
  else if (secureValue === "true") secure = true;
  else if (secureValue === "false") secure = false;
  else throw new OtpEmailDeliveryError("OTP_SMTP_CONFIGURATION_INVALID");

  if ((port === 465 && !secure) || (port === 587 && secure)) {
    throw new OtpEmailDeliveryError("OTP_SMTP_CONFIGURATION_INVALID");
  }

  return { host, port, secure, user, pass };
}

function classifySmtpFailure(error: unknown): OtpEmailDeliveryErrorCode {
  if (!error || typeof error !== "object") return "OTP_DELIVERY_FAILED";
  const failure = error as { code?: unknown; responseCode?: unknown; command?: unknown };
  const code = typeof failure.code === "string" ? failure.code.toUpperCase() : "";
  const command = typeof failure.command === "string" ? failure.command.toUpperCase() : "";
  const responseCode = typeof failure.responseCode === "number" ? failure.responseCode : 0;

  if (code === "EAUTH" || responseCode === 534 || responseCode === 535) return "OTP_SMTP_AUTH_FAILED";
  if (code === "EENVELOPE" || command.includes("RCPT") || [550, 551, 553, 554].includes(responseCode)) {
    return "OTP_RECIPIENT_REJECTED";
  }
  if (["ECONNECTION", "ECONNREFUSED", "ETIMEDOUT", "ESOCKET", "ENOTFOUND", "EHOSTUNREACH", "EPIPE"].includes(code)) {
    return "OTP_SMTP_CONNECTION_FAILED";
  }
  return "OTP_DELIVERY_FAILED";
}

async function deliverEmail(message: EmailMessage): Promise<void> {
  const provider = getEmailProvider();

  if (provider === "apps_script") {
    const url = process.env.GOOGLE_APPS_SCRIPT_URL?.trim();
    const secret = process.env.GOOGLE_APPS_SCRIPT_SECRET;
    if (!url || !secret) throw new OtpEmailDeliveryError("OTP_EMAIL_NOT_CONFIGURED");

    let response: Response;
    try {
      response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          secret,
          to: message.to,
          subject: message.subject,
          body: message.text,
        }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new OtpEmailDeliveryError("OTP_DELIVERY_FAILED");
    }

    if (!response.ok) throw new OtpEmailDeliveryError("OTP_DELIVERY_FAILED", response.status);

    let result: unknown;
    try {
      result = await response.json();
    } catch {
      throw new OtpEmailDeliveryError("OTP_DELIVERY_FAILED", response.status);
    }
    if (!result || typeof result !== "object" || !("success" in result) || result.success !== true) {
      throw new OtpEmailDeliveryError("OTP_DELIVERY_FAILED", response.status);
    }
    return;
  }

  const from = process.env.EMAIL_FROM?.trim();
  if (!from) throw new OtpEmailDeliveryError("OTP_EMAIL_NOT_CONFIGURED");

  if (provider === "resend") {
    const apiKey = process.env.RESEND_API_KEY;
    if (!apiKey) throw new OtpEmailDeliveryError("OTP_EMAIL_NOT_CONFIGURED");
    let response: Response;
    try {
      response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ from, to: [message.to], subject: message.subject, text: message.text }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new OtpEmailDeliveryError("OTP_DELIVERY_FAILED");
    }
    if (!response.ok) {
      if (response.status === 403) throw new OtpEmailDeliveryError("OTP_RECIPIENT_REJECTED", response.status);
      throw new OtpEmailDeliveryError("OTP_DELIVERY_FAILED", response.status);
    }
    return;
  }

  const smtp = getSmtpConfiguration();
  try {
    const transporter = nodemailer.createTransport({
      host: smtp.host,
      port: smtp.port,
      secure: smtp.secure,
      requireTLS: !smtp.secure,
      auth: { user: smtp.user, pass: smtp.pass },
      tls: { minVersion: "TLSv1.2" },
    });
    await transporter.sendMail({ from, to: message.to, subject: message.subject, text: message.text });
  } catch (error) {
    if (error instanceof OtpEmailDeliveryError) throw error;
    throw new OtpEmailDeliveryError(classifySmtpFailure(error));
  }
}

function isEmailDeliveryConfigured(): boolean {
  const provider = getEmailProvider();
  if (provider === "apps_script") {
    return Boolean(process.env.GOOGLE_APPS_SCRIPT_URL?.trim() && process.env.GOOGLE_APPS_SCRIPT_SECRET);
  }
  const from = process.env.EMAIL_FROM?.trim();
  if (!from) return false;
  if (provider === "resend") {
    return Boolean(process.env.RESEND_API_KEY?.trim());
  }
  return true;
}

function getSupportContact(): string {
  return process.env.SUPPORT_EMAIL?.trim() || process.env.EMAIL_FROM?.trim() || "Vidora Support";
}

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
  if (!isEmailDeliveryConfigured()) return { sent: false, reason: "EMAIL_NOT_CONFIGURED" } as const;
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
    `Support: ${getSupportContact()}`,
  ].join("\n");
  try {
    await deliverEmail({
      to: input.email,
      subject: `Vidora ${input.plan} receipt ${input.invoiceNumber}`,
      text,
    });
    return { sent: true } as const;
  } catch (error) {
    return {
      sent: false,
      reason: error instanceof OtpEmailDeliveryError ? error.code : "EMAIL_DELIVERY_FAILED",
    } as const;
  }
}

export async function sendSubscriptionLifecycleNotification(input: {
  email: string;
  name: string;
  plan: string;
  event: "CANCELLED" | "EXPIRED";
  expiresAt: Date;
}) {
  if (!isEmailDeliveryConfigured()) return { sent: false, reason: "EMAIL_NOT_CONFIGURED" } as const;
  const date = input.expiresAt.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "long" });
  const subject = input.event === "CANCELLED"
    ? `Vidora ${input.plan} subscription cancellation confirmed`
    : `Vidora ${input.plan} subscription has ended`;
  const text = input.event === "CANCELLED"
    ? [
        `Hello ${input.name},`,
        `Auto-renewal is off for your Vidora ${input.plan} subscription.`,
        `Your paid access remains active through ${date}.`,
        `You can renew manually from your subscription page before access expires.`,
        `Support: ${getSupportContact()}`,
      ].join("\n")
    : [
        `Hello ${input.name},`,
        `Your Vidora ${input.plan} subscription ended on ${date}.`,
        `Your account now uses the Free plan. Your profile and learning history are still available.`,
        `You can choose a paid plan again from your subscription page.`,
        `Support: ${getSupportContact()}`,
      ].join("\n");

  try {
    await deliverEmail({ to: input.email, subject, text });
    return { sent: true } as const;
  } catch {
    return { sent: false, reason: "EMAIL_DELIVERY_FAILED" } as const;
  }
}

export interface OtpEmailDeliveryResult {
  deliveredTo: string;
}

export async function sendLoginOtp(email: string, name: string, code: string): Promise<OtpEmailDeliveryResult> {
  await deliverEmail({
    to: email,
    subject: "Your Vidora sign-in verification code",
    text: `Hello ${name}, your Vidora verification code is ${code}. It expires in 10 minutes. If you did not request this, secure your account immediately.`,
  });
  return { deliveredTo: email };
}

export async function sendPasswordResetOtp(email: string, name: string, code: string): Promise<OtpEmailDeliveryResult> {
  await deliverEmail({
    to: email,
    subject: "Your Vidora password reset code",
    text: `Hello ${name}, your Vidora password reset code is ${code}. It expires in 10 minutes. If you did not request a password reset, you can safely ignore this email.`,
  });
  return { deliveredTo: email };
}

export async function sendSecurityAlertEmail(input: {
  email: string;
  name: string;
  title: string;
  eventType: string;
  timestamp: Date;
  ipAddress?: string | null;
  location?: string | null;
  deviceInfo?: string | null;
  details?: string | null;
}) {
  if (!isEmailDeliveryConfigured()) return { sent: false, reason: "EMAIL_NOT_CONFIGURED" } as const;

  const istTime = input.timestamp.toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    dateStyle: "medium",
    timeStyle: "medium",
  });

  const lines = [
    `Hello ${input.name},`,
    "",
    `Security Alert: ${input.title}`,
    "",
    `We noticed the following security-related event on your Vidora account:`,
    `- Event: ${input.eventType}`,
    `- Time: ${istTime} (IST)`,
  ];

  if (input.deviceInfo) {
    lines.push(`- Device / Browser: ${input.deviceInfo}`);
  }
  if (input.ipAddress) {
    lines.push(`- IP Address: ${input.ipAddress}`);
  }
  if (input.location) {
    lines.push(`- Location: ${input.location}`);
  }
  if (input.details) {
    lines.push(`- Details: ${input.details}`);
  }

  lines.push(
    "",
    "If you recognize this activity, no action is needed.",
    "If you did NOT perform this action, please sign in to your Vidora account, change your password immediately, and revoke unfamiliar sessions in your Security Dashboard.",
    "",
    `Support: ${getSupportContact()}`,
  );

  const text = lines.join("\n");

  try {
    await deliverEmail({
      to: input.email,
      subject: `[Security Alert] ${input.title} - Vidora`,
      text,
    });
    return { sent: true } as const;
  } catch (error) {
    return {
      sent: false,
      error: error instanceof OtpEmailDeliveryError ? error.code : "EMAIL_DELIVERY_FAILED",
    } as const;
  }
}
