
import type { Request, Response } from "express";
import { ZodError } from "zod";
import type { AuthenticatedRequest } from "../middleware/auth.js";
import { OtpEmailDeliveryError } from "../services/email.service.js";
import { normalizeIpAddress } from "../services/geolocation.service.js";
import { getAuthenticatedUserProfile, loginUser, registerUser, requestPasswordReset, resetPasswordWithToken, terminateCurrentSession, verifyLoginOtp, verifyPasswordResetOtp, type LoginMetadata } from "../services/auth.service.js";

function extractLoginMetadata(req: Request): LoginMetadata {
  return {
    ipAddress: normalizeIpAddress(req.ip) ?? undefined,
    userAgent: req.get("user-agent"),
    deviceModel: req.get("sec-ch-ua-model"),
  };
}

function respondWithOtpDeliveryError(res: Response, error: unknown): boolean {
  if (!(error instanceof OtpEmailDeliveryError)) return false;

  const responses = {
    OTP_EMAIL_NOT_CONFIGURED: {
      status: 503,
      message: "Email verification is not configured. Check EMAIL_PROVIDER, EMAIL_FROM, and the selected provider credentials.",
    },
    OTP_EMAIL_PROVIDER_INVALID: {
      status: 503,
      message: "The configured email provider is invalid. Set EMAIL_PROVIDER to smtp, resend, or apps_script.",
    },
    OTP_SMTP_CONFIGURATION_INVALID: {
      status: 503,
      message: "The SMTP settings are invalid. Use Gmail port 465 with SMTP_SECURE=true or port 587 with SMTP_SECURE=false.",
    },
    OTP_SMTP_AUTH_FAILED: {
      status: 503,
      message: "The email provider could not authenticate. Check the server-side SMTP credentials.",
    },
    OTP_SMTP_CONNECTION_FAILED: {
      status: 503,
      message: "The email provider could not be reached. Check its connection settings and try again.",
    },
    OTP_RECIPIENT_REJECTED: {
      status: 502,
      message: "The email provider rejected this recipient. Verify the sender/domain and provider recipient permissions; Vidora will not redirect OTPs.",
    },
    OTP_DELIVERY_FAILED: {
      status: 503,
      message: "The verification email could not be delivered. Check the email provider configuration and try again.",
    },
  } as const;

  const response = responses[error.code];
  res.status(response.status).json({ success: false, message: response.message });
  return true;
}

export async function register(
  req: Request,
  res: Response,
): Promise<void> {
  try {
    const result = await registerUser(req.body, extractLoginMetadata(req));

    res.status(201).json({
      success: true,
      message: "Account created successfully",
      data: result,
    });
  } catch (error: unknown) {
    if (error instanceof ZodError) {
      res.status(400).json({
        success: false,
        message: "Please provide a valid name, email, and password of at least 8 characters.",
      });
      return;
    }

    if (error instanceof Error && error.message === "EMAIL_ALREADY_REGISTERED") {
      res.status(409).json({
        success: false,
        message: "An account with this email already exists.",
      });
      return;
    }

    if (error instanceof Error && error.message === "CLIENT_IP_UNAVAILABLE") {
      res.status(503).json({ success: false, message: "Could not determine the network for secure authentication. Please try again." });
      return;
    }

    if (respondWithOtpDeliveryError(res, error)) return;

    if (error instanceof Error && error.message.includes("JWT_SECRET")) {
      res.status(500).json({
        success: false,
        message: "Authentication is not configured correctly.",
      });
      return;
    }

    console.error("Registration error:", error);
    res.status(500).json({
      success: false,
      message: "Could not create your account.",
    });
  }
}

export async function login(
  req: Request,
  res: Response,
): Promise<void> {
  try {
    const result = await loginUser(req.body, extractLoginMetadata(req));

    res.status(result.verificationRequired ? 202 : 200).json({
      success: true,
      message: result.verificationRequired ? "Verify the code sent to your email." : "Login successful",
      data: result,
    });
  } catch (error: unknown) {
    if (error instanceof ZodError) {
      res.status(400).json({
        success: false,
        message: "Please provide a valid email and password.",
      });
      return;
    }

    if (error instanceof Error && error.message === "INVALID_CREDENTIALS") {
      res.status(401).json({
        success: false,
        message: "Invalid email or password.",
      });
      return;
    }

    if (error instanceof Error && error.message === "CLIENT_IP_UNAVAILABLE") {
      res.status(503).json({ success: false, message: "Could not determine the network for secure authentication. Please try again." });
      return;
    }

    if (respondWithOtpDeliveryError(res, error)) return;

    if (error instanceof Error && error.message === "OTP_RATE_LIMITED") {
      res.status(429).json({ success: false, message: "Too many verification emails. Try again in 15 minutes." });
      return;
    }

    if (error instanceof Error && error.message === "OTP_COOLDOWN") {
      res.status(429).json({ success: false, message: "A verification code was sent recently. Wait one minute before requesting another." });
      return;
    }

    if (error instanceof Error && error.message.includes("JWT_SECRET")) {
      res.status(500).json({
        success: false,
        message: "Authentication is not configured correctly.",
      });
      return;
    }

    console.error("Login error:", error);
    res.status(500).json({
      success: false,
      message: "Could not log in.",
    });
  }
}

export async function verifyLogin(
  req: Request,
  res: Response,
): Promise<void> {
  try {
    const result = await verifyLoginOtp(req.body, extractLoginMetadata(req));
    res.status(200).json({ success: true, message: "Device verified. Login successful.", data: result });
  } catch (error) {
    if (error instanceof ZodError) {
      res.status(400).json({ success: false, message: "Enter the 6 digit verification code." });
      return;
    }
    const messages: Record<string, { status: number; message: string }> = {
      CLIENT_IP_UNAVAILABLE: { status: 503, message: "Could not determine the network for secure authentication. Please try again." },
      OTP_INVALID: { status: 400, message: "The verification code is incorrect." },
      OTP_CHALLENGE_INVALID: { status: 410, message: "The verification code expired or has too many attempts." },
      OTP_DEVICE_MISMATCH: { status: 409, message: "Verify from the same browser and network that requested the code." },
    };
    const known = error instanceof Error ? messages[error.message] : undefined;
    if (known) {
      res.status(known.status).json({ success: false, message: known.message });
      return;
    }
    console.error("Login verification error:", error);
    res.status(500).json({ success: false, message: "Could not verify this login." });
  }
}


export async function getCurrentUser(
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> {
  if (!req.userId) {
    res.status(401).json({ success: false, message: "Authentication required." });
    return;
  }

  try {
    const user = await getAuthenticatedUserProfile(req.userId);
    if (!user) {
      res.status(404).json({ success: false, message: "User account not found." });
      return;
    }
    res.status(200).json({ success: true, data: { user } });
  } catch {
    res.status(500).json({ success: false, message: "Unable to retrieve your profile." });
  }
}

export async function logout(
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> {
  try {
    if (req.sessionId) {
      await terminateCurrentSession(req.sessionId);
    }
    res.status(200).json({ success: true, message: "Logged out successfully." });
  } catch (error) {
    console.error("Logout error:", error);
    res.status(500).json({ success: false, message: "Could not log out." });
  }
}

export async function forgotPassword(
  req: Request,
  res: Response,
): Promise<void> {
  try {
    const result = await requestPasswordReset(req.body, {
      ipAddress: normalizeIpAddress(req.ip) ?? undefined,
      userAgent: req.get("user-agent"),
      deviceModel: req.get("sec-ch-ua-model"),
    });

    res.status(200).json({
      success: true,
      message: result.message,
      data: {
        email: result.email,
        resendCooldown: result.resendCooldown,
      },
    });
  } catch (error: unknown) {
    if (error instanceof ZodError) {
      res.status(400).json({
        success: false,
        message: "Please provide a valid email address.",
      });
      return;
    }

    console.error("Forgot password error:", error);
    res.status(500).json({
      success: false,
      message: "Could not process password reset request.",
    });
  }
}

export async function verifyResetOtp(
  req: Request,
  res: Response,
): Promise<void> {
  try {
    const result = await verifyPasswordResetOtp(req.body, {
      ipAddress: normalizeIpAddress(req.ip) ?? undefined,
      userAgent: req.get("user-agent"),
      deviceModel: req.get("sec-ch-ua-model"),
    });

    res.status(200).json({
      success: true,
      message: "Verification code confirmed.",
      data: result,
    });
  } catch (error: unknown) {
    if (error instanceof ZodError) {
      res.status(400).json({
        success: false,
        message: "Enter the 6 digit verification code and a valid email.",
      });
      return;
    }

    if (error instanceof Error) {
      if (["OTP_EXPIRED", "OTP_REUSED", "OTP_TOO_MANY_ATTEMPTS", "OTP_INVALID"].includes(error.message)) {
        res.status(400).json({
          success: false,
          message: "The verification code is invalid or expired. Check it and try again, or request a new code.",
        });
        return;
      }
    }

    console.error("Verify reset OTP error:", error);
    res.status(500).json({
      success: false,
      message: "Could not verify code.",
    });
  }
}

export async function resetPassword(
  req: Request,
  res: Response,
): Promise<void> {
  try {
    await resetPasswordWithToken(req.body, {
      ipAddress: normalizeIpAddress(req.ip) ?? undefined,
      userAgent: req.get("user-agent"),
      deviceModel: req.get("sec-ch-ua-model"),
    });

    res.status(200).json({
      success: true,
      message: "Password has been reset successfully. You can now log in with your new password.",
    });
  } catch (error: unknown) {
    if (error instanceof ZodError) {
      const firstIssue = error.issues[0]?.message || "Password does not meet security requirements.";
      res.status(400).json({
        success: false,
        message: firstIssue,
      });
      return;
    }

    if (error instanceof Error) {
      if (error.message === "CANNOT_REUSE_CURRENT_PASSWORD") {
        res.status(400).json({
          success: false,
          message: "New password cannot be the same as your current password.",
        });
        return;
      }
      if (error.message === "RESET_TOKEN_INVALID" || error.message === "RESET_TOKEN_UNVERIFIED") {
        res.status(400).json({
          success: false,
          message: "Invalid or expired reset session. Please request a new code.",
        });
        return;
      }
      if (error.message === "OTP_REUSED") {
        res.status(400).json({
          success: false,
          message: "This reset code has already been used. Please request a new code.",
        });
        return;
      }
    }

    console.error("Reset password error:", error);
    res.status(500).json({
      success: false,
      message: "Could not reset password.",
    });
  }
}
