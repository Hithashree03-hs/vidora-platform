const DEVELOPMENT_ORIGINS = ["http://localhost:5173", "http://localhost:5174"] as const;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

function parseAdditionalProductionOrigins(rawUrls: string | undefined): string[] {
  if (!rawUrls?.trim()) return [];
  return rawUrls
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      let parsed: URL;
      try {
        parsed = new URL(entry);
      } catch {
        throw new Error("FRONTEND_URLS must contain valid HTTPS frontend origins in production.");
      }
      if (
        parsed.protocol !== "https:" ||
        LOCAL_HOSTS.has(parsed.hostname.toLowerCase()) ||
        parsed.username ||
        parsed.password ||
        parsed.pathname !== "/" ||
        parsed.search ||
        parsed.hash
      ) {
        throw new Error("FRONTEND_URLS must contain public HTTPS origins without credentials, path, query, or fragment in production.");
      }
      return parsed.origin;
    });
}

function parseDevelopmentOrigins(rawUrls: string | undefined): string[] {
  if (!rawUrls?.trim()) return [];
  return rawUrls
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      try {
        const parsed = new URL(entry);
        return parsed.origin !== "null" ? parsed.origin : entry;
      } catch {
        return entry;
      }
    });
}

function isLocalLoopbackOrigin(origin: string): boolean {
  try {
    const parsed = new URL(origin);
    const normalizedHost = parsed.hostname.replace(/^\[|\]$/gu, "").toLowerCase();
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && LOCAL_HOSTS.has(normalizedHost);
  } catch {
    return false;
  }
}

export function resolveCorsOrigins(
  frontendUrl: string | undefined,
  nodeEnv: string | undefined,
  additionalFrontendUrls?: string,
): string[] {
  const configuredUrl = frontendUrl?.trim();
  const production = nodeEnv?.trim().toLowerCase() === "production";

  if (!production) {
    const configuredList = [
      ...parseDevelopmentOrigins(configuredUrl),
      ...parseDevelopmentOrigins(additionalFrontendUrls),
    ];
    return [...new Set([...configuredList, ...DEVELOPMENT_ORIGINS])];
  }

  if (!configuredUrl) {
    throw new Error("FRONTEND_URL must be set to the HTTPS frontend origin in production.");
  }

  let parsed: URL;
  try {
    parsed = new URL(configuredUrl);
  } catch {
    throw new Error("FRONTEND_URL must be a valid HTTPS frontend origin in production.");
  }

  if (
    parsed.protocol !== "https:" ||
    LOCAL_HOSTS.has(parsed.hostname.toLowerCase()) ||
    parsed.username ||
    parsed.password ||
    parsed.pathname !== "/" ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error("FRONTEND_URL must be a public HTTPS origin without credentials, path, query, or fragment in production.");
  }

  return [...new Set([parsed.origin, ...parseAdditionalProductionOrigins(additionalFrontendUrls)])];
}

export function isCorsOriginAllowed(
  origin: string | undefined,
  allowedOrigins: readonly string[],
  nodeEnv: string | undefined,
): boolean {
  if (!origin) return true;
  let normalizedOrigin = origin.trim();
  try {
    const parsed = new URL(normalizedOrigin);
    if (parsed.origin !== "null") normalizedOrigin = parsed.origin;
  } catch {
    return false;
  }

  if (allowedOrigins.includes(normalizedOrigin)) return true;

  const production = nodeEnv?.trim().toLowerCase() === "production";
  if (!production && isLocalLoopbackOrigin(normalizedOrigin)) {
    return true;
  }

  return false;
}

export function createCorsOriginValidator(
  frontendUrl: string | undefined,
  nodeEnv: string | undefined,
  additionalFrontendUrls?: string,
): (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => void {
  const allowedOrigins = resolveCorsOrigins(frontendUrl, nodeEnv, additionalFrontendUrls);
  return (origin, callback) => {
    callback(null, isCorsOriginAllowed(origin, allowedOrigins, nodeEnv));
  };
}
