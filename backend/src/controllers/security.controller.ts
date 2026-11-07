import { z } from "zod";
import type { Response } from "express";
import type { AuthenticatedRequest } from "../middleware/auth.js";
import { getAccountSecurity, revokeTrustedDevice, updatePreferredLanguage, updateThemePreference, updateUserProfile } from "../services/auth.service.js";

export async function getSecurityOverview(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  try { res.json({ success: true, data: await getAccountSecurity(req.userId) }); }
  catch (error) { console.error("Security history error:", error); res.status(500).json({ success: false, message: "Unable to retrieve security information." }); }
}

export async function removeTrustedDevice(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  const deviceId = z.string().min(1).max(100).safeParse(req.params.deviceId);
  if (!deviceId.success) return void res.status(400).json({ success: false, message: "A valid device ID is required." });
  try { res.json({ success: true, data: await revokeTrustedDevice(req.userId, deviceId.data) }); }
  catch (error) {
    if (error instanceof Error && error.message === "TRUSTED_DEVICE_NOT_FOUND") return void res.status(404).json({ success: false, message: "Trusted device not found." });
    console.error("Trusted device revoke error:", error); res.status(500).json({ success: false, message: "Unable to revoke trusted device." });
  }
}

export async function setThemePreference(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  const input = z.object({ theme: z.enum(["AUTO", "LIGHT", "DARK"]) }).safeParse(req.body);
  if (!input.success) return void res.status(400).json({ success: false, message: "Choose AUTO, LIGHT, or DARK." });
  try { res.json({ success: true, data: await updateThemePreference(req.userId, input.data.theme) }); }
  catch (error) { console.error("Theme preference error:", error); res.status(500).json({ success: false, message: "Unable to save theme preference." }); }
}

export async function setLanguagePreference(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  const language = z.string().trim().max(35).regex(/^(und|[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*)$/u).safeParse(req.body?.preferredLanguage);
  if (!language.success || language.data === "und") return void res.status(400).json({ success: false, message: "Choose a valid preferred language tag." });
  try { res.json({ success: true, data: await updatePreferredLanguage(req.userId, language.data) }); }
  catch (error) { console.error("Language preference error:", error); res.status(500).json({ success: false, message: "Unable to save language preference." }); }
}

export async function saveUserProfile(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  const input = z.object({
    name: z.string().trim().min(2).max(80),
    avatarUrl: z.union([z.string().url().max(1000), z.literal("")]).optional().default(""),
    location: z.string().trim().max(120).optional().default(""),
  }).safeParse(req.body);
  if (!input.success) return void res.status(400).json({ success: false, message: "Provide a valid name, image URL, and location." });
  if (input.data.avatarUrl && !["https:", "http:"].includes(new URL(input.data.avatarUrl).protocol)) {
    return void res.status(400).json({ success: false, message: "Profile image URL must use HTTP or HTTPS." });
  }
  try {
    res.json({ success: true, data: await updateUserProfile(req.userId, {
      name: input.data.name,
      avatarUrl: input.data.avatarUrl || null,
      location: input.data.location || null,
    }) });
  } catch (error) { console.error("Profile update error:", error); res.status(500).json({ success: false, message: "Unable to save profile." }); }
}
