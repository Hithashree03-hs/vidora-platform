
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import crypto from "node:crypto";
import { z } from "zod";
import prisma from "../config/prisma.js";
import { sendLoginOtp, sendPasswordResetOtp } from "./email.service.js";
import { getEquivalentIpRepresentations, isPrivateOrLocalIp, lookupIpLocation, maskIpAddress, normalizeIpAddress, type LocationResult } from "./geolocation.service.js";
import { createSecurityAlert, SecurityEventTypes } from "./security-notification.service.js";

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

export function createToken(userId: string, sessionId?: string): string {
  const payload: Record<string, unknown> = { sub: userId };
  if (sessionId) payload.sid = sessionId;
  return jwt.sign(payload, getJwtSecret(), {
    expiresIn: "1h",
  });
}

export async function createUserSession(userId: string, rawMetadata: LoginMetadata = {}, expiresInMs = 60 * 60_000) {
  const metadata = normalizeMetadata(rawMetadata);
  const agent = parseLoginMetadata(rawMetadata);
  const location = await lookupIpLocation(metadata.ipAddress);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + expiresInMs);

  const session = await prisma.session.create({
    data: {
      userId,
      ipAddress: metadata.ipAddress,
      userAgent: metadata.userAgent,
      browser: agent.browser,
      operatingSystem: agent.operatingSystem,
      deviceType: agent.deviceType,
      deviceModel: agent.deviceModel,
      city: location.city ?? null,
      region: location.state ?? null,
      country: location.country ?? null,
      expiresAt,
    },
  });

  const token = createToken(userId, session.id);
  return { session, token };
}

export async function registerUser(input: unknown, metadata: LoginMetadata = {}) {
  const data = registerSchema.parse(input);
  const clientIp = requireNormalizedClientIp(metadata.ipAddress);
  const clientMetadata = { ...metadata, ipAddress: clientIp };
  const email = data.email.toLowerCase();

  const existingUser = await prisma.user.findUnique({
    where: { email },
    select: { id: true, passwordHash: true },
  });

  if (existingUser) {
    const verifiedAccount = await prisma.loginRecord.findFirst({
      where: { userId: existingUser.id, verified: true },
      select: { id: true },
    });
    if (verifiedAccount || typeof existingUser.passwordHash !== "string") {
      throw new Error("EMAIL_ALREADY_REGISTERED");
    }

    const passwordMatches = await bcrypt.compare(data.password, existingUser.passwordHash);
    if (!passwordMatches) throw new Error("EMAIL_ALREADY_REGISTERED");

    // A prior delivery attempt may have failed after the account row was
    // created. Let its owner retry the normal OTP flow without creating or
    // replacing account data. OTP verification is still required to proceed.
    return loginUser({ email, password: data.password }, clientMetadata);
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
    return await loginUser({ email, password: data.password }, clientMetadata);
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
  deviceModel?: string;
};

function createDeviceHash(userAgent: string, ipAddress: string): string {
  return crypto.createHash("sha256")
    .update(`${userAgent}|${ipAddress}`)
    .digest("hex");
}

function requireNormalizedClientIp(ipAddress?: string): string {
  const normalizedIp = normalizeIpAddress(ipAddress);
  if (!normalizedIp) throw new Error("CLIENT_IP_UNAVAILABLE");
  return normalizedIp;
}

function createDeviceHashCandidates(userAgent: string, ipAddress: string): string[] {
  const normalizedIp = requireNormalizedClientIp(ipAddress);
  const equivalentIps = getEquivalentIpRepresentations(ipAddress);
  return Array.from(new Set([
    normalizedIp,
    ...equivalentIps,
  ].map((ip) => createDeviceHash(userAgent, ip))));
}

function normalizeMetadata(metadata: LoginMetadata = {}): LoginMetadata {
  const normalizedIp = normalizeIpAddress(metadata.ipAddress);
  return {
    ...metadata,
    ipAddress: normalizedIp ?? undefined,
  };
}

export function parseLoginMetadata(metadata: LoginMetadata) {
  const userAgent = (metadata.userAgent ?? "").slice(0, 1024);
  const edgeMatch = userAgent.match(/(?:EdgA|EdgiOS|Edg|Edge)\/([\d.]+)/i);
  const operaMatch = userAgent.match(/(?:OPR|Opera)\/([\d.]+)/i);
  const samsungMatch = userAgent.match(/SamsungBrowser\/([\d.]+)/i);
  const firefoxMatch = userAgent.match(/(?:FxiOS|Firefox)\/([\d.]+)/i);
  const chromeMatch = userAgent.match(/(?:HeadlessChrome|CriOS|Chrome)\/([\d.]+)/i);
  const safariVersionMatch = /Safari\/[\d.]+/i.test(userAgent) ? userAgent.match(/Version\/([\d.]+)/i) : null;
  const safariMatch = userAgent.match(/Safari\/([\d.]+)/i);
  const browser = edgeMatch
    ? `Edge ${edgeMatch[1]}`
    : operaMatch
      ? `Opera ${operaMatch[1]}`
      : samsungMatch
        ? `Samsung Browser ${samsungMatch[1]}`
        : firefoxMatch
          ? `Firefox ${firefoxMatch[1]}`
          : chromeMatch
            ? `Chrome ${chromeMatch[1]}`
            : safariVersionMatch
              ? `Safari ${safariVersionMatch[1]}`
              : safariMatch
                ? `Safari ${safariMatch[1]}`
                : "Unknown";
  const operatingSystem = /Windows/i.test(userAgent) ? "Windows"
    : /Android/i.test(userAgent) ? "Android"
      : /iPhone|iPad|iPod|iOS/i.test(userAgent) ? "iOS"
        : /CrOS/i.test(userAgent) ? "ChromeOS"
          : /Mac OS/i.test(userAgent) ? "macOS"
            : /Linux/i.test(userAgent) ? "Linux" : "Unknown";
  const deviceType = /iPad|Tablet|SM-T|Silk|Kindle/i.test(userAgent) ? "Tablet"
    : /Mobile|iPhone|iPod|Android/i.test(userAgent) ? "Mobile" : "Desktop";
  const userAgentModel = userAgent.match(/Android\s+[^;]+;\s*([^;)]+?)(?:\s+Build\/[^;)]+)?[;)]/iu)?.[1]?.trim();
  const hintedModel = metadata.deviceModel?.replace(/^"|"$/gu, "").trim();
  const deviceModel = (hintedModel || userAgentModel || "").slice(0, 100) || null;
  return { browser, operatingSystem, deviceType, deviceModel };
}

function getLoginOtpHash(code: string) {
  return crypto.createHmac("sha256", getJwtSecret()).update(code).digest("hex");
}

export function getLoginTheme(preference: "AUTO" | "LIGHT" | "DARK"): "LIGHT" | "DARK" {
  // AUTO is resolved by the browser, which can read the operating system preference.
  // Keep a deterministic dark fallback for older clients that only understand `theme`.
  return preference === "LIGHT" ? "LIGHT" : "DARK";
}

async function createLoginRecord(userId: string, rawMetadata: LoginMetadata, event: string, successful: boolean, verified: boolean, knownLocation?: LocationResult) {
  const metadata = normalizeMetadata(rawMetadata);
  const agent = parseLoginMetadata(rawMetadata);
  const location = knownLocation ?? await lookupIpLocation(metadata.ipAddress);
  await prisma.loginRecord.create({
    data: {
      userId,
      ipAddress: metadata.ipAddress,
      browser: agent.browser,
      operatingSystem: agent.operatingSystem,
      deviceType: agent.deviceType,
      deviceModel: agent.deviceModel,
      ...location,
      event,
      successful,
      verified,
    },
  });
}

export async function loginUser(input: unknown, rawMetadata: LoginMetadata = {}) {
  const normalizedMetadata = normalizeMetadata(rawMetadata);
  const data = loginSchema.parse(input);
  const email = data.email.toLowerCase();

  const user = await prisma.user.findUnique({
    where: { email },
  });

  if (!user || !(await bcrypt.compare(data.password, user.passwordHash))) {
    if (user) {
      await createLoginRecord(user.id, normalizedMetadata, "INVALID_PASSWORD", false, false);
      const failedAttempts = await prisma.loginRecord.count({
        where: {
          userId: user.id,
          event: { in: ["INVALID_PASSWORD", "OTP_FAILED"] },
          createdAt: { gte: new Date(Date.now() - 15 * 60_000) },
        },
      });
      if (failedAttempts >= 3) {
        const loc = await lookupIpLocation(normalizedMetadata.ipAddress);
        const agentInfo = parseLoginMetadata(normalizedMetadata);
        await createSecurityAlert({
          userId: user.id,
          type: SecurityEventTypes.FAILED_LOGIN_THRESHOLD,
          title: "Multiple failed sign-in attempts",
          message: `There have been ${failedAttempts} failed sign-in attempts on your account in the last 15 minutes.`,
          ipAddress: normalizedMetadata.ipAddress,
          browser: agentInfo.browser,
          operatingSystem: agentInfo.operatingSystem,
          deviceType: agentInfo.deviceType,
          city: loc.city,
          state: loc.state,
          country: loc.country,
          deduplicateWithinMs: 15 * 60_000,
        });
      }
    }
    throw new Error("INVALID_CREDENTIALS");
  }

  const clientIp = requireNormalizedClientIp(rawMetadata.ipAddress);
  const metadata = { ...normalizedMetadata, ipAddress: clientIp };
  const agent = parseLoginMetadata(rawMetadata);
  const deviceHashCandidates = createDeviceHashCandidates(rawMetadata.userAgent ?? "", rawMetadata.ipAddress ?? clientIp);

  const now = new Date();
  const loginLocation = await lookupIpLocation(metadata.ipAddress);
  let trusted = await prisma.trustedDevice.findFirst({
    where: {
      userId: user.id,
      deviceHash: { in: deviceHashCandidates },
      ipAddress: { in: getEquivalentIpRepresentations(rawMetadata.ipAddress ?? clientIp) },
      trustedUntil: { gt: now },
    },
  });
  const hasGeoData = Boolean(loginLocation.city || loginLocation.state || loginLocation.country);
  const geoConfigured = Boolean(process.env.GEOLOCATION_API_URL?.trim());
  if (trusted && !hasGeoData && geoConfigured && !isPrivateOrLocalIp(clientIp)) {
    trusted = null;
  }
  if (trusted && hasGeoData) {
    const knownLocation = await prisma.loginRecord.findFirst({
      where: {
        userId: user.id,
        successful: true,
        city: loginLocation.city ?? null,
        state: loginLocation.state ?? null,
        country: loginLocation.country ?? null,
      },
      select: { id: true },
    });
    if (!knownLocation) trusted = null;
  }
  if (trusted) {
    const loc = loginLocation;
    const priorLoc = loc.city && loc.country
      ? await prisma.loginRecord.findFirst({
          where: {
            userId: user.id,
            successful: true,
            city: loc.city,
            country: loc.country,
          },
          select: { id: true },
        })
      : { id: "skipped" };

    await prisma.trustedDevice.update({ where: { id: trusted.id }, data: { lastSeenAt: now } });
    await createLoginRecord(user.id, metadata, "TRUSTED_DEVICE_LOGIN", true, true, loginLocation);
    const { token } = await createUserSession(user.id, metadata);

    if (loc.city && loc.country && !priorLoc) {
      await createSecurityAlert({
        userId: user.id,
        type: SecurityEventTypes.NEW_LOCATION_LOGIN,
        title: "Sign-in from a new location",
        message: `A sign-in was detected from a new location: ${loc.city}${loc.state ? `, ${loc.state}` : ""}, ${loc.country}.`,
        ipAddress: metadata.ipAddress,
        browser: agent.browser,
        operatingSystem: agent.operatingSystem,
        deviceType: agent.deviceType,
        city: loc.city,
        state: loc.state,
        country: loc.country,
        deduplicateWithinMs: 60 * 60_000,
      });
    }

    return {
      verificationRequired: false,
      user: { id: user.id, name: user.name, username: user.username, email: user.email, plan: user.plan, role: user.role ?? "USER", theme: user.theme },
      theme: getLoginTheme(user.theme),
      themePreference: user.theme,
      token,
    };
  }

  const recentOtpCount = await prisma.loginRecord.count({
    where: { userId: user.id, event: "OTP_SENT", createdAt: { gte: new Date(now.getTime() - 15 * 60_000) } },
  });
  if (recentOtpCount >= 5) throw new Error("OTP_RATE_LIMITED");
  const recentOtp = await prisma.loginRecord.findFirst({
    where: { userId: user.id, event: "OTP_SENT", createdAt: { gte: new Date(now.getTime() - 60_000) } },
    select: { id: true },
  });
  if (recentOtp) throw new Error("OTP_COOLDOWN");

  const code = crypto.randomInt(0, 1_000_000).toString().padStart(6, "0");
  const expiresAt = new Date(now.getTime() + 10 * 60_000);
  const challenge = await prisma.loginChallenge.create({
    data: {
      userId: user.id,
      codeHash: getLoginOtpHash(code),
      deviceHash: createDeviceHash(rawMetadata.userAgent ?? "", clientIp),
      ipAddress: metadata.ipAddress,
      browser: agent.browser,
      operatingSystem: agent.operatingSystem,
      deviceType: agent.deviceType,
      deviceModel: agent.deviceModel,
      expiresAt,
    },
  });
  let delivery = { deliveredTo: user.email };
  try {
    const result = await sendLoginOtp(user.email, user.name, code);
    if (result) delivery = result;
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
  await createLoginRecord(user.id, metadata, "OTP_SENT", false, false, loginLocation);
  return {
    verificationRequired: true,
    challengeId: challenge.id,
    expiresAt,
    resendAt: new Date(now.getTime() + 60_000),
    emailHint: delivery.deliveredTo.replace(/^(.).+(@.+)$/u, "$1***$2"),
  };
}

export async function verifyLoginOtp(input: unknown, rawMetadata: LoginMetadata = {}) {
  const schema = z.object({ challengeId: z.string().min(1).max(100), code: z.string().regex(/^\d{6}$/), trustDevice: z.boolean().default(true) });
  const data = schema.parse(input);
  const clientIp = normalizeIpAddress(rawMetadata.ipAddress);
  const metadata = { ...normalizeMetadata(rawMetadata), ipAddress: clientIp ?? undefined };
  const agent = parseLoginMetadata(rawMetadata);
  const challenge = await prisma.loginChallenge.findUnique({
    where: { id: data.challengeId },
    include: { user: true },
  });
  const now = new Date();
  if (!challenge || challenge.expiresAt <= now || challenge.verifiedAt || challenge.attempts >= 5) {
    throw new Error("OTP_CHALLENGE_INVALID");
  }
  const normalizedChallengeIp = normalizeIpAddress(challenge.ipAddress);
  if (!clientIp) {
    console.warn("[auth] OTP device context mismatch", {
      challengeId: challenge.id,
      ipChanged: true,
      storedIpMissing: !normalizedChallengeIp,
      currentIpMissing: true,
    });
    await createLoginRecord(challenge.userId, metadata, "OTP_DEVICE_MISMATCH", false, false);
    throw new Error("CLIENT_IP_UNAVAILABLE");
  }
  const deviceHashCandidates = createDeviceHashCandidates(rawMetadata.userAgent ?? "", rawMetadata.ipAddress ?? clientIp);
  const matchingHashes = new Set(deviceHashCandidates);
  if (challenge.ipAddress && normalizedChallengeIp === clientIp) {
    matchingHashes.add(createDeviceHash(rawMetadata.userAgent ?? "", challenge.ipAddress));
  }
  if (normalizedChallengeIp !== clientIp || !matchingHashes.has(challenge.deviceHash)) {
    console.warn("[auth] OTP device context mismatch", {
      challengeId: challenge.id,
      ipChanged: normalizedChallengeIp !== clientIp,
      storedIpMissing: !normalizedChallengeIp,
    });
    await createLoginRecord(challenge.userId, metadata, "OTP_DEVICE_MISMATCH", false, false);
    throw new Error("OTP_DEVICE_MISMATCH");
  }
  const expected = Buffer.from(challenge.codeHash, "hex");
  const received = Buffer.from(getLoginOtpHash(data.code), "hex");
  if (expected.length !== received.length || !crypto.timingSafeEqual(expected, received)) {
    const updatedChallenge = await prisma.loginChallenge.update({ where: { id: challenge.id }, data: { attempts: { increment: 1 } } });
    await createLoginRecord(challenge.userId, metadata, "OTP_FAILED", false, false);
    const failedOtpCount = await prisma.loginRecord.count({
      where: {
        userId: challenge.userId,
        event: { in: ["INVALID_PASSWORD", "OTP_FAILED"] },
        createdAt: { gte: new Date(Date.now() - 15 * 60_000) },
      },
    });
    if (failedOtpCount >= 3) {
      const loc = await lookupIpLocation(metadata.ipAddress);
      await createSecurityAlert({
        userId: challenge.userId,
        type: SecurityEventTypes.FAILED_LOGIN_THRESHOLD,
        title: "Multiple failed sign-in attempts",
        message: `There have been ${failedOtpCount} failed sign-in verification attempts on your account in the last 15 minutes.`,
        ipAddress: metadata.ipAddress,
        browser: agent.browser,
        operatingSystem: agent.operatingSystem,
        deviceType: agent.deviceType,
        city: loc.city,
        state: loc.state,
        country: loc.country,
        deduplicateWithinMs: 15 * 60_000,
      });
    }
    if ((updatedChallenge?.attempts ?? challenge.attempts + 1) >= 5) {
      throw new Error("OTP_CHALLENGE_INVALID");
    }
    throw new Error("OTP_INVALID");
  }

  const update = await prisma.loginChallenge.updateMany({
    where: { id: challenge.id, verifiedAt: null, expiresAt: { gt: now }, attempts: { lt: 5 } },
    data: { verifiedAt: now },
  });
  if (update.count !== 1) throw new Error("OTP_CHALLENGE_INVALID");

  const priorTrusted = await prisma.trustedDevice.findFirst({
    where: { userId: challenge.userId, deviceHash: { in: Array.from(matchingHashes) } },
  });

  const loc = await lookupIpLocation(metadata.ipAddress);
  const canonicalIp = clientIp;
  const canonicalDeviceHash = createDeviceHash(rawMetadata.userAgent ?? "", canonicalIp);

  if (data.trustDevice) {
    const days = Math.min(90, Math.max(1, Number(process.env.TRUSTED_DEVICE_DAYS) || 30));
    const trustedUntil = new Date(now.getTime() + days * 86_400_000);
    const trustedDeviceKey = priorTrusted?.deviceHash ?? canonicalDeviceHash;
    await prisma.trustedDevice.upsert({
      where: { userId_deviceHash: { userId: challenge.userId, deviceHash: trustedDeviceKey } },
      create: {
        userId: challenge.userId, deviceHash: trustedDeviceKey, ipAddress: canonicalIp ?? undefined,
        browser: challenge.browser, operatingSystem: challenge.operatingSystem,
        deviceType: challenge.deviceType, deviceModel: challenge.deviceModel, trustedUntil,
      },
      update: { ipAddress: canonicalIp ?? undefined, trustedUntil, lastSeenAt: now, deviceModel: challenge.deviceModel },
    });

    await createSecurityAlert({
      userId: challenge.userId,
      type: SecurityEventTypes.DEVICE_TRUSTED,
      title: "New device trusted",
      message: `A new device (${agent.browser ?? "Unknown browser"} on ${agent.operatingSystem ?? "Unknown OS"})` +
        ` was added to your trusted devices list.`,
      ipAddress: metadata.ipAddress,
      browser: agent.browser,
      operatingSystem: agent.operatingSystem,
      deviceType: agent.deviceType,
      city: loc.city,
      state: loc.state,
      country: loc.country,
      deduplicateWithinMs: 10 * 60_000,
    });
  }

  if (!priorTrusted) {
    await createSecurityAlert({
      userId: challenge.userId,
      type: SecurityEventTypes.UNFAMILIAR_DEVICE_LOGIN,
      title: "Sign-in from unfamiliar device",
      message: `A sign-in was verified from an unfamiliar device (${agent.browser ?? "Unknown browser"} on ${agent.operatingSystem ?? "Unknown OS"}).`,
      ipAddress: metadata.ipAddress,
      browser: agent.browser,
      operatingSystem: agent.operatingSystem,
      deviceType: agent.deviceType,
      city: loc.city,
      state: loc.state,
      country: loc.country,
      deduplicateWithinMs: 10 * 60_000,
    });
  }

  if (loc.city && loc.country) {
    const priorLocation = await prisma.loginRecord.findFirst({
      where: {
        userId: challenge.userId,
        successful: true,
        city: loc.city,
        country: loc.country,
        createdAt: { lt: new Date(now.getTime() - 5_000) },
      },
    });
    if (!priorLocation) {
      await createSecurityAlert({
        userId: challenge.userId,
        type: SecurityEventTypes.NEW_LOCATION_LOGIN,
        title: "Sign-in from a new location",
        message: `A sign-in was detected from a new location: ${loc.city}${loc.state ? `, ${loc.state}` : ""}, ${loc.country}.`,
        ipAddress: metadata.ipAddress,
        browser: agent.browser,
        operatingSystem: agent.operatingSystem,
        deviceType: agent.deviceType,
        city: loc.city,
        state: loc.state,
        country: loc.country,
        deduplicateWithinMs: 60 * 60_000,
      });
    }
  }

  await createLoginRecord(challenge.userId, metadata, "OTP_VERIFIED_LOGIN", true, true, loc);
  const { token } = await createUserSession(challenge.userId, metadata);
  return {
    user: { id: challenge.user.id, name: challenge.user.name, username: challenge.user.username, email: challenge.user.email, plan: challenge.user.plan, theme: challenge.user.theme, role: challenge.user.role ?? "USER" },
    theme: getLoginTheme(challenge.user.theme),
    themePreference: challenge.user.theme,
    token,
  };
}

export async function getAuthenticatedUserProfile(userId: string) {
  return prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      name: true,
      username: true,
      email: true,
      plan: true,
      role: true,
    },
  });
}

export async function getAccountSecurity(userId: string) {
  const now = new Date();
  const [loginHistory, rawTrustedDevices, preferences] = await Promise.all([
    prisma.loginRecord.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: 100 }),
    prisma.trustedDevice.findMany({ where: { userId }, orderBy: { lastSeenAt: "desc" } }),
    prisma.user.findUnique({ where: { id: userId }, select: { theme: true, preferredLanguage: true, name: true, username: true, avatarUrl: true, location: true } }),
  ]);
  const trustedDevices = rawTrustedDevices.filter(
    (device) => !device.trustedUntil || device.trustedUntil > now,
  );
  return {
    loginHistory: loginHistory.map((record) => ({
      ...record,
      ipAddress: maskIpAddress(record.ipAddress),
    })),
    trustedDevices: trustedDevices.map((device) => ({
      ...device,
      ipAddress: maskIpAddress(device.ipAddress),
    })),
    preferences,
  };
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

export async function updateCommentLocation(userId: string, location: string | null) {
  return prisma.user.update({
    where: { id: userId },
    data: { location },
    select: { location: true },
  });
}


export async function listUserSessions(userId: string, currentSessionId?: string) {
  const sessions = await prisma.session.findMany({
    where: {
      userId,
      revokedAt: null,
      expiresAt: { gt: new Date() },
    },
    orderBy: { createdAt: "desc" },
  });

  return sessions.map((s) => ({
    id: s.id,
    browser: s.browser,
    operatingSystem: s.operatingSystem,
    deviceType: s.deviceType,
    deviceModel: s.deviceModel,
    ipAddress: maskIpAddress(s.ipAddress),
    city: s.city,
    region: s.region,
    country: s.country,
    createdAt: s.createdAt.toISOString(),
    lastSeenAt: s.lastSeenAt.toISOString(),
    expiresAt: s.expiresAt.toISOString(),
    isCurrent: s.id === currentSessionId,
  }));
}

export async function terminateSession(userId: string, sessionId: string) {
  const session = await prisma.session.findUnique({
    where: { id: sessionId },
  });

  if (!session) {
    throw new Error("SESSION_NOT_FOUND");
  }

  if (session.userId !== userId) {
    throw new Error("SESSION_FORBIDDEN");
  }

  if (session.revokedAt) {
    return { id: sessionId, revoked: true };
  }

  await prisma.session.update({
    where: { id: sessionId },
    data: { revokedAt: new Date() },
  });

  await createSecurityAlert({
    userId,
    type: SecurityEventTypes.SESSION_REVOKED,
    title: "Session revoked",
    message: `An active session (${session.browser ?? "Unknown browser"} on ${session.operatingSystem ?? "Unknown OS"})` +
      ` was revoked.`,
    ipAddress: session.ipAddress,
    browser: session.browser,
    operatingSystem: session.operatingSystem,
    deviceType: session.deviceType,
    city: session.city,
    country: session.country,
  });

  return { id: sessionId, revoked: true };
}

export async function terminateOtherSessions(userId: string, currentSessionId?: string) {
  const whereClause: { userId: string; revokedAt: null; id?: { not: string } } = {
    userId,
    revokedAt: null,
  };
  if (currentSessionId) {
    whereClause.id = { not: currentSessionId };
  }

  const result = await prisma.session.updateMany({
    where: whereClause,
    data: { revokedAt: new Date() },
  });

  if (result.count > 0) {
    await createSecurityAlert({
      userId,
      type: SecurityEventTypes.ALL_OTHER_SESSIONS_REVOKED,
      title: "All other sessions signed out",
      message: `All other active sessions on other devices were signed out (${result.count} session(s) revoked).`,
    });
  }

  return { count: result.count };
}

export async function terminateCurrentSession(sessionId: string) {
  await prisma.session.updateMany({
    where: { id: sessionId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  return { id: sessionId, revoked: true };
}

export async function cleanupExpiredSessions() {
  const threshold = new Date(Date.now() - 30 * 86_400_000);
  const result = await prisma.session.deleteMany({
    where: {
      expiresAt: { lt: threshold },
    },
  });
  return { deletedCount: result.count };
}


export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, "Current password is required."),
    newPassword: z.string().min(12, "New password must be at least 12 characters long."),
    confirmPassword: z.string().min(1, "Confirm password is required."),
  })
  .refine((data) => data.newPassword === data.confirmPassword, {
    message: "New password and confirmation password do not match.",
    path: ["confirmPassword"],
  })
  .refine((data) => /[A-Z]/.test(data.newPassword), {
    message: "New password must contain at least one uppercase letter.",
    path: ["newPassword"],
  })
  .refine((data) => /[a-z]/.test(data.newPassword), {
    message: "New password must contain at least one lowercase letter.",
    path: ["newPassword"],
  })
  .refine((data) => /[0-9]/.test(data.newPassword), {
    message: "New password must contain at least one number.",
    path: ["newPassword"],
  })
  .refine((data) => /[^A-Za-z0-9]/.test(data.newPassword), {
    message: "New password must contain at least one special character.",
    path: ["newPassword"],
  });

export async function changeUserPassword(
  userId: string,
  input: unknown,
  rawMetadata: LoginMetadata = {},
  currentSessionId?: string,
) {
  const data = changePasswordSchema.parse(input);
  const metadata = normalizeMetadata(rawMetadata);

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, passwordHash: true },
  });

  if (!user) {
    throw new Error("USER_NOT_FOUND");
  }

  // Verify current password
  const isCurrentValid = await bcrypt.compare(data.currentPassword, user.passwordHash);
  if (!isCurrentValid) {
    await createLoginRecord(userId, metadata, "INVALID_CURRENT_PASSWORD", false, false);
    const loc = await lookupIpLocation(metadata.ipAddress);
    const agent = parseLoginMetadata(metadata);
    await createSecurityAlert({
      userId,
      type: SecurityEventTypes.PASSWORD_CHANGE_FAILED,
      title: "Failed password change attempt",
      message: "An attempt to change your account password failed because the current password entered was incorrect.",
      ipAddress: metadata.ipAddress,
      browser: agent.browser,
      operatingSystem: agent.operatingSystem,
      deviceType: agent.deviceType,
      city: loc.city,
      state: loc.state,
      country: loc.country,
      deduplicateWithinMs: 5 * 60_000,
    });
    throw new Error("INVALID_CURRENT_PASSWORD");
  }

  // Reject reuse of the current password
  const isSamePassword = await bcrypt.compare(data.newPassword, user.passwordHash);
  if (isSamePassword) {
    throw new Error("CANNOT_REUSE_CURRENT_PASSWORD");
  }

  // Hash new password using 12 rounds
  const newPasswordHash = await bcrypt.hash(data.newPassword, 12);

  // Execute in an atomic transaction:
  // 1. Update user passwordHash
  // 2. Revoke all other active sessions (preserving currentSessionId)
  const now = new Date();
  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: userId },
      data: { passwordHash: newPasswordHash },
    });

    const sessionWhere: { userId: string; revokedAt: null; id?: { not: string } } = {
      userId,
      revokedAt: null,
    };
    if (currentSessionId) {
      sessionWhere.id = { not: currentSessionId };
    }

    await tx.session.updateMany({
      where: sessionWhere,
      data: { revokedAt: now },
    });
  });

  // Record security event
  await createLoginRecord(userId, metadata, "PASSWORD_CHANGED", true, true);

  const loc = await lookupIpLocation(metadata.ipAddress);
  const agent = parseLoginMetadata(metadata);
  await createSecurityAlert({
    userId,
    type: SecurityEventTypes.PASSWORD_CHANGED,
    title: "Password changed successfully",
    message: "Your account password was successfully updated. All other active sessions have been signed out.",
    ipAddress: metadata.ipAddress,
    browser: agent.browser,
    operatingSystem: agent.operatingSystem,
    deviceType: agent.deviceType,
    city: loc.city,
    state: loc.state,
    country: loc.country,
  });

  return { success: true };
}

const forgotPasswordSchema = z.object({
  email: z.string().trim().email("Please provide a valid email address.").max(254),
});

const verifyResetOtpSchema = z.object({
  email: z.string().trim().email("Please provide a valid email address.").max(254),
  code: z.string().trim().regex(/^\d{6}$/, "Verification code must be 6 digits."),
});

const resetPasswordWithTokenSchema = z
  .object({
    resetToken: z.string().min(1, "Reset token is required."),
    newPassword: z.string().min(12, "New password must be at least 12 characters long.").max(72),
    confirmPassword: z.string().min(1, "Confirm password is required."),
  })
  .refine((data) => data.newPassword === data.confirmPassword, {
    message: "New password and confirmation password do not match.",
    path: ["confirmPassword"],
  })
  .refine((data) => /[A-Z]/.test(data.newPassword), {
    message: "New password must contain at least one uppercase letter.",
    path: ["newPassword"],
  })
  .refine((data) => /[a-z]/.test(data.newPassword), {
    message: "New password must contain at least one lowercase letter.",
    path: ["newPassword"],
  })
  .refine((data) => /[0-9]/.test(data.newPassword), {
    message: "New password must contain at least one number.",
    path: ["newPassword"],
  })
  .refine((data) => /[^A-Za-z0-9]/.test(data.newPassword), {
    message: "New password must contain at least one special character.",
    path: ["newPassword"],
  });

export function createPasswordResetToken(userId: string, challengeId: string): string {
  return jwt.sign(
    { sub: userId, cid: challengeId, purpose: "password_reset" },
    getJwtSecret(),
    { expiresIn: "15m" }
  );
}

export function verifyPasswordResetToken(token: string): { userId: string; challengeId: string } {
  try {
    const payload = jwt.verify(token, getJwtSecret()) as {
      sub: string;
      cid: string;
      purpose: string;
    };
    if (payload.purpose !== "password_reset" || !payload.sub || !payload.cid) {
      throw new Error("RESET_TOKEN_INVALID");
    }
    return { userId: payload.sub, challengeId: payload.cid };
  } catch {
    throw new Error("RESET_TOKEN_INVALID");
  }
}

export async function requestPasswordReset(input: unknown, rawMetadata: LoginMetadata = {}) {
  const metadata = normalizeMetadata(rawMetadata);
  const data = forgotPasswordSchema.parse(input);
  const email = data.email.toLowerCase();

  const user = await prisma.user.findUnique({
    where: { email },
    select: { id: true, name: true, email: true },
  });

  const genericResult = {
    sent: true,
    message: "If an account with that email exists, a verification code has been sent.",
    email,
    resendCooldown: 60,
  };

  if (!user) {
    // Keep the unregistered-address path close to the registered path's password
    // hash work so response timing does not trivially disclose account existence.
    await bcrypt.hash("password-reset-request", 12);
    return genericResult;
  }

  const agent = parseLoginMetadata(metadata);
  const now = new Date();

  // Enforce account-level rate limit (max 5 per 15 min)
  const recentOtpCount = await prisma.loginRecord.count({
    where: {
      userId: user.id,
      event: { in: ["PASSWORD_RESET_OTP_SENT", "PASSWORD_RESET_OTP_DELIVERY_FAILED"] },
      createdAt: { gte: new Date(now.getTime() - 15 * 60_000) },
    },
  });
  if (recentOtpCount >= 5) {
    return genericResult;
  }

  // Enforce account-level cooldown (60s)
  const recentOtp = await prisma.loginRecord.findFirst({
    where: {
      userId: user.id,
      event: { in: ["PASSWORD_RESET_OTP_SENT", "PASSWORD_RESET_OTP_DELIVERY_FAILED"] },
      createdAt: { gte: new Date(now.getTime() - 60_000) },
    },
    select: { id: true },
  });
  if (recentOtp) {
    return genericResult;
  }

  const code = crypto.randomInt(0, 1_000_000).toString().padStart(6, "0");
  const expiresAt = new Date(now.getTime() + 10 * 60_000);

  const challenge = await prisma.loginChallenge.create({
    data: {
      userId: user.id,
      codeHash: getLoginOtpHash(code),
      deviceHash: `RESET_PASSWORD:${crypto.randomUUID()}`,
      ipAddress: metadata.ipAddress,
      browser: agent.browser,
      operatingSystem: agent.operatingSystem,
      deviceType: agent.deviceType,
      deviceModel: agent.deviceModel,
      expiresAt,
    },
  });

  try {
    await sendPasswordResetOtp(user.email, user.name, code);
  } catch (error) {
    try {
      await prisma.loginChallenge.delete({ where: { id: challenge.id } });
    } catch (cleanupError) {
      console.error("Failed to remove reset challenge after OTP delivery failed", cleanupError);
    }
    try {
      await createLoginRecord(user.id, metadata, "PASSWORD_RESET_OTP_DELIVERY_FAILED", false, false);
    } catch (recordError) {
      console.error("Failed to record reset OTP delivery failure", recordError);
    }
    // Keep the same response for existing and unknown accounts. The failed
    // delivery is recorded for operators; never disclose whether this address
    // belongs to a Vidora user through the public response.
    return genericResult;
  }

  // Invalidate previous unverified reset challenges
  await prisma.loginChallenge.updateMany({
    where: {
      userId: user.id,
      id: { not: challenge.id },
      deviceHash: { startsWith: "RESET_PASSWORD:" },
      verifiedAt: null,
      expiresAt: { gt: now },
      attempts: { lt: 5 },
    },
    data: { attempts: 5 },
  });

  const loginLocation = await lookupIpLocation(metadata.ipAddress);
  await createLoginRecord(user.id, metadata, "PASSWORD_RESET_OTP_SENT", false, false, loginLocation);

  return genericResult;
}

export async function verifyPasswordResetOtp(input: unknown, rawMetadata: LoginMetadata = {}) {
  const metadata = normalizeMetadata(rawMetadata);
  const data = verifyResetOtpSchema.parse(input);
  const email = data.email.toLowerCase();

  const user = await prisma.user.findUnique({
    where: { email },
    select: { id: true },
  });

  if (!user) {
    throw new Error("OTP_INVALID");
  }

  const now = new Date();
  const challenge = await prisma.loginChallenge.findFirst({
    where: {
      userId: user.id,
      deviceHash: { startsWith: "RESET_PASSWORD:" },
    },
    orderBy: { createdAt: "desc" },
  });

  if (!challenge) {
    throw new Error("OTP_INVALID");
  }

  if (challenge.verifiedAt) {
    throw new Error("OTP_REUSED");
  }

  if (challenge.attempts >= 5) {
    throw new Error("OTP_TOO_MANY_ATTEMPTS");
  }

  if (challenge.expiresAt <= now) {
    throw new Error("OTP_EXPIRED");
  }

  const expected = Buffer.from(challenge.codeHash, "hex");
  const received = Buffer.from(getLoginOtpHash(data.code), "hex");

  if (expected.length !== received.length || !crypto.timingSafeEqual(expected, received)) {
    const failedAttempt = await prisma.loginChallenge.updateMany({
      where: {
        id: challenge.id,
        verifiedAt: null,
        expiresAt: { gt: now },
        attempts: { lt: 5 },
      },
      data: { attempts: { increment: 1 } },
    });
    try {
      await createLoginRecord(user.id, metadata, "PASSWORD_RESET_OTP_FAILED", false, false);
    } catch (error) {
      console.error("Failed to record password reset verification attempt", error);
    }

    if (failedAttempt.count === 0 || challenge.attempts + 1 >= 5) {
      throw new Error("OTP_TOO_MANY_ATTEMPTS");
    }
    throw new Error("OTP_INVALID");
  }

  const resetExpiresAt = new Date(now.getTime() + 15 * 60_000);
  const verified = await prisma.loginChallenge.updateMany({
    where: {
      id: challenge.id,
      userId: user.id,
      deviceHash: { startsWith: "RESET_PASSWORD:" },
      verifiedAt: null,
      expiresAt: { gt: now },
      attempts: { equals: challenge.attempts, lt: 5 },
      codeHash: challenge.codeHash,
    },
    data: { verifiedAt: now, expiresAt: resetExpiresAt },
  });
  if (verified.count !== 1) throw new Error("OTP_REUSED");

  try {
    await createLoginRecord(user.id, metadata, "PASSWORD_RESET_OTP_VERIFIED", true, true);
  } catch (error) {
    console.error("Failed to record password reset verification", error);
  }

  const resetToken = createPasswordResetToken(user.id, challenge.id);
  return {
    verified: true,
    resetToken,
  };
}

export async function resetPasswordWithToken(input: unknown, rawMetadata: LoginMetadata = {}) {
  const metadata = normalizeMetadata(rawMetadata);
  const data = resetPasswordWithTokenSchema.parse(input);
  const { userId, challengeId } = verifyPasswordResetToken(data.resetToken);

  const challenge = await prisma.loginChallenge.findUnique({
    where: { id: challengeId },
  });

  if (!challenge || challenge.userId !== userId) {
    throw new Error("RESET_TOKEN_INVALID");
  }

  if (!challenge.verifiedAt) {
    throw new Error("RESET_TOKEN_UNVERIFIED");
  }

  if (challenge.attempts >= 5) {
    throw new Error("OTP_REUSED");
  }

  const now = new Date();
  if (challenge.expiresAt <= now) {
    throw new Error("RESET_TOKEN_INVALID");
  }

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, passwordHash: true, email: true, name: true },
  });

  if (!user) {
    throw new Error("USER_NOT_FOUND");
  }

  const isSamePassword = await bcrypt.compare(data.newPassword, user.passwordHash);
  if (isSamePassword) {
    throw new Error("CANNOT_REUSE_CURRENT_PASSWORD");
  }

  const newPasswordHash = await bcrypt.hash(data.newPassword, 12);
  await prisma.$transaction(async (tx) => {
    const claimed = await tx.loginChallenge.updateMany({
      where: {
        id: challenge.id,
        userId,
        deviceHash: { startsWith: "RESET_PASSWORD:" },
        verifiedAt: { not: null },
        expiresAt: { gt: now },
        attempts: { equals: challenge.attempts, lt: 5 },
      },
      data: { attempts: 5, expiresAt: now },
    });
    if (claimed.count !== 1) throw new Error("OTP_REUSED");

    await tx.user.update({
      where: { id: userId },
      data: { passwordHash: newPasswordHash },
    });

    await tx.session.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: now },
    });

  });

  try {
    await createLoginRecord(userId, metadata, "PASSWORD_RESET_SUCCESS", true, true);
  } catch (error) {
    console.error("Failed to record password reset event", error);
  }

  const loc = await lookupIpLocation(metadata.ipAddress);
  const agent = parseLoginMetadata(metadata);
  await createSecurityAlert({
    userId,
    type: SecurityEventTypes.PASSWORD_CHANGED,
    title: "Password reset completed",
    message: "Your Vidora account password was successfully reset via email verification. All other active sessions have been signed out.",
    ipAddress: metadata.ipAddress,
    browser: agent.browser,
    operatingSystem: agent.operatingSystem,
    deviceType: agent.deviceType,
    city: loc.city,
    state: loc.state,
    country: loc.country,
  });

  return { success: true };
}
