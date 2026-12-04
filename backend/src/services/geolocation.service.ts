import net from "node:net";

/**
 * Official Cloudflare edge proxy IPv4 and IPv6 CIDR ranges published at:
 * - https://www.cloudflare.com/ips-v4
 * - https://www.cloudflare.com/ips-v6
 * Retrieved directly on 2026-12-01.
 */
export const CLOUDFLARE_PROXY_CIDRS = [
  "173.245.48.0/20",
  "103.21.244.0/22",
  "103.22.200.0/22",
  "103.31.4.0/22",
  "141.101.64.0/18",
  "108.162.192.0/18",
  "190.93.240.0/20",
  "188.114.96.0/20",
  "197.234.240.0/22",
  "198.41.128.0/17",
  "162.158.0.0/15",
  "104.16.0.0/13",
  "104.24.0.0/14",
  "172.64.0.0/13",
  "131.0.72.0/22",
  "2400:cb00::/32",
  "2606:4700::/32",
  "2803:f800::/32",
  "2405:b500::/32",
  "2405:8100::/32",
  "2a06:98c0::/29",
  "2c0f:f248::/32",
] as const;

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

export function maskIpAddress(ipAddress?: string | null): string | null {
  const canonical = normalizeIpAddress(ipAddress);
  if (!canonical) return null;
  if (net.isIPv4(canonical)) {
    const parts = canonical.split(".");
    return `${parts[0]}.${parts[1]}.${parts[2]}.*`;
  }
  if (canonical === "::" || canonical === "::1") {
    return "::*";
  }
  const hextets = parseIpv6ToHextets(canonical);
  if (!hextets) return null;
  const prefix = hextets.slice(0, 3).map((part) => part.toString(16));
  while (prefix.length > 2 && prefix[prefix.length - 1] === "0") {
    prefix.pop();
  }
  return `${prefix.join(":")}::*`;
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
  if (/^fe[89ab][0-9a-f]:/i.test(normalized)) return true;
  if (/^f[cd][0-9a-f]{2}:/i.test(normalized)) return true;
  if (!net.isIP(normalized)) {
    return true; // Malformed / non-IP address
  }
  return false;
}

function parseIpv4ToUint32(ipv4: string): number | null {
  if (!net.isIPv4(ipv4)) return null;
  const octets = ipv4.split(".").map((part) => Number(part));
  return (((octets[0] << 24) | (octets[1] << 16) | (octets[2] << 8) | octets[3]) >>> 0);
}

function matchesIpv4Cidr(ipUint32: number, networkUint32: number, prefix: number): boolean {
  if (prefix < 0 || prefix > 32) return false;
  if (prefix === 0) return true;
  const mask = (0xffffffff << (32 - prefix)) >>> 0;
  return (ipUint32 & mask) === (networkUint32 & mask);
}

function matchesIpv6Cidr(ipHextets: number[], netHextets: number[], prefix: number): boolean {
  if (prefix < 0 || prefix > 128) return false;
  const fullHextets = Math.floor(prefix / 16);
  const remainingBits = prefix % 16;
  for (let i = 0; i < fullHextets; i += 1) {
    if (ipHextets[i] !== netHextets[i]) return false;
  }
  if (remainingBits > 0) {
    const mask = (0xffff << (16 - remainingBits)) & 0xffff;
    if ((ipHextets[fullHextets] & mask) !== (netHextets[fullHextets] & mask)) return false;
  }
  return true;
}

const parsedCloudflareIpv4Cidrs: Array<{ network: number; prefix: number }> = [];
const parsedCloudflareIpv6Cidrs: Array<{ network: number[]; prefix: number }> = [];

for (const cidr of CLOUDFLARE_PROXY_CIDRS) {
  const [networkStr, prefixStr] = cidr.split("/", 2);
  const prefix = Number(prefixStr);
  const ipv4Uint32 = parseIpv4ToUint32(networkStr);
  if (ipv4Uint32 !== null) {
    parsedCloudflareIpv4Cidrs.push({ network: ipv4Uint32, prefix });
    continue;
  }
  const ipv6Hextets = parseIpv6ToHextets(networkStr);
  if (ipv6Hextets) {
    parsedCloudflareIpv6Cidrs.push({ network: ipv6Hextets, prefix });
  }
}

const CGNAT_NETWORK_UINT32 = parseIpv4ToUint32("100.64.0.0")!;

/**
 * Returns true if the normalized single-host IP belongs to Cloudflare's
 * documented edge proxy ranges. Strictly for proxy-chain inspection, never as
 * an authentication bypass.
 */
export function isCloudflareProxyIp(ipAddress?: string | null): boolean {
  const normalized = normalizeIpAddress(ipAddress);
  if (!normalized) return false;
  const ipv4Uint32 = parseIpv4ToUint32(normalized);
  if (ipv4Uint32 !== null) {
    return parsedCloudflareIpv4Cidrs.some((entry) =>
      matchesIpv4Cidr(ipv4Uint32, entry.network, entry.prefix));
  }
  const ipv6Hextets = parseIpv6ToHextets(normalized);
  if (ipv6Hextets) {
    return parsedCloudflareIpv6Cidrs.some((entry) =>
      matchesIpv6Cidr(ipv6Hextets, entry.network, entry.prefix));
  }
  return false;
}

export type ProxyDiagnosticIpClass =
  | "missing"
  | "invalid"
  | "loopback"
  | "private"
  | "cgnat"
  | "cloudflare"
  | "public";

/**
 * Classifies an IP string into non-identifying network roles for privacy-safe
 * proxy-chain diagnostics without logging raw addresses.
 */
export function classifyProxyDiagnosticIp(ipAddress?: string | null): ProxyDiagnosticIpClass {
  if (!ipAddress || typeof ipAddress !== "string" || !ipAddress.trim()) {
    return "missing";
  }
  const normalized = normalizeIpAddress(ipAddress);
  if (!normalized) return "invalid";
  if (normalized === "::1" || /^127\./.test(normalized)) return "loopback";
  if (isPrivateOrLocalIp(normalized)) return "private";
  const ipv4Uint32 = parseIpv4ToUint32(normalized);
  if (ipv4Uint32 !== null && matchesIpv4Cidr(ipv4Uint32, CGNAT_NETWORK_UINT32, 10)) {
    return "cgnat";
  }
  if (isCloudflareProxyIp(normalized)) return "cloudflare";
  return "public";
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
