import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { createTransportMock, sendMailMock } = vi.hoisted(() => ({
  createTransportMock: vi.fn(),
  sendMailMock: vi.fn(),
}));

vi.mock("nodemailer", () => ({
  default: { createTransport: createTransportMock },
}));

import {
  OtpEmailDeliveryError,
  sendLoginOtp,
  sendSecurityAlertEmail,
  sendSubscriptionLifecycleNotification,
  sendSubscriptionReceipt,
} from "../src/services/email.service.js";

const trackedEnv = [
  "NODE_ENV", "RESEND_API_KEY", "EMAIL_FROM", "EMAIL_PROVIDER", "DEV_OTP_ENABLED", "DEV_OTP_RECIPIENT",
  "SMTP_HOST", "SMTP_PORT", "SMTP_SECURE", "SMTP_USER", "SMTP_PASS",
  "GOOGLE_APPS_SCRIPT_URL", "GOOGLE_APPS_SCRIPT_SECRET",
] as const;
const originalEnv = new Map(trackedEnv.map((name) => [name, process.env[name]]));

beforeEach(() => {
  vi.clearAllMocks();
  for (const name of trackedEnv) delete process.env[name];
  process.env.NODE_ENV = "test";
  createTransportMock.mockReturnValue({ sendMail: sendMailMock });
  sendMailMock.mockResolvedValue({ messageId: "mock-message-id" });
});

afterEach(() => {
  for (const name of trackedEnv) {
    const value = originalEnv.get(name);
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("sendLoginOtp", () => {
  it("does not log or deliver a code when email delivery is unconfigured", async () => {
    process.env.NODE_ENV = "development";
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(sendLoginOtp("learner@example.test", "Learner", "123456"))
      .rejects.toThrow("OTP_EMAIL_NOT_CONFIGURED");

    expect(info).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("requires email delivery configuration in development", async () => {
    process.env.NODE_ENV = "development";
    const info = vi.spyOn(console, "info").mockImplementation(() => {});

    await expect(sendLoginOtp("learner@example.test", "Learner", "123456"))
      .rejects.toThrow("OTP_EMAIL_NOT_CONFIGURED");
    expect(info).not.toHaveBeenCalled();
  });

  it("requires provider configuration in production", async () => {
    process.env.NODE_ENV = "production";
    const info = vi.spyOn(console, "info").mockImplementation(() => {});

    await expect(sendLoginOtp("learner@example.test", "Learner", "123456"))
      .rejects.toThrow("OTP_EMAIL_NOT_CONFIGURED");
    expect(info).not.toHaveBeenCalled();
  });

  it("continues to send through the configured email provider", async () => {
    process.env.NODE_ENV = "development";
    process.env.EMAIL_PROVIDER = "resend";
    process.env.RESEND_API_KEY = "test-resend-key";
    process.env.EMAIL_FROM = "Vidora <test@example.test>";
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", fetchMock);

    await sendLoginOtp("learner@example.test", "Learner", "123456");

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(info).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls[0][1].body).toContain("123456");
    expect(JSON.parse(fetchMock.mock.calls[0][1].body as string).to).toEqual(["learner@example.test"]);
  });

  it("returns a safe recipient error for Resend 403 without logging provider details or the OTP", async () => {
    process.env.NODE_ENV = "development";
    process.env.EMAIL_PROVIDER = "resend";
    process.env.RESEND_API_KEY = "test-resend-key";
    process.env.EMAIL_FROM = "Vidora <test@example.test>";
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    const responseText = vi.fn().mockResolvedValue("recipient is not allowed");
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 403, text: responseText });
    vi.stubGlobal("fetch", fetchMock);

    const error = await sendLoginOtp("learner@example.test", "Learner", "619204").catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(OtpEmailDeliveryError);
    expect(error).toMatchObject({ code: "OTP_RECIPIENT_REJECTED", providerStatus: 403 });
    expect(String(error)).not.toContain("619204");
    expect(errorLog).not.toHaveBeenCalled();
    expect(responseText).not.toHaveBeenCalled();
  });

  it("sends OTP mail through Apps Script and requires success: true", async () => {
    process.env.EMAIL_PROVIDER = "apps_script";
    process.env.GOOGLE_APPS_SCRIPT_URL = "https://script.google.com/macros/s/test-deployment/exec";
    process.env.GOOGLE_APPS_SCRIPT_SECRET = "test-apps-script-secret";
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: vi.fn().mockResolvedValue({ success: true }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await sendLoginOtp("learner@example.test", "Learner", "638241");

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledWith(process.env.GOOGLE_APPS_SCRIPT_URL, expect.objectContaining({
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: expect.any(AbortSignal),
    }));
    const requestBody = JSON.parse(fetchMock.mock.calls[0][1].body as string) as Record<string, unknown>;
    expect(requestBody).toEqual({
      secret: "test-apps-script-secret",
      to: "learner@example.test",
      subject: "Your Vidora sign-in verification code",
      body: expect.stringContaining("638241"),
    });
    expect(Object.keys(requestBody).sort()).toEqual(["body", "secret", "subject", "to"]);
    expect(result).toEqual({ deliveredTo: "learner@example.test" });
    expect(JSON.stringify(result)).not.toContain("638241");
    expect(createTransportMock).not.toHaveBeenCalled();
  });

  it.each([
    { name: "provider reports failure", response: { ok: true, status: 200, json: vi.fn().mockResolvedValue({ success: false, message: "private error" }) } },
    { name: "provider response is not JSON", response: { ok: true, status: 200, json: vi.fn().mockRejectedValue(new Error("invalid response body")) } },
    { name: "provider returns HTTP failure", response: { ok: false, status: 502, json: vi.fn() } },
  ])("fails safely when Apps Script $name", async ({ response }) => {
    process.env.EMAIL_PROVIDER = "apps_script";
    process.env.GOOGLE_APPS_SCRIPT_URL = "https://script.google.com/macros/s/test-deployment/exec";
    process.env.GOOGLE_APPS_SCRIPT_SECRET = "test-apps-script-secret";
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));

    const error = await sendLoginOtp("learner@example.test", "Learner", "638241").catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(OtpEmailDeliveryError);
    expect(error).toMatchObject({ code: "OTP_DELIVERY_FAILED" });
    expect(String(error)).not.toContain("test-apps-script-secret");
    expect(String(error)).not.toContain("638241");
    expect(errorLog).not.toHaveBeenCalled();
  });

  it("sanitizes Apps Script network errors and rejects missing provider configuration", async () => {
    process.env.EMAIL_PROVIDER = "apps_script";
    process.env.GOOGLE_APPS_SCRIPT_URL = "https://script.google.com/macros/s/test-deployment/exec";
    process.env.GOOGLE_APPS_SCRIPT_SECRET = "test-apps-script-secret";
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("request failed with sensitive details")));

    const error = await sendLoginOtp("learner@example.test", "Learner", "638241").catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(OtpEmailDeliveryError);
    expect(error).toMatchObject({ code: "OTP_DELIVERY_FAILED" });
    expect(String(error)).not.toContain("sensitive details");

    delete process.env.GOOGLE_APPS_SCRIPT_SECRET;
    await expect(sendLoginOtp("learner@example.test", "Learner", "638241"))
      .rejects.toThrow("OTP_EMAIL_NOT_CONFIGURED");
  });

  it("does not fall back to Resend when SMTP is selected but is misconfigured", async () => {
    process.env.EMAIL_PROVIDER = "smtp";
    process.env.EMAIL_FROM = "sender@gmail.test";
    process.env.RESEND_API_KEY = "test-resend-key";
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(sendLoginOtp("learner@example.test", "Learner", "123456"))
      .rejects.toThrow("OTP_EMAIL_NOT_CONFIGURED");

    expect(createTransportMock).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    { port: 465, secure: true },
    { port: 587, secure: false },
  ])("sends successfully over Gmail SMTP on port $port", async ({ port, secure }) => {
    process.env.EMAIL_PROVIDER = "smtp";
    process.env.EMAIL_FROM = "sender@gmail.test";
    process.env.SMTP_HOST = "smtp.gmail.com";
    process.env.SMTP_PORT = String(port);
    process.env.SMTP_SECURE = String(secure);
    process.env.SMTP_USER = "sender@gmail.test";
    process.env.SMTP_PASS = "mock-app-password";

    const result = await sendLoginOtp("learner@example.test", "Learner", "482701");

    expect(createTransportMock).toHaveBeenCalledWith(expect.objectContaining({
      host: "smtp.gmail.com",
      port,
      secure,
      requireTLS: !secure,
      auth: { user: "sender@gmail.test", pass: "mock-app-password" },
      tls: { minVersion: "TLSv1.2" },
    }));
    expect(sendMailMock).toHaveBeenCalledWith(expect.objectContaining({
      from: "sender@gmail.test",
      to: "learner@example.test",
      subject: "Your Vidora sign-in verification code",
      text: expect.stringContaining("482701"),
    }));
    expect(result).toEqual({ deliveredTo: "learner@example.test" });
  });

  it.each(["development", "production"] as const)(
    "sends OTP to the exact user address when NODE_ENV=%s even if DEV_OTP_ENABLED is true",
    async (nodeEnv) => {
      process.env.NODE_ENV = nodeEnv;
      process.env.DEV_OTP_ENABLED = "true";
      process.env.DEV_OTP_RECIPIENT = "developer@example.test";
      process.env.EMAIL_PROVIDER = "smtp";
      process.env.EMAIL_FROM = "sender@gmail.test";
      process.env.SMTP_HOST = "smtp.gmail.com";
      process.env.SMTP_PORT = "465";
      process.env.SMTP_SECURE = "true";
      process.env.SMTP_USER = "sender@gmail.test";
      process.env.SMTP_PASS = "mock-app-password";

      const result = await sendLoginOtp("learner@example.test", "Learner", "482701");

      expect(sendMailMock.mock.calls[0][0].to).toBe("learner@example.test");
      expect(sendMailMock.mock.calls[0][0].to).not.toBe("developer@example.test");
      expect(result).toEqual({ deliveredTo: "learner@example.test" });
      expect(JSON.stringify(result)).not.toContain("482701");
    },
  );

  it("sanitizes SMTP authentication failures without logging credentials or the OTP", async () => {
    process.env.EMAIL_PROVIDER = "smtp";
    process.env.EMAIL_FROM = "sender@gmail.test";
    process.env.SMTP_HOST = "smtp.gmail.com";
    process.env.SMTP_PORT = "465";
    process.env.SMTP_SECURE = "true";
    process.env.SMTP_USER = "sender@gmail.test";
    process.env.SMTP_PASS = "mock-app-password";
    sendMailMock.mockRejectedValue(Object.assign(new Error("535 auth failed mock-app-password"), {
      code: "EAUTH",
      responseCode: 535,
    }));
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});

    const error = await sendLoginOtp("learner@example.test", "Learner", "619204").catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(OtpEmailDeliveryError);
    expect(error).toMatchObject({ code: "OTP_SMTP_AUTH_FAILED" });
    expect(String(error)).not.toContain("mock-app-password");
    expect(String(error)).not.toContain("619204");
    expect(errorLog).not.toHaveBeenCalled();
  });

  it("sanitizes SMTP connection failures", async () => {
    process.env.EMAIL_PROVIDER = "smtp";
    process.env.EMAIL_FROM = "sender@gmail.test";
    process.env.SMTP_HOST = "smtp.gmail.com";
    process.env.SMTP_PORT = "587";
    process.env.SMTP_SECURE = "false";
    process.env.SMTP_USER = "sender@gmail.test";
    process.env.SMTP_PASS = "mock-app-password";
    sendMailMock.mockRejectedValue(Object.assign(new Error("connect ECONNREFUSED smtp.gmail.com:587"), {
      code: "ECONNECTION",
    }));

    const error = await sendLoginOtp("learner@example.test", "Learner", "482701").catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(OtpEmailDeliveryError);
    expect(error).toMatchObject({ code: "OTP_SMTP_CONNECTION_FAILED" });
    expect(String(error)).not.toContain("ECONNREFUSED");
  });

  it("delivers subscription receipts through Apps Script even when EMAIL_FROM is unset", async () => {
    process.env.EMAIL_PROVIDER = "apps_script";
    process.env.GOOGLE_APPS_SCRIPT_URL = "https://script.google.com/macros/s/test-deployment/exec";
    process.env.GOOGLE_APPS_SCRIPT_SECRET = "test-apps-script-secret";
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: vi.fn().mockResolvedValue({ success: true }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await sendSubscriptionReceipt({
      email: "learner@example.test",
      name: "Learner",
      plan: "BRONZE",
      billingPeriod: "MONTHLY",
      amountPaise: 19900,
      currency: "INR",
      invoiceNumber: "VID-2026-001",
      orderId: "order_test_1",
      paymentId: "pay_test_1",
      expiresAt: new Date("2026-12-30T00:00:00.000Z"),
    });

    expect(result).toEqual({ sent: true });
    expect(fetchMock).toHaveBeenCalledOnce();
    const requestBody = JSON.parse(fetchMock.mock.calls[0][1].body as string) as Record<string, string>;
    expect(requestBody.to).toBe("learner@example.test");
    expect(requestBody.subject).toContain("VID-2026-001");
    expect(requestBody.body).toContain("Support: Vidora Support");
  });

  it("sends mocked cancellation and expiry notices with the correct access dates", async () => {
    process.env.EMAIL_PROVIDER = "apps_script";
    process.env.GOOGLE_APPS_SCRIPT_URL = "https://script.google.com/macros/s/test-deployment/exec";
    process.env.GOOGLE_APPS_SCRIPT_SECRET = "test-apps-script-secret";
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: vi.fn().mockResolvedValue({ success: true }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const common = {
      email: "learner@example.test",
      name: "Learner",
      plan: "BRONZE",
      expiresAt: new Date("2027-01-03T00:00:00.000Z"),
    };
    await expect(sendSubscriptionLifecycleNotification({ ...common, event: "CANCELLED" })).resolves.toEqual({ sent: true });
    await expect(sendSubscriptionLifecycleNotification({ ...common, event: "EXPIRED" })).resolves.toEqual({ sent: true });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const cancellation = JSON.parse(fetchMock.mock.calls[0][1].body as string) as Record<string, string>;
    const expiry = JSON.parse(fetchMock.mock.calls[1][1].body as string) as Record<string, string>;
    expect(cancellation.subject).toContain("cancellation confirmed");
    expect(cancellation.body).toContain("Auto-renewal is off");
    expect(cancellation.body).toContain("renew manually");
    expect(expiry.subject).toContain("subscription has ended");
    expect(expiry.body).toContain("Free plan");
    expect(expiry.body).toContain("learning history");
  });

  it("delivers security alert emails through Apps Script even when EMAIL_FROM is unset", async () => {
    process.env.EMAIL_PROVIDER = "apps_script";
    process.env.GOOGLE_APPS_SCRIPT_URL = "https://script.google.com/macros/s/test-deployment/exec";
    process.env.GOOGLE_APPS_SCRIPT_SECRET = "test-apps-script-secret";
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: vi.fn().mockResolvedValue({ success: true }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await sendSecurityAlertEmail({
      email: "learner@example.test",
      name: "Learner",
      title: "New device sign-in",
      eventType: "LOGIN_SUCCESS",
      timestamp: new Date("2026-11-30T10:00:00.000Z"),
      ipAddress: "203.0.113.10",
    });

    expect(result).toEqual({ sent: true });
    expect(fetchMock).toHaveBeenCalledOnce();
    const requestBody = JSON.parse(fetchMock.mock.calls[0][1].body as string) as Record<string, string>;
    expect(requestBody.to).toBe("learner@example.test");
    expect(requestBody.subject).toContain("New device sign-in");
    expect(requestBody.body).toContain("Support: Vidora Support");
  });
});
