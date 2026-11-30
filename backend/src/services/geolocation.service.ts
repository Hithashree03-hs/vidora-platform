import net from "node:net";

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

function stripOptionalPort(raw: string): string {
  const bracketed = raw.match(/^\[([^\]]+)\](?::\d+)?$/u);
  if (bracketed && net.isIPv6(bracketed[1])) return bracketed[1];
  const ipv4Port = raw.match(/^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/u);
  if (ipv4Port && net.isIPv4(ipv4Port[1])) return ipv4Port[1];
  return raw;
}

function parseIpv6Side(side: string): number[] | null {
  if (!side) return [];
  const parts = side.split(":");
  const hextets: number[] = [];
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    if (part.includes(".")) {
      if (i !== parts.length - 1 || !net.isIPv4(part)) return null;
      const octets = part.split(".").map((octet) => Number(octet));
      hextets.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
    } else {
      if (!/^[0-9a-f]{1,4}$/iu.test(part)) return null;
      hextets.push(Number.parseInt(part, 16));
    }
  }
  return hextets;
}

function parseIpv6ToHextets(rawIpv6: string): number[] | null {
  if (!net.isIPv6(rawIpv6)) return null;
  const halves = rawIpv6.split("::");
  if (halves.length > 2) return null;
  const left = parseIpv6Side(halves[0]);
  if (!left) return null;
  if (halves.length === 1) {
    return left.length === 8 ? left : null;
  }
  const right = parseIpv6Side(halves[1]);
  if (!right) return null;
  const missingZeros = 8 - left.length - right.length;
  if (missingZeros < 1) return null;
  return [...left, ...Array<number>(missingZeros).fill(0), ...right];
}

function formatCanonicalIpv6(hextets: number[]): string {
  const isIpv4Mapped =
    hextets[0] === 0 &&
    hextets[1] === 0 &&
    hextets[2] === 0 &&
    hextets[3] === 0 &&
    hextets[4] === 0 &&
    hextets[5] === 0xffff;
  if (isIpv4Mapped) {
    return `${hextets[6] >> 8}.${hextets[6] & 0xff}.${hextets[7] >> 8}.${hextets[7] & 0xff}`;
  }

  let bestStart = -1;
  let bestLength = 0;
  let currentStart = -1;
  let currentLength = 0;
  for (let i = 0; i < hextets.length; i += 1) {
    if (hextets[i] === 0) {
      if (currentStart === -1) currentStart = i;
      currentLength += 1;
      if (currentLength > bestLength) {
        bestStart = currentStart;
        bestLength = currentLength;
      }
    } else {
      currentStart = -1;
      currentLength = 0;
    }
  }

  if (bestLength < 2) {
    return hextets.map((hextet) => hextet.toString(16)).join(":");
  }

  const left = hextets.slice(0, bestStart).map((hextet) => hextet.toString(16)).join(":");
  const right = hextets.slice(bestStart + bestLength).map((hextet) => hextet.toString(16)).join(":");
  return `${left}::${right}`;
}

/**
 * Normalizes valid IPv4, IPv4-mapped IPv6 (`::ffff:x.x.x.x`), and IPv6
 * addresses to a canonical RFC-consistent form without altering network scope.
 * Returns `null` for empty, unknown, zone-scoped, or malformed non-IP values.
 */
export function normalizeIpAddress(ipAddress?: string | null): string | null {
  if (!ipAddress || typeof ipAddress !== "string") return null;
  const trimmed = ipAddress.trim();
  if (!trimmed || trimmed.toLowerCase() === "unknown") return null;
  const candidate = stripOptionalPort(trimmed);
  if (net.isIPv4(candidate)) return candidate;
  const hextets = parseIpv6ToHextets(candidate);
  if (hextets) return formatCanonicalIpv6(hextets);
  return null;
}

/**
 * Returns representation-equivalent forms for the exact same single host IP
 * (e.g., `203.0.113.10` and `::ffff:203.0.113.10`) for backward-compatible lookups.
 */
export function getEquivalentIpRepresentations(ipAddress?: string | null): string[] {
  const canonical = normalizeIpAddress(ipAddress);
  if (!canonical) return [];
  const representations = new Set<string>([canonical]);
  const trimmed = ipAddress?.trim();
  if (trimmed && trimmed.toLowerCase() !== "unknown") {
    const candidate = stripOptionalPort(trimmed);
    if (net.isIP(candidate)) representations.add(candidate);
  }
  if (net.isIPv4(canonical)) {
    representations.add(`::ffff:${canonical}`);
  }
  return [...representations];
}

export function isPrivateOrLocalIp(ip: string | undefined | null): boolean {
  const normalized = normalizeIpAddress(ip);
  if (!normalized) return true;
  if (normalized === "::1" || normalized === "127.0.0.1") {
    return true;
  }
  if (/^127\./.test(normalized)) return true;
  if (/^10\./.test(normalized)) return true;
  if (/^192\.168\./.test(normalized)) return true;
  if (/^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(normalized)) return true;
  if (/^169\.254\./.test(normalized)) return true;
  if (/^fe80:/i.test(normalized)) return true;
  if (/^fc00:/i.test(normalized) || /^fd00:/i.test(normalized)) return true;
  if (!net.isIP(normalized)) {
    return true; // Malformed / non-IP address
  }
  return false;
}

export async function lookupIpLocation(
  ipAddress?: string | null,
  options?: { timeoutMs?: number; providerUrl?: string; apiKey?: string },
): Promise<LocationResult> {
  const cleanIp = normalizeIpAddress(ipAddress);
  if (!cleanIp || isPrivateOrLocalIp(cleanIp)) {
    return {};
  }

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
