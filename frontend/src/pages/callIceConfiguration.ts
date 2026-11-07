const DEFAULT_STUN_URL = "stun:stun.l.google.com:19302";
const ICE_URL_PATTERN = /^(?:stun|stuns|turn|turns):[^\s,]+$/iu;

export function getSafeIceServers(value: unknown, fallbackStunUrl = DEFAULT_STUN_URL): RTCIceServer[] {
  const safeFallback = /^stuns?:[^\s,]+$/iu.test(fallbackStunUrl) ? fallbackStunUrl : DEFAULT_STUN_URL;
  const result: RTCIceServer[] = [{ urls: safeFallback }];
  if (!Array.isArray(value)) return result;

  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const server = item as { urls?: unknown; username?: unknown; credential?: unknown };
    const urls = (Array.isArray(server.urls) ? server.urls : [server.urls])
      .filter((url): url is string => typeof url === "string" && ICE_URL_PATTERN.test(url));
    const stunUrls = urls.filter((url) => /^stuns?:/iu.test(url));
    const turnUrls = urls.filter((url) => /^turns?:/iu.test(url));
    if (stunUrls.length) result.push({ urls: stunUrls });
    if (turnUrls.length && typeof server.username === "string" && server.username.length > 0 && typeof server.credential === "string" && server.credential.length > 0) {
      result.push({ urls: turnUrls, username: server.username, credential: server.credential });
    }
  }
  return result;
}

export function hasTurnRelay(iceServers: RTCIceServer[]): boolean {
  return iceServers.some((server) => {
    const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
    return urls.some((url) => typeof url === "string" && /^turns?:/iu.test(url));
  });
}
