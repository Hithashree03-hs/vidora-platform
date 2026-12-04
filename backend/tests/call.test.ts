import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCipheriv, createHmac, randomBytes } from "node:crypto";

const { prismaMock } = vi.hoisted(() => ({ prismaMock: { user: { findUnique: vi.fn() } } }));
vi.mock("../src/config/prisma.js", () => ({ default: { user: prismaMock.user } }));

import { buildMeetingInvitationLink, createMeeting, generateParticipantMeetingToken, getCallIceConfig, getCallSignals, getMeetingState, hostControl, joinMeeting, leaveMeeting, sendCallSignal, setParticipantScreenSharing, touchParticipantActivity } from "../src/services/call.service.js";

function encryptedChat(plaintext: string): string {
  const key = randomBytes(32);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final(), cipher.getAuthTag()]);
  return `enc:v1:${Buffer.concat([iv, ciphertext]).toString("base64url")}`;
}

const originalParticipantTimeout = process.env.CALL_PARTICIPANT_TIMEOUT_MS;
const originalCallStunUrl = process.env.CALL_STUN_URL;
const originalTurnUrls = process.env.TURN_URLS;
const originalTurnSharedSecret = process.env.TURN_SHARED_SECRET;

beforeEach(() => {
  vi.clearAllMocks();
  process.env.CALL_PARTICIPANT_TIMEOUT_MS = "30000";
  delete process.env.CALL_STUN_URL;
  delete process.env.TURN_URLS;
  delete process.env.TURN_SHARED_SECRET;
  prismaMock.user.findUnique.mockResolvedValue({ name: "Participant" });
});

afterEach(() => {
  vi.useRealTimers();
  if (originalParticipantTimeout === undefined) delete process.env.CALL_PARTICIPANT_TIMEOUT_MS;
  else process.env.CALL_PARTICIPANT_TIMEOUT_MS = originalParticipantTimeout;
  if (originalCallStunUrl === undefined) delete process.env.CALL_STUN_URL;
  else process.env.CALL_STUN_URL = originalCallStunUrl;
  if (originalTurnUrls === undefined) delete process.env.TURN_URLS;
  else process.env.TURN_URLS = originalTurnUrls;
  if (originalTurnSharedSecret === undefined) delete process.env.TURN_SHARED_SECRET;
  else process.env.TURN_SHARED_SECRET = originalTurnSharedSecret;
});

describe("call signal permissions", () => {
  it("builds production invitation links on the canonical Vercel frontend", () => {
    const previousNodeEnv = process.env.NODE_ENV;
    const previousFrontendUrl = process.env.FRONTEND_URL;
    try {
      process.env.NODE_ENV = "production";
      process.env.FRONTEND_URL = "http://127.0.0.1:5173";
      expect(buildMeetingInvitationLink("ROOM-42")).toBe(
        "https://vidora-platform-umber.vercel.app/?meeting=ROOM-42",
      );
    } finally {
      if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previousNodeEnv;
      if (previousFrontendUrl === undefined) delete process.env.FRONTEND_URL;
      else process.env.FRONTEND_URL = previousFrontendUrl;
    }
  });

  it("allows only the host to send mute requests", async () => {
    const room = await createMeeting("host", "Test meeting");
    await joinMeeting("guest", room.id);

    expect(() => sendCallSignal("guest", room.id, "host", "MUTE_REQUEST", {}))
      .toThrowError("Only the host or a co-host can request that a participant mute.");
    expect(sendCallSignal("host", room.id, "guest", "MUTE_REQUEST", {})).toEqual({ sent: true });
  });

  it("transfers host permissions when the host leaves", async () => {
    const room = await createMeeting("host", "Test meeting");
    await joinMeeting("guest", room.id);
    await leaveMeeting("host", room.id);

    expect(await hostControl("guest", room.id, "LOCK")).toMatchObject({ locked: true });
    await expect(hostControl("host", room.id, "UNLOCK")).rejects.toThrowError("Join this meeting first.");
  });

  it("keeps removed participants out while allowing them to receive the removal signal", async () => {
    const room = await createMeeting("host", "Test meeting");
    await joinMeeting("guest", room.id);
    await hostControl("host", room.id, "REMOVE", "guest");

    expect(getCallSignals("guest", room.id, 0).map((signal) => signal.kind)).toContain("REMOVED");
    await expect(joinMeeting("guest", room.id)).rejects.toMatchObject({ statusCode: 403 });
  });

  it("delivers the meeting-ended signal during the room cleanup grace period and blocks further joins", async () => {
    const room = await createMeeting("host", "Test meeting");
    await joinMeeting("guest", room.id);
    await hostControl("host", room.id, "END");

    expect(getCallSignals("guest", room.id, 0).map((signal) => signal.kind)).toContain("MEETING_ENDED");
    await expect(joinMeeting("new-guest", room.id)).rejects.toMatchObject({ statusCode: 410 });
    expect(() => sendCallSignal("host", room.id, "guest", "CHAT", { text: "after end" })).toThrowError("This meeting has ended.");
  });

  it("renews participant presence from the authenticated signal poll and tolerates brief interruptions", async () => {
    vi.useFakeTimers();
    const room = await createMeeting("host", "Presence test");
    await joinMeeting("guest", room.id);

    await vi.advanceTimersByTimeAsync(20_000);
    getCallSignals("host", room.id, 0);
    getCallSignals("guest", room.id, 0);
    await vi.advanceTimersByTimeAsync(20_000);
    getCallSignals("host", room.id, 0);
    getCallSignals("guest", room.id, 0);

    expect(getMeetingState("host", room.id).participants.map((participant) => participant.userId).sort()).toEqual(["guest", "host"]);
  });

  it("expires a stale participant after the configured lease and broadcasts the departure", async () => {
    vi.useFakeTimers();
    const room = await createMeeting("host", "Presence expiry test");
    await joinMeeting("guest", room.id);
    await vi.advanceTimersByTimeAsync(20_000);
    getCallSignals("host", room.id, 0);
    await vi.advanceTimersByTimeAsync(10_001);

    expect(getMeetingState("host", room.id).participants.map((participant) => participant.userId)).toEqual(["host"]);
    expect(getCallSignals("host", room.id, 0).map((signal) => signal.kind)).toContain("PARTICIPANT_LEFT");
    expect(() => getCallSignals("guest", room.id, 0)).toThrowError("Join this meeting first.");
  });

  it("keeps one participant entry and broadcasts each same-user refresh so peers renegotiate", async () => {
    const room = await createMeeting("host", "Refresh test");
    const firstJoin = await joinMeeting("guest", room.id);
    sendCallSignal("host", room.id, "guest", "CHAT", { text: encryptedChat("old session") });
    const refreshed = await joinMeeting("guest", room.id);

    expect(refreshed.participants.filter((participant) => participant.userId === "guest")).toHaveLength(1);
    expect(refreshed.signalCursor).toBeGreaterThan(firstJoin.signalCursor ?? 0);
    expect(getCallSignals("host", room.id, firstJoin.signalCursor ?? 0).map((signal) => signal.kind)).toContain("PARTICIPANT_JOINED");
    expect(getCallSignals("guest", room.id, refreshed.signalCursor ?? 0)).toEqual([]);
  });

  it("keeps the authoritative room start timestamp stable across joins and refreshes", async () => {
    vi.useFakeTimers();
    const room = await createMeeting("host", "Stable duration");
    const initialStartedAt = room.startedAt;
    await vi.advanceTimersByTimeAsync(12_000);
    const firstJoin = await joinMeeting("guest", room.id);
    await vi.advanceTimersByTimeAsync(8_000);
    const refreshedJoin = await joinMeeting("guest", room.id);

    expect(firstJoin.startedAt).toBe(initialStartedAt);
    expect(refreshedJoin.startedAt).toBe(initialStartedAt);
    expect(getMeetingState("guest", room.id).startedAt).toBe(initialStartedAt);
  });

  it("returns TURN credentials only to current room members and limits their lifetime", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-21T12:00:00.000Z"));
    const room = await createMeeting("host", "ICE configuration");
    await joinMeeting("guest", room.id);
    process.env.CALL_STUN_URL = "stuns:stun.example.test:5349";
    process.env.TURN_URLS = "turn:relay.example.test:3478?transport=udp, turns:relay.example.test:5349?transport=tcp, https://not-a-turn.example.test";
    process.env.TURN_SHARED_SECRET = "test-only-shared-secret-for-call-tests";

    expect(() => getCallIceConfig("outsider", room.id)).toThrowError("Join this meeting first.");
    const config = getCallIceConfig("guest", room.id);
    expect(config.iceServers[0]).toEqual({ urls: "stuns:stun.example.test:5349" });
    expect(config.iceServers).toHaveLength(2);
    const relay = config.iceServers[1] as { urls: string[]; username: string; credential: string };
    const expiresAt = Number(relay.username.split(":")[0]);
    expect(relay.urls).toEqual(["turn:relay.example.test:3478?transport=udp", "turns:relay.example.test:5349?transport=tcp"]);
    expect(expiresAt).toBe(Math.floor(Date.now() / 1000) + 3600);
    expect(relay.username.endsWith(":guest")).toBe(true);
    expect(relay.credential).toBe(createHmac("sha1", "test-only-shared-secret-for-call-tests").update(relay.username).digest("base64"));
    expect(JSON.stringify(config)).not.toContain("test-only-shared-secret-for-call-tests");
  });

  it("keeps the public STUN fallback when TURN credentials are incomplete", async () => {
    const room = await createMeeting("host", "ICE fallback");
    process.env.TURN_URLS = "turn:relay.example.test:3478";

    expect(getCallIceConfig("host", room.id).iceServers).toEqual([{ urls: "stun:stun.l.google.com:19302" }]);
  });

  it("transfers host authority when the host lease expires while another participant remains active", async () => {
    vi.useFakeTimers();
    const room = await createMeeting("host", "Host lease test");
    await joinMeeting("guest", room.id);
    await vi.advanceTimersByTimeAsync(20_000);
    getCallSignals("guest", room.id, 0);
    await vi.advanceTimersByTimeAsync(10_001);

    const state = getMeetingState("guest", room.id);
    expect(state.hostId).toBe("guest");
    expect(state.host).toBe(true);
    expect(await hostControl("guest", room.id, "LOCK")).toMatchObject({ locked: true });
    expect(getCallSignals("guest", room.id, 0).map((signal) => signal.kind)).toContain("HOST_CHANGED");
  });

  it("lets a participant reclaim an empty room after expiry without duplicating them", async () => {
    vi.useFakeTimers();
    const room = await createMeeting("host", "Empty room recovery");
    await vi.advanceTimersByTimeAsync(30_001);

    const recovered = await joinMeeting("host", room.id);
    expect(recovered.host).toBe(true);
    expect(recovered.participants.map((participant) => participant.userId)).toEqual(["host"]);
  });

  it("lets only the current host assign or revoke a co-host", async () => {
    const room = await createMeeting("host", "Co-host assignment");
    await joinMeeting("cohost", room.id);
    await joinMeeting("guest", room.id);

    expect((await hostControl("host", room.id, "ASSIGN_COHOST", "cohost")).coHostUserIds).toContain("cohost");
    await expect(hostControl("guest", room.id, "ASSIGN_COHOST", "guest")).rejects.toThrowError("Only the host can manage this meeting.");
    await expect(hostControl("cohost", room.id, "REVOKE_COHOST", "guest")).rejects.toThrowError("Only the host can manage this meeting.");
    await expect(hostControl("cohost", room.id, "END")).rejects.toThrowError("Only the host can manage this meeting.");
    await hostControl("host", room.id, "RESTRICT_SCREEN_SHARING");
    setParticipantScreenSharing("cohost", room.id, true);
    expect((await hostControl("host", room.id, "REVOKE_COHOST", "cohost")).coHostUserIds).not.toContain("cohost");
    expect(getCallSignals("cohost", room.id, 0).map((signal) => signal.kind)).toContain("SCREEN_SHARE_STOP");
  });

  it("promotes an active co-host first when the host leaves", async () => {
    const room = await createMeeting("host", "Co-host transfer");
    await joinMeeting("guest", room.id);
    await joinMeeting("cohost", room.id);
    await hostControl("host", room.id, "ASSIGN_COHOST", "cohost");
    await leaveMeeting("host", room.id);

    const state = getMeetingState("cohost", room.id);
    expect(state.hostId).toBe("cohost");
    expect(state.host).toBe(true);
    expect(state.coHostUserIds).not.toContain("cohost");
    expect((await hostControl("cohost", room.id, "ASSIGN_COHOST", "guest")).coHostUserIds).toContain("guest");
  });

  it("promotes an active co-host when the host lease expires", async () => {
    vi.useFakeTimers();
    const room = await createMeeting("host", "Co-host expiry transfer");
    await joinMeeting("cohost", room.id);
    await joinMeeting("guest", room.id);
    await hostControl("host", room.id, "ASSIGN_COHOST", "cohost");
    await vi.advanceTimersByTimeAsync(20_000);
    getCallSignals("cohost", room.id, 0);
    getCallSignals("guest", room.id, 0);
    await vi.advanceTimersByTimeAsync(10_001);

    const state = getMeetingState("cohost", room.id);
    expect(state.hostId).toBe("cohost");
    expect(state.host).toBe(true);
    expect(state.coHostUserIds).not.toContain("cohost");
  });

  it("blocks participant chat at the service boundary and restores it when allowed", async () => {
    const room = await createMeeting("host", "Chat restriction");
    await joinMeeting("cohost", room.id);
    await joinMeeting("guest", room.id);
    await hostControl("host", room.id, "ASSIGN_COHOST", "cohost");
    await hostControl("host", room.id, "RESTRICT_CHAT");

    expect(() => sendCallSignal("guest", room.id, "host", "CHAT", { text: encryptedChat("blocked") })).toThrowError("The host has disabled participant chat in this meeting.");
    expect(sendCallSignal("cohost", room.id, "host", "CHAT", { text: encryptedChat("moderator") })).toEqual({ sent: true });
    expect(sendCallSignal("host", room.id, "guest", "CHAT", { text: encryptedChat("host") })).toEqual({ sent: true });
    await expect(hostControl("guest", room.id, "ALLOW_CHAT")).rejects.toThrowError("Only the host or a co-host can change participant restrictions.");
    expect((await hostControl("cohost", room.id, "ALLOW_CHAT")).chatRestricted).toBe(false);
    await hostControl("cohost", room.id, "RESTRICT_CHAT");

    await hostControl("host", room.id, "ALLOW_CHAT");
    expect(sendCallSignal("guest", room.id, "host", "CHAT", { text: encryptedChat("allowed again") })).toEqual({ sent: true });
  });

  it("blocks screen-sharing requests while restricted, stops current participant shares, and allows sharing again", async () => {
    const room = await createMeeting("host", "Screen-share restriction");
    await joinMeeting("cohost", room.id);
    await joinMeeting("guest", room.id);
    await hostControl("host", room.id, "ASSIGN_COHOST", "cohost");
    expect(setParticipantScreenSharing("guest", room.id, true).sharing).toBe(true);
    expect(setParticipantScreenSharing("cohost", room.id, true).sharing).toBe(true);

    const restricted = await hostControl("host", room.id, "RESTRICT_SCREEN_SHARING");
    expect(restricted.screenSharingUserIds).not.toContain("guest");
    expect(restricted.screenSharingUserIds).toContain("cohost");
    expect(getCallSignals("guest", room.id, 0).map((signal) => signal.kind)).toContain("SCREEN_SHARE_STOP");
    expect(() => setParticipantScreenSharing("guest", room.id, true)).toThrowError("The host has disabled participant screen sharing in this meeting.");
    expect(() => sendCallSignal("guest", room.id, "host", "SCREEN_STATE", { sharing: true })).toThrowError("The host has disabled participant screen sharing in this meeting.");
    expect(setParticipantScreenSharing("guest", room.id, false).sharing).toBe(false);

    await hostControl("host", room.id, "ALLOW_SCREEN_SHARING");
    expect(setParticipantScreenSharing("guest", room.id, true).sharing).toBe(true);
  });

  it("keeps participant presence active from WebSocket heartbeats when backgrounded", async () => {
    vi.useFakeTimers();
    const room = await createMeeting("host", "Background WS presence");
    await joinMeeting("guest", room.id);

    await vi.advanceTimersByTimeAsync(20_000);
    expect(touchParticipantActivity(room.id, "host")).toBe(true);
    expect(touchParticipantActivity(room.id, "guest")).toBe(true);

    await vi.advanceTimersByTimeAsync(20_000);
    expect(getMeetingState("host", room.id).participants.map((p) => p.userId).sort()).toEqual(["guest", "host"]);
  });

  it("handles TURN env credentials safely and returns STUN-only when TURN credentials are incomplete", async () => {
    const prevTtl = process.env.TURN_CREDENTIAL_TTL_SECONDS;
    const prevUser = process.env.TURN_USERNAME;
    const prevCred = process.env.TURN_CREDENTIAL;
    const prevLkUrl = process.env.LIVEKIT_URL;
    const prevLkKey = process.env.LIVEKIT_API_KEY;
    const prevLkSecret = process.env.LIVEKIT_API_SECRET;
    const prevJwt = process.env.JWT_SECRET;
    try {
      const room = await createMeeting("host", "ICE fallback test");

      // Missing shared secret / credentials -> STUN only even when TURN_URLS is set.
      process.env.TURN_URLS = "turn:turn.example.com:3478?transport=udp";
      delete process.env.TURN_SHARED_SECRET;
      delete process.env.TURN_USERNAME;
      delete process.env.TURN_CREDENTIAL;
      expect(getCallIceConfig("host", room.id).iceServers).toEqual([{ urls: "stun:stun.l.google.com:19302" }]);

      // Coturn HMAC with custom TTL and whitespace-trimmed secret.
      const secret = "turn-shared-secret-value-at-least-32-bytes";
      process.env.TURN_SHARED_SECRET = `  ${secret}  `;
      process.env.TURN_CREDENTIAL_TTL_SECONDS = "7200";
      const hmacConfig = getCallIceConfig("host", room.id);
      const turnEntry = hmacConfig.iceServers.find((entry) => Array.isArray(entry.urls));
      expect(turnEntry?.username).toContain(":host");
      const [expiresAt] = (turnEntry?.username ?? "").split(":");
      expect(Number(expiresAt)).toBeGreaterThan(Math.floor(Date.now() / 1000) + 7000);
      expect(turnEntry?.credential).toBe(createHmac("sha1", secret).update(turnEntry!.username!).digest("base64"));

      // Static env credential fallback when TURN_SHARED_SECRET is absent.
      delete process.env.TURN_SHARED_SECRET;
      process.env.TURN_USERNAME = "env-turn-user";
      process.env.TURN_CREDENTIAL = "env-turn-pass";
      const staticConfig = getCallIceConfig("host", room.id);
      expect(staticConfig.iceServers.find((entry) => Array.isArray(entry.urls))).toEqual({
        urls: ["turn:turn.example.com:3478?transport=udp"],
        username: "env-turn-user",
        credential: "env-turn-pass",
      });

      // Token provider switches consistently between LiveKit SFU and WebRTC signaling fallback.
      process.env.JWT_SECRET = "jwt-signing-secret-with-at-least-32-characters";
      delete process.env.LIVEKIT_URL;
      delete process.env.LIVEKIT_API_KEY;
      delete process.env.LIVEKIT_API_SECRET;
      const p2pToken = await generateParticipantMeetingToken("host", room.id);
      expect(p2pToken.provider).toBe("webrtc-signaling");

      process.env.LIVEKIT_URL = "wss://livekit.example.com";
      process.env.LIVEKIT_API_KEY = "lk-key-123";
      process.env.LIVEKIT_API_SECRET = "livekit-secret-at-least-16";
      const lkToken = await generateParticipantMeetingToken("host", room.id);
      expect(lkToken.provider).toBe("livekit");
      expect(lkToken.serverUrl).toBe("wss://livekit.example.com");
    } finally {
      if (prevTtl === undefined) delete process.env.TURN_CREDENTIAL_TTL_SECONDS;
      else process.env.TURN_CREDENTIAL_TTL_SECONDS = prevTtl;
      if (prevUser === undefined) delete process.env.TURN_USERNAME;
      else process.env.TURN_USERNAME = prevUser;
      if (prevCred === undefined) delete process.env.TURN_CREDENTIAL;
      else process.env.TURN_CREDENTIAL = prevCred;
      if (prevLkUrl === undefined) delete process.env.LIVEKIT_URL;
      else process.env.LIVEKIT_URL = prevLkUrl;
      if (prevLkKey === undefined) delete process.env.LIVEKIT_API_KEY;
      else process.env.LIVEKIT_API_KEY = prevLkKey;
      if (prevLkSecret === undefined) delete process.env.LIVEKIT_API_SECRET;
      else process.env.LIVEKIT_API_SECRET = prevLkSecret;
      if (prevJwt === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = prevJwt;
    }
  });
});
