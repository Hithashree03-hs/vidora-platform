import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sendLoginOtp } from "../src/services/email.service.js";

const trackedEnv = ["NODE_ENV", "RESEND_API_KEY", "EMAIL_FROM"] as const;
const originalEnv = new Map(trackedEnv.map((name) => [name, process.env[name]]));

beforeEach(() => {
  delete process.env.RESEND_API_KEY;
  delete process.env.EMAIL_FROM;
  process.env.NODE_ENV = "test";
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
    process.env.RESEND_API_KEY = "test-resend-key";
    process.env.EMAIL_FROM = "Vidora <test@example.test>";
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", fetchMock);

    await sendLoginOtp("learner@example.test", "Learner", "123456");

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(info).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls[0][1].body).toContain("123456");
  });
});
