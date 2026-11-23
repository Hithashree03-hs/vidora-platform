import { useEffect, useState, type FormEvent } from "react";
import { API_BASE_URL } from "../services/api";

type Props = {
  onBackToLogin: () => void;
  onPasswordResetSuccess?: (email: string) => void;
};

export default function ForgotPasswordPage({ onBackToLogin, onPasswordResetSuccess }: Props) {
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [email, setEmail] = useState("");
  const [otp, setOtp] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [resetToken, setResetToken] = useState("");

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [resendCooldown, setResendCooldown] = useState(0);

  // Resend cooldown timer
  useEffect(() => {
    if (resendCooldown <= 0) return;
    const interval = window.setInterval(() => {
      setResendCooldown((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => window.clearInterval(interval);
  }, [resendCooldown]);

  // Step 1: Request Reset OTP
  async function handleRequestOtp(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setNotice("");
    setLoading(true);

    try {
      const response = await fetch(`${API_BASE_URL}/auth/forgot-password`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim() }),
      });

      const result = await response.json();
      if (!response.ok || !result.success) {
        throw new Error(result.message || "Failed to send reset code.");
      }

      setStep(2);
      setResendCooldown(result.data?.resendCooldown ?? 60);
      setNotice(result.message || "A 6-digit verification code has been sent to your email.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not connect to Vidora. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  // Resend OTP in Step 2
  async function handleResendOtp() {
    if (resendCooldown > 0 || loading) return;
    setError("");
    setNotice("");
    setLoading(true);

    try {
      const response = await fetch(`${API_BASE_URL}/auth/forgot-password`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim() }),
      });

      const result = await response.json();
      if (!response.ok || !result.success) {
        throw new Error(result.message || "Failed to resend reset code.");
      }

      setOtp("");
      setResendCooldown(result.data?.resendCooldown ?? 60);
      setNotice("If your request is eligible, a new verification code has been sent. Check your inbox and wait before trying again.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to request a new code.");
    } finally {
      setLoading(false);
    }
  }

  // Step 2: Verify OTP
  async function handleVerifyOtp(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setNotice("");
    setLoading(true);

    try {
      const response = await fetch(`${API_BASE_URL}/auth/verify-reset-otp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim(), code: otp.trim() }),
      });

      const result = await response.json();
      if (!response.ok || !result.success || !result.data?.resetToken) {
        throw new Error(result.message || "Invalid or expired verification code.");
      }

      setResetToken(result.data.resetToken);
      setStep(3);
      setNotice("Verification code confirmed. Please choose your new password.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not verify code. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  // Password policy checks for client-side feedback
  const hasMinLength = newPassword.length >= 12;
  const hasUppercase = /[A-Z]/.test(newPassword);
  const hasLowercase = /[a-z]/.test(newPassword);
  const hasNumber = /[0-9]/.test(newPassword);
  const hasSpecial = /[^A-Za-z0-9]/.test(newPassword);
  const passwordsMatch = newPassword.length > 0 && newPassword === confirmPassword;

  // Step 3: Reset Password
  async function handleResetPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setNotice("");

    if (!hasMinLength) {
      setError("New password must be at least 12 characters long.");
      return;
    }
    if (!hasUppercase) {
      setError("New password must contain at least one uppercase letter.");
      return;
    }
    if (!hasLowercase) {
      setError("New password must contain at least one lowercase letter.");
      return;
    }
    if (!hasNumber) {
      setError("New password must contain at least one number.");
      return;
    }
    if (!hasSpecial) {
      setError("New password must contain at least one special character.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setError("New password and confirmation password do not match.");
      return;
    }

    setLoading(true);

    try {
      const response = await fetch(`${API_BASE_URL}/auth/reset-password`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          resetToken,
          newPassword,
          confirmPassword,
        }),
      });

      const result = await response.json();
      if (!response.ok || !result.success) {
        throw new Error(result.message || "Could not reset password.");
      }

      setStep(4);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not reset password. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="auth-page">
      <section className="auth-card">
        <div className="auth-brand">
          <span className="brand-mark">V</span>
          <span>vidora</span>
        </div>

        {/* Step 1: Enter Email */}
        {step === 1 && (
          <>
            <div className="auth-heading">
              <p className="eyebrow">PASSWORD RECOVERY</p>
              <h1>Forgot Password?</h1>
              <p className="muted">
                Enter your registered email address and we'll send you a 6-digit verification code to reset your password.
              </p>
            </div>

            <form className="auth-form" onSubmit={handleRequestOtp}>
              <label>
                Email address
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  maxLength={254}
                  autoComplete="email"
                  required
                />
              </label>

              {error && (
                <p className="auth-error" role="alert">
                  {error}
                </p>
              )}
              {notice && (
                <p className="auth-notice" role="status">
                  {notice}
                </p>
              )}

              <button className="primary-button auth-submit" disabled={loading}>
                {loading ? "Sending code..." : "Send Reset OTP"}
              </button>
            </form>

            <div style={{ textAlign: "center", marginTop: "24px" }}>
              <button type="button" className="auth-back-link" onClick={onBackToLogin}>
                ← Back to Login
              </button>
            </div>
          </>
        )}

        {/* Step 2: Verify OTP */}
        {step === 2 && (
          <>
            <div className="auth-heading">
              <p className="eyebrow">STEP 2 OF 3</p>
              <h1>Verify Your Code</h1>
              <p className="muted">
                Enter the 6-digit verification code sent to <strong>{email}</strong>.
              </p>
            </div>

            <form className="auth-form" onSubmit={handleVerifyOtp}>
              <label>
                Verification code
                <input
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="[0-9]{6}"
                  maxLength={6}
                  value={otp}
                  onChange={(e) => setOtp(e.target.value.replace(/\D/g, ""))}
                  placeholder="6-digit code"
                  required
                />
              </label>

              <p className="muted" style={{ fontSize: "12px", margin: "2px 0 0" }}>
                Code expires in 10 minutes.{" "}
                {resendCooldown > 0
                  ? `Request another in ${resendCooldown}s.`
                  : "You can request a new code now."}
              </p>

              <button
                type="button"
                className="auth-secondary"
                disabled={loading || resendCooldown > 0}
                onClick={() => void handleResendOtp()}
              >
                {loading ? "Sending..." : resendCooldown > 0 ? `Resend code (${resendCooldown}s)` : "Resend code"}
              </button>

              {error && (
                <p className="auth-error" role="alert">
                  {error}
                </p>
              )}
              {notice && (
                <p className="auth-notice" role="status">
                  {notice}
                </p>
              )}

              <button className="primary-button auth-submit" disabled={loading || otp.length !== 6}>
                {loading ? "Verifying..." : "Verify Code"}
              </button>
            </form>

            <div style={{ display: "flex", justifyContent: "space-between", marginTop: "24px" }}>
              <button
                type="button"
                className="auth-back-link"
                onClick={() => {
                  setStep(1);
                  setOtp("");
                  setError("");
                  setNotice("");
                }}
              >
                ← Change Email
              </button>
              <button type="button" className="auth-back-link" onClick={onBackToLogin}>
                Back to Login
              </button>
            </div>
          </>
        )}

        {/* Step 3: Reset Password */}
        {step === 3 && (
          <>
            <div className="auth-heading">
              <p className="eyebrow">STEP 3 OF 3</p>
              <h1>Set New Password</h1>
              <p className="muted">
                Choose a strong password to protect your Vidora account.
              </p>
            </div>

            <form className="auth-form" onSubmit={handleResetPassword}>
              <label>
                New password
                <input
                  type="password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="At least 12 characters"
                  minLength={12}
                  maxLength={72}
                  autoComplete="new-password"
                  required
                />
              </label>

              <label>
                Confirm new password
                <input
                  type="password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter your new password"
                  minLength={12}
                  maxLength={72}
                  autoComplete="new-password"
                  required
                />
              </label>

              <div className="auth-req-list">
                <div className={`auth-req-item ${hasMinLength ? "valid" : "invalid"}`}>
                  <span>{hasMinLength ? "✓" : "○"}</span> At least 12 characters
                </div>
                <div className={`auth-req-item ${hasUppercase ? "valid" : "invalid"}`}>
                  <span>{hasUppercase ? "✓" : "○"}</span> At least one uppercase letter (A-Z)
                </div>
                <div className={`auth-req-item ${hasLowercase ? "valid" : "invalid"}`}>
                  <span>{hasLowercase ? "✓" : "○"}</span> At least one lowercase letter (a-z)
                </div>
                <div className={`auth-req-item ${hasNumber ? "valid" : "invalid"}`}>
                  <span>{hasNumber ? "✓" : "○"}</span> At least one number (0-9)
                </div>
                <div className={`auth-req-item ${hasSpecial ? "valid" : "invalid"}`}>
                  <span>{hasSpecial ? "✓" : "○"}</span> At least one special character (!@#$%^&*)
                </div>
                <div className={`auth-req-item ${passwordsMatch ? "valid" : "invalid"}`}>
                  <span>{passwordsMatch ? "✓" : "○"}</span> Passwords match
                </div>
              </div>

              {error && (
                <p className="auth-error" role="alert">
                  {error}
                </p>
              )}
              {notice && (
                <p className="auth-notice" role="status">
                  {notice}
                </p>
              )}

              <button
                className="primary-button auth-submit"
                disabled={loading || !hasMinLength || !hasUppercase || !hasLowercase || !hasNumber || !hasSpecial || !passwordsMatch}
              >
                {loading ? "Updating password..." : "Reset Password"}
              </button>
            </form>

            <div style={{ textAlign: "center", marginTop: "24px" }}>
              <button type="button" className="auth-back-link" onClick={onBackToLogin}>
                ← Back to Login
              </button>
            </div>
          </>
        )}

        {/* Step 4: Success Confirmation */}
        {step === 4 && (
          <>
            <div className="auth-heading" style={{ textAlign: "center" }}>
              <div style={{ fontSize: "48px", marginBottom: "16px" }}>🎉</div>
              <p className="eyebrow" style={{ color: "#86efac" }}>SUCCESS</p>
              <h1>Password Reset!</h1>
              <p className="muted">
                Your password has been successfully updated. All previous sessions have been signed out for security.
              </p>
            </div>

            <button
              className="primary-button auth-submit"
              style={{ marginTop: "24px" }}
              onClick={() => {
                if (onPasswordResetSuccess) {
                  onPasswordResetSuccess(email);
                } else {
                  onBackToLogin();
                }
              }}
            >
              Sign In with New Password
            </button>
          </>
        )}

        <p className="auth-footer">
          Learn without limits.
        </p>
      </section>
    </main>
  );
}
