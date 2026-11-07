
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import crypto from "node:crypto";
import { z } from "zod";
import prisma from "../config/prisma.js";
import { sendLoginOtp } from "./email.service.js";

const otpDeliveryErrors = new WeakSet<object>();

const registerSchema = z.object({
  name: z.string().trim().min(2).max(80),
  email: z.string().trim().email().max(254),
  password: z.string().min(8).max(72),
});

const loginSchema = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(1).max(72),
});

function createUsername(name: string) {
  const base = name.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/[^a-z0-9]+/gu, "_").replace(/^_+|_+$/gu, "").slice(0, 22) || "learner";
  return `${base}_${crypto.randomBytes(4).toString("hex")}`;
}

function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET;

  if (!secret || secret.length < 32) {
    throw new Error("JWT_SECRET must be configured with at least 32 characters");
  }

  return secret;
}

function createToken(userId: string): string {
  return jwt.sign({ sub: userId }, getJwtSecret(), {
    expiresIn: "1h",
  });
}

export async function registerUser(input: unknown, metadata: LoginMetadata = {}) {
  const data = registerSchema.parse(input);
  const email = data.email.toLowerCase();

  const existingUser = await prisma.user.findUnique({
    where: { email },
    select: { id: true },
  });

  if (existingUser) {
    throw new Error("EMAIL_ALREADY_REGISTERED");
  }

  const passwordHash = await bcrypt.hash(data.password, 12);

  const createdUser = await prisma.user.create({
    data: {
      name: data.name,
      username: createUsername(data.name),
      email,
      passwordHash,
    },
    select: {
      id: true,
      name: true,
      username: true,
      email: true,
      plan: true,
      createdAt: true,
    },
  });

  try {
    return await loginUser({ email, password: data.password }, metadata);
  } catch (error) {
    if (error !== null && (typeof error === "object" || typeof error === "function") && otpDeliveryErrors.has(error)) {
      try {
        await prisma.user.deleteMany({ where: { id: createdUser.id } });
      } catch (cleanupError) {
        console.error("Failed to remove user after registration OTP delivery failed", cleanupError);
      }
    }
    throw error;
  }
}

export type LoginMetadata = {
  ipAddress?: string;
  userAgent?: string;
};

function parseLoginMetadata(metadata: LoginMetadata) {
  const userAgent = metadata.userAgent ?? "";
  const match = userAgent.match(/(Edg|Edge|Firefox|Chrome|CriOS|Safari)\/([\d.]+)/i);
  const browser = match ? `${match[1]} ${match[2]}` : "Unknown";
  const operatingSystem = /Windows/i.test(userAgent) ? "Windows"
    : /Android/i.test(userAgent) ? "Android"
      : /iPhone|iPad|iOS/i.test(userAgent) ? "iOS"
        : /Mac OS/i.test(userAgent) ? "macOS"
          : /Linux/i.test(userAgent) ? "Linux" : "Unknown";
  const deviceType = /iPad|Tablet/i.test(userAgent) ? "Tablet"
    : /Mobile|iPhone|Android/i.test(userAgent) ? "Mobile" : "Desktop";
  const deviceHash = crypto.createHash("sha256")
    .update(`${userAgent}|${metadata.ipAddress ?? "unknown"}`)
    .digest("hex");
  return { browser, operatingSystem, deviceType, deviceHash };
}

function getLoginOtpHash(code: string) {
  return crypto.createHmac("sha256", getJwtSecret()).update(code).digest("hex");
}

export function getLoginTheme(preference: "AUTO" | "LIGHT" | "DARK"): "LIGHT" | "DARK" {
  // AUTO is resolved by the browser, which can read the operating system preference.
  // Keep a deterministic dark fallback for older clients that only understand `theme`.
  return preference === "LIGHT" ? "LIGHT" : "DARK";
}

async function createLoginRecord(userId: string, metadata: LoginMetadata, event: string, successful: boolean, verified: boolean) {
  const agent = parseLoginMetadata(metadata);
  let location: { city?: string; state?: string; country?: string } = {};
  const geoTemplate = process.env.GEOLOCATION_API_URL;
  if (geoTemplate && metadata.ipAddress) {
    try {
      const response = await fetch(geoTemplate.replace("{ip}", encodeURIComponent(metadata.ipAddress)), { signal: AbortSignal.timeout(3_000) });
      if (response.ok) {
        const value = await response.json() as { city?: string; state?: string; regionName?: string; country?: string };
        location = { city: value.city, state: value.state ?? value.regionName, country: value.country };
      }
    } catch { /* Geo lookup is best effort. */ }
  }
  await prisma.loginRecord.create({
    data: {
      userId, ipAddress: metadata.ipAddress, browser: agent.browser,
      operatingSystem: agent.operatingSystem, deviceType: agent.deviceType,
      ...location,
      event, successful, verified,
    },
  });
}

export async function loginUser(input: unknown, metadata: LoginMetadata = {}) {
  const data = loginSchema.parse(input);
  const email = data.email.toLowerCase();

  const user = await prisma.user.findUnique({
    where: { email },
  });

  if (!user || !(await bcrypt.compare(data.password, user.passwordHash))) {
    if (user) await createLoginRecord(user.id, metadata, "INVALID_PASSWORD", false, false);
    throw new Error("INVALID_CREDENTIALS");
  }

  const agent = parseLoginMetadata(metadata);
  const now = new Date();
  const recentOtpCount = await prisma.loginRecord.count({
    where: { userId: user.id, event: "OTP_SENT", createdAt: { gte: new Date(now.getTime() - 15 * 60_000) } },
  });
  if (recentOtpCount >= 5) throw new Error("OTP_RATE_LIMITED");
  const recentOtp = await prisma.loginRecord.findFirst({
    where: { userId: user.id, event: "OTP_SENT", createdAt: { gte: new Date(now.getTime() - 60_000) } },
    select: { id: true },
  });
  if (recentOtp) throw new Error("OTP_COOLDOWN");
  const trusted = await prisma.trustedDevice.findFirst({
    where: {
      userId: user.id,
      deviceHash: agent.deviceHash,
      ipAddress: metadata.ipAddress,
      trustedUntil: { gt: now },
    },
  });
  if (trusted) {
    await prisma.trustedDevice.update({ where: { id: trusted.id }, data: { lastSeenAt: now } });
    await createLoginRecord(user.id, metadata, "TRUSTED_DEVICE_LOGIN", true, true);
    return {
      verificationRequired: false,
      user: { id: user.id, name: user.name, username: user.username, email: user.email, plan: user.plan, theme: user.theme },
      theme: getLoginTheme(user.theme),
        themePreference: user.theme,
      token: createToken(user.id),
    };
  }

  const code = crypto.randomInt(0, 1_000_000).toString().padStart(6, "0");
  const expiresAt = new Date(now.getTime() + 10 * 60_000);
  const challenge = await prisma.loginChallenge.create({
    data: {
      userId: user.id,
      codeHash: getLoginOtpHash(code),
      deviceHash: agent.deviceHash,
      ipAddress: metadata.ipAddress,
      browser: agent.browser,
      operatingSystem: agent.operatingSystem,
      deviceType: agent.deviceType,
      expiresAt,
    },
  });
  try {
    await sendLoginOtp(user.email, user.name, code);
  } catch (error) {
    if (error !== null && (typeof error === "object" || typeof error === "function")) {
      otpDeliveryErrors.add(error);
    }
    try {
      await prisma.loginChallenge.delete({ where: { id: challenge.id } });
    } catch (cleanupError) {
      console.error("Failed to remove login challenge after OTP delivery failed", cleanupError);
    }
    try {
      await createLoginRecord(user.id, metadata, "OTP_DELIVERY_FAILED", false, false);
    } catch (recordError) {
      console.error("Failed to record OTP delivery failure", recordError);
    }
    throw error;
  }
  // Only retire the previous code after delivery succeeds, so a mail outage
  // cannot strand a user who still has a valid code.
  await prisma.loginChallenge.updateMany({
    where: { userId: user.id, id: { not: challenge.id }, verifiedAt: null, expiresAt: { gt: now }, attempts: { lt: 5 } },
    data: { attempts: 5 },
  });
  await createLoginRecord(user.id, metadata, "OTP_SENT", false, false);
  return {
    verificationRequired: true,
    challengeId: challenge.id,
    expiresAt,
    resendAt: new Date(now.getTime() + 60_000),
    emailHint: user.email.replace(/^(.).+(@.+)$/u, "$1***$2"),
  };
}

export async function verifyLoginOtp(input: unknown, metadata: LoginMetadata = {}) {
  const schema = z.object({ challengeId: z.string().min(1).max(100), code: z.string().regex(/^\d{6}$/), trustDevice: z.boolean().default(true) });
  const data = schema.parse(input);
  const challenge = await prisma.loginChallenge.findUnique({
    where: { id: data.challengeId },
    include: { user: true },
  });
  const now = new Date();
  if (!challenge || challenge.expiresAt <= now || challenge.verifiedAt || challenge.attempts >= 5) {
    throw new Error("OTP_CHALLENGE_INVALID");
  }
  if (parseLoginMetadata(metadata).deviceHash !== challenge.deviceHash) {
    await createLoginRecord(challenge.userId, metadata, "OTP_DEVICE_MISMATCH", false, false);
    throw new Error("OTP_DEVICE_MISMATCH");
  }
  const expected = Buffer.from(challenge.codeHash, "hex");
  const received = Buffer.from(getLoginOtpHash(data.code), "hex");
  if (expected.length !== received.length || !crypto.timingSafeEqual(expected, received)) {
    await prisma.loginChallenge.update({ where: { id: challenge.id }, data: { attempts: { increment: 1 } } });
    await createLoginRecord(challenge.userId, metadata, "OTP_FAILED", false, false);
    throw new Error("OTP_INVALID");
  }

  const update = await prisma.loginChallenge.updateMany({
    where: { id: challenge.id, verifiedAt: null, expiresAt: { gt: now }, attempts: { lt: 5 } },
    data: { verifiedAt: now },
  });
  if (update.count !== 1) throw new Error("OTP_CHALLENGE_INVALID");

  const agent = parseLoginMetadata(metadata);
  if (data.trustDevice) {
    const days = Math.min(90, Math.max(1, Number(process.env.TRUSTED_DEVICE_DAYS) || 30));
    const trustedUntil = new Date(now.getTime() + days * 86_400_000);
    await prisma.trustedDevice.upsert({
      where: { userId_deviceHash: { userId: challenge.userId, deviceHash: challenge.deviceHash } },
      create: {
        userId: challenge.userId, deviceHash: challenge.deviceHash, ipAddress: challenge.ipAddress,
        browser: challenge.browser, operatingSystem: challenge.operatingSystem,
        deviceType: challenge.deviceType, trustedUntil,
      },
      update: { ipAddress: challenge.ipAddress, trustedUntil, lastSeenAt: now },
    });
  }
  await createLoginRecord(challenge.userId, metadata, "OTP_VERIFIED_LOGIN", true, true);
  return {
    user: { id: challenge.user.id, name: challenge.user.name, username: challenge.user.username, email: challenge.user.email, plan: challenge.user.plan, theme: challenge.user.theme },
    theme: getLoginTheme(challenge.user.theme),
    themePreference: challenge.user.theme,
    token: createToken(challenge.userId),
  };
}

export async function getAccountSecurity(userId: string) {
  const [loginHistory, trustedDevices, preferences] = await Promise.all([
    prisma.loginRecord.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: 100 }),
    prisma.trustedDevice.findMany({ where: { userId }, orderBy: { lastSeenAt: "desc" } }),
    prisma.user.findUnique({ where: { id: userId }, select: { theme: true, preferredLanguage: true, name: true, username: true, avatarUrl: true, location: true } }),
  ]);
  return { loginHistory, trustedDevices, preferences };
}

export async function revokeTrustedDevice(userId: string, deviceId: string) {
  const result = await prisma.trustedDevice.deleteMany({ where: { id: deviceId, userId } });
  if (!result.count) throw new Error("TRUSTED_DEVICE_NOT_FOUND");
  return { id: deviceId };
}

export async function updateThemePreference(userId: string, theme: "AUTO" | "LIGHT" | "DARK") {
  const user = await prisma.user.update({ where: { id: userId }, data: { theme }, select: { theme: true } });
  return { preference: user.theme, theme: getLoginTheme(user.theme) };
}

export async function updatePreferredLanguage(userId: string, preferredLanguage: string) {
  const user = await prisma.user.update({
    where: { id: userId }, data: { preferredLanguage }, select: { preferredLanguage: true },
  });
  return user;
}

export async function updateUserProfile(userId: string, input: { name: string; avatarUrl: string | null; location: string | null }) {
  return prisma.user.update({
    where: { id: userId }, data: input,
    select: { id: true, name: true, username: true, avatarUrl: true, location: true },
  });
}
