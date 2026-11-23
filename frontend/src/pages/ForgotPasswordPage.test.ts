import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import ForgotPasswordPage from "./ForgotPasswordPage";
import LoginPage from "./LoginPage";

describe("ForgotPasswordPage", () => {
  it("exports a valid React component", () => {
    expect(typeof ForgotPasswordPage).toBe("function");
  });

  it("renders the email recovery step with a clear return-to-login action", () => {
    const markup = renderToStaticMarkup(
      createElement(ForgotPasswordPage, { onBackToLogin: () => undefined }),
    );

    expect(markup).toContain("Forgot Password?");
    expect(markup).toContain("Send Reset OTP");
    expect(markup).toContain("Back to Login");
    expect(markup).toContain('type="email"');
  });

  it("exports LoginPage as a valid React component", () => {
    expect(typeof LoginPage).toBe("function");
  });
});
