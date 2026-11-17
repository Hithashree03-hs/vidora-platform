
import type { Request, Response } from "express";
import { ZodError } from "zod";
import type { AuthenticatedRequest } from "../middleware/auth.js";
import { OtpEmailDeliveryError } from "../services/email.service.js";
import { getAuthenticatedUserProfile, loginUser, registerUser, terminateCurrentSession, verifyLoginOtp } from "../services/auth.service.js";

function respondWithOtpDeliveryError(res: Response, error: unknown): boolean {
  if (!(error instanceof OtpEmailDeliveryError)) return false;

  const responses = {
    OTP_EMAIL_NOT_CONFIGURED: {
      status: 503,
      message: "Email verification is not configured. Check EMAIL_PROVIDER, EMAIL_FROM, and the selected provider credentials.",
    },
    OTP_EMAIL_PROVIDER_INVALID: {
      status: 503,
      message: "The configured email provider is invalid. Set EMAIL_PROVIDER to smtp or resend.",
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
    const result = await registerUser(req.body, { ipAddress: req.ip, userAgent: req.get("user-agent"), deviceModel: req.get("sec-ch-ua-model") });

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
    const result = await loginUser(req.body, { ipAddress: req.ip, userAgent: req.get("user-agent"), deviceModel: req.get("sec-ch-ua-model") });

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
    const result = await verifyLoginOtp(req.body, { ipAddress: req.ip, userAgent: req.get("user-agent"), deviceModel: req.get("sec-ch-ua-model") });
    res.status(200).json({ success: true, message: "Device verified. Login successful.", data: result });
  } catch (error) {
    if (error instanceof ZodError) {
      res.status(400).json({ success: false, message: "Enter the 6 digit verification code." });
      return;
    }
    const messages: Record<string, { status: number; message: string }> = {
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
