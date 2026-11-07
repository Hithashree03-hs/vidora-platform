import { describe, expect, it } from "vitest";
import { getSafeIceServers, hasTurnRelay } from "./callIceConfiguration";

describe("call ICE configuration", () => {
  it("keeps a public STUN fallback when no TURN settings are returned", () => {
    expect(getSafeIceServers(undefined, "stun:stun.example.test:3478")).toEqual([{ urls: "stun:stun.example.test:3478" }]);
    expect(hasTurnRelay(getSafeIceServers([]))).toBe(false);
  });

  it("accepts TURN relay URLs only when the authenticated response includes credentials", () => {
    const servers = getSafeIceServers([
      { urls: ["turn:relay.example.test:3478?transport=udp", "turns:relay.example.test:5349?transport=tcp"], username: "short-lived-user", credential: "short-lived-secret" },
      { urls: "turn:missing-credentials.example.test:3478" },
      { urls: "https://not-an-ice-server.example.test" },
    ]);
    expect(servers).toEqual([
      { urls: "stun:stun.l.google.com:19302" },
      { urls: ["turn:relay.example.test:3478?transport=udp", "turns:relay.example.test:5349?transport=tcp"], username: "short-lived-user", credential: "short-lived-secret" },
    ]);
    expect(hasTurnRelay(servers)).toBe(true);
  });

  it("rejects invalid STUN fallbacks and keeps the safe default", () => {
    expect(getSafeIceServers(null, "https://attacker.example.test")).toEqual([{ urls: "stun:stun.l.google.com:19302" }]);
  });
});
