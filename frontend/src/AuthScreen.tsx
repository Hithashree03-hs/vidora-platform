
import { useEffect, useState, type FormEvent } from "react";
import { API_BASE_URL } from "./services/api";
import ForgotPasswordPage from "./pages/ForgotPasswordPage";

type AuthUser = {
  id: string;
  name: string;
  username: string;
  email: string;
  plan: string;
  role?: "USER" | "ADMIN";
};

type AuthResult = {
  success: boolean;
  message: string;
  data?: {
    user?: AuthUser;
    token?: string;
    verificationRequired?: boolean;
    challengeId?: string;
    emailHint?: string;
    theme?: "LIGHT" | "DARK";
    themePreference?: "AUTO" | "LIGHT" | "DARK";
    resendAt?: string;
  };
};

type Props = {
  onAuthenticated: (result: {
    user: AuthUser;
    token: string;
    theme?: "LIGHT" | "DARK";
    themePreference?: "AUTO" | "LIGHT" | "DARK";
  }) => void;
};

type AuthMode = "login" | "register" | "forgot-password";

function getAuthModeFromLocation(): AuthMode {
  return typeof window !== "undefined" && window.location.pathname.replace(/\/+$/u, "") === "/forgot-password"
    ? "forgot-password"
    : "login";
}

export default function AuthScreen({ onAuthenticated }: Props) {
  const [mode, setMode] = useState<AuthMode>(getAuthModeFromLocation);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(false);
  const [challenge, setChallenge] = useState<{ id: string; emailHint: string; resendAt: string } | null>(null);
  const [resendSeconds, setResendSeconds] = useState(0);
  const [otp, setOtp] = useState("");
  const [trustDevice, setTrustDevice] = useState(true);

  function navigateToAuthMode(nextMode: AuthMode) {
    const path = nextMode === "forgot-password" ? "/forgot-password" : "/login";
    if (typeof window !== "undefined") {
      const nextUrl = `${path}${window.location.search}${window.location.hash}`;
      if (window.location.pathname !== path) {
        window.history.pushState({ vidoraAuthPage: true }, "", nextUrl);
      }
    }
    setMode(nextMode);
  }

  useEffect(() => {
    const syncAuthPage = () => {
      setMode(getAuthModeFromLocation());
      setError("");
      setNotice("");
    };
    window.addEventListener("popstate", syncAuthPage);
    return () => window.removeEventListener("popstate", syncAuthPage);
  }, []);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setNotice("");
    setLoading(true);

    try {
      const endpoint = challenge ? "/auth/verify-otp" : mode === "register" ? "/auth/register" : "/auth/login";

      const payload = challenge
        ? { challengeId: challenge.id, code: otp, trustDevice }
        : mode === "register"
          ? { name: name.trim(), email: email.trim(), password }
          : { email: email.trim(), password };

      const response = await fetch(`${API_BASE_URL}${endpoint}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const result = (await response.json()) as AuthResult;

      if (!response.ok || !result.success || !result.data) {
        throw new Error(result.message || "Authentication failed.");
      }

      if (result.data.verificationRequired && result.data.challengeId) {
        const resendAt = result.data.resendAt ?? new Date(Date.now() + 60_000).toISOString();
        setChallenge({ id: result.data.challengeId, emailHint: result.data.emailHint ?? email, resendAt });
        setResendSeconds(Math.max(0, Math.ceil((Date.parse(resendAt) - Date.now()) / 1000)));
        setError("");
        return;
      }
      if (!result.data.user || !result.data.token) throw new Error("Authentication response is incomplete.");
      onAuthenticated({ user: result.data.user, token: result.data.token, theme: result.data.theme, themePreference: result.data.themePreference });
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not connect to Vidora. Please try again.",
      );
    } finally {
      setLoading(false);
    }
  }

  async function requestNewCode() {
    if (!challenge || resendSeconds > 0) return;
    setError("");
    setNotice("");
    setLoading(true);
    try {
      const response = await fetch(`${API_BASE_URL}/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim(), password }),
      });
      const result = (await response.json()) as AuthResult;
      if (!response.ok || !result.success || !result.data) throw new Error(result.message || "Unable to request a new code.");
      if (!result.data.verificationRequired || !result.data.challengeId) throw new Error("The account could not be verified. Sign in again.");
      const resendAt = result.data.resendAt ?? new Date(Date.now() + 60_000).toISOString();
      setChallenge({ id: result.data.challengeId, emailHint: result.data.emailHint ?? email, resendAt });
      setOtp("");
      setResendSeconds(Math.max(0, Math.ceil((Date.parse(resendAt) - Date.now()) / 1000)));
      setNotice("A new verification code was sent.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to request a new code.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!challenge) return;
    const timer = window.setInterval(() => {
      setResendSeconds(Math.max(0, Math.ceil((Date.parse(challenge.resendAt) - Date.now()) / 1000)));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [challenge]);

  if (mode === "forgot-password") {
    return (
      <ForgotPasswordPage
        onBackToLogin={() => {
          navigateToAuthMode("login");
          setError("");
          setNotice("");
        }}
        onPasswordResetSuccess={(resetEmail) => {
          navigateToAuthMode("login");
          setEmail(resetEmail);
          setPassword("");
          setError("");
          setNotice("Password has been reset successfully. Please sign in with your new password.");
        }}
      />
    );
  }

  return (
    <main className="auth-page">
      <section className="auth-card">
        <div className="auth-brand">
          <span className="brand-mark">V</span>
          <span>vidora</span>
        </div>

        <div className="auth-heading">
          <p className="eyebrow">YOUR LEARNING SPACE</p>
          <h1>
            {mode === "login" ? "Welcome back." : "Start learning."}
          </h1>
          <p className="muted">
            {mode === "login"
              ? "Sign in to continue your learning journey."
              : "Create your account and discover something new."}
          </p>
        </div>

        <form className="auth-form" onSubmit={handleSubmit}>
            {mode === "register" && !challenge && (
            <label>
              Full name
              <input
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="Your name"
                minLength={2}
                maxLength={80}
                autoComplete="name"
                required
              />
            </label>
          )}

          {!challenge && <label>
            Email address
            <input
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="you@example.com"
              maxLength={254}
              autoComplete="email"
              required
            />
          </label>}

          {!challenge && <label>
            Password
            <input
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder="At least 8 characters"
              minLength={8}
              maxLength={72}
              autoComplete={
                mode === "register" ? "new-password" : "current-password"
              }
              required
            />
          </label>}

          {mode === "login" && !challenge && (
            <div className="auth-forgot-row">
              <button
                type="button"
                className="auth-forgot-link"
                onClick={() => {
                  navigateToAuthMode("forgot-password");
                  setError("");
                  setNotice("");
                }}
              >
                Forgot Password?
              </button>
            </div>
          )}

          {challenge && <>
            <p>Enter the 6 digit code sent to {challenge.emailHint}.</p>
            <label>Verification code<input inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={otp} onChange={(event) => setOtp(event.target.value.replace(/\D/g, ""))} required /></label>
            <label><input type="checkbox" checked={trustDevice} onChange={(event) => setTrustDevice(event.target.checked)} /> Trust this device for 30 days</label>
            <p className="muted">Code expires in 10 minutes. {resendSeconds > 0 ? `Request another in ${resendSeconds} seconds.` : "You can request another code."}</p>
            <button type="button" className="auth-secondary" disabled={loading || resendSeconds > 0} onClick={() => void requestNewCode()}>{loading ? "Requesting…" : "Request a new code"}</button>
          </>}

          {error && (
            <p className="auth-error" role="alert">
              {error}
            </p>
          )}
          {notice && <p role="status">{notice}</p>}

          <button className="primary-button auth-submit" disabled={loading}>
            {loading
              ? "Please wait..."
                : challenge ? "Verify and sign in" : mode === "login"
                ? "Sign in"
                : "Create account"}
          </button>
        </form>

        <p className="auth-switch">
          {mode === "login"
            ? "New to Vidora?"
            : "Already have an account?"}{" "}
          <button
            type="button"
            onClick={() => {
              setMode(mode === "login" ? "register" : "login");
              setChallenge(null);
              setOtp("");
              setError("");
              setNotice("");
            }}
          >
            {mode === "login" ? "Create account" : "Sign in"}
          </button>
        </p>

        <p className="auth-footer">
          Learn without limits.
        </p>
      </section>
    </main>
  );
}
