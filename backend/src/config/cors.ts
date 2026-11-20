const DEVELOPMENT_ORIGINS = ["http://localhost:5173", "http://localhost:5174"] as const;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

export function resolveCorsOrigins(frontendUrl: string | undefined, nodeEnv: string | undefined): string[] {
  const configuredUrl = frontendUrl?.trim();
  const production = nodeEnv?.trim().toLowerCase() === "production";

  if (!production) {
    return [...new Set([...(configuredUrl ? [configuredUrl] : []), ...DEVELOPMENT_ORIGINS])];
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

  return [parsed.origin];
}
