export type LocationResult = {
  city?: string;
  state?: string;
  country?: string;
};

// In-memory cache for IP locations: IP -> { location, expiresAt }
const locationCache = new Map<string, { location: LocationResult; expiresAt: number }>();
const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const MAX_CACHE_SIZE = 1000;

export function clearGeolocationCache(): void {
  locationCache.clear();
}

export function isPrivateOrLocalIp(ip: string | undefined | null): boolean {
  if (!ip || typeof ip !== "string") return true;
  const trimmed = ip.trim();
  if (
    trimmed === "::1" ||
    trimmed === "127.0.0.1" ||
    trimmed === "localhost" ||
    trimmed === "::ffff:127.0.0.1" ||
    trimmed === "unknown"
  ) {
    return true;
  }
  const ipv4 = trimmed.startsWith("::ffff:") ? trimmed.slice(7) : trimmed;
  if (/^10\./.test(ipv4)) return true;
  if (/^192\.168\./.test(ipv4)) return true;
  if (/^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(ipv4)) return true;
  if (/^169\.254\./.test(ipv4)) return true;
  if (/^fe80:/i.test(trimmed)) return true;
  if (/^fc00:/i.test(trimmed) || /^fd00:/i.test(trimmed)) return true;
  if (!/^(?:\d{1,3}\.){3}\d{1,3}$/.test(ipv4) && !trimmed.includes(":")) {
    return true; // Malformed / non-IP address
  }
  return false;
}

export async function lookupIpLocation(
  ipAddress?: string | null,
  options?: { timeoutMs?: number; providerUrl?: string; apiKey?: string },
): Promise<LocationResult> {
  if (!ipAddress || isPrivateOrLocalIp(ipAddress)) {
    return {};
  }

  const cleanIp = ipAddress.trim();

  // Check in-memory cache
  const cached = locationCache.get(cleanIp);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.location;
  }

  const providerUrl = options?.providerUrl ?? process.env.GEOLOCATION_API_URL;
  if (!providerUrl) {
    // If provider is not configured, gracefully return empty location (best effort)
    return {};
  }

  const apiKey = options?.apiKey ?? process.env.GEOLOCATION_API_KEY ?? "";
  const timeoutMs = options?.timeoutMs ?? 2_000;

  try {
    const url = providerUrl
      .replace("{ip}", encodeURIComponent(cleanIp))
      .replace("{key}", encodeURIComponent(apiKey));

    const response = await fetch(url, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
    });

    if (!response.ok) {
      return {};
    }

    const data = (await response.json()) as Record<string, unknown>;

    const city = typeof data.city === "string" ? data.city
      : typeof data.cityName === "string" ? data.cityName : undefined;

    const state = typeof data.state === "string" ? data.state
      : typeof data.regionName === "string" ? data.regionName
      : typeof data.region === "string" ? data.region
      : typeof data.region_name === "string" ? data.region_name : undefined;

    const country = typeof data.country === "string" ? data.country
      : typeof data.countryName === "string" ? data.countryName
      : typeof data.country_name === "string" ? data.country_name : undefined;

    const location: LocationResult = { city, state, country };

    // Evict oldest if cache limit reached
    if (locationCache.size >= MAX_CACHE_SIZE) {
      const oldestKey = locationCache.keys().next().value;
      if (oldestKey) locationCache.delete(oldestKey);
    }
    locationCache.set(cleanIp, { location, expiresAt: Date.now() + CACHE_TTL_MS });

    return location;
  } catch {
    // Geolocation is best-effort and must never disrupt login
    return {};
  }
}
