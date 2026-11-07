
import type { Request, Response } from "express";
import { ZodError } from "zod";
import { loginUser, registerUser, verifyLoginOtp } from "../services/auth.service.js";

export async function register(
  req: Request,
  res: Response,
): Promise<void> {
  try {
    const result = await registerUser(req.body, { ipAddress: req.ip, userAgent: req.get("user-agent") });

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

    if (error instanceof Error && error.message === "OTP_EMAIL_NOT_CONFIGURED") {
      res.status(503).json({ success: false, message: "Email verification is not configured. Contact support before completing registration." });
      return;
    }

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
    const result = await loginUser(req.body, { ipAddress: req.ip, userAgent: req.get("user-agent") });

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

    if (error instanceof Error && error.message === "OTP_EMAIL_NOT_CONFIGURED") {
      res.status(503).json({ success: false, message: "Email verification is not configured. Contact support." });
      return;
    }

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
    const result = await verifyLoginOtp(req.body, { ipAddress: req.ip, userAgent: req.get("user-agent") });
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
