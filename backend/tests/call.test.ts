import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCipheriv, createHmac, randomBytes } from "node:crypto";

const { prismaMock } = vi.hoisted(() => ({ prismaMock: { user: { findUnique: vi.fn() } } }));
vi.mock("../src/config/prisma.js", () => ({ default: { user: prismaMock.user } }));

import { buildMeetingInvitationLink, createMeeting, generateMeetingCode, generateParticipantMeetingToken, getCallIceConfig, getCallSignals, getMeetingState, hostControl, joinMeeting, leaveMeeting, resolveCallIceConfig, sendCallSignal, setParticipantScreenSharing, touchParticipantActivity } from "../src/services/call.service.js";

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
  it("uses high-entropy room IDs that fit the API room-code limit", () => {
    const first = generateMeetingCode();
    const second = generateMeetingCode();

    expect(first).toMatch(/^[A-F0-9]{32}$/u);
    expect(second).toMatch(/^[A-F0-9]{32}$/u);
    expect(second).not.toBe(first);
  });

  it("caps P2P mesh rooms at four participants and permits larger rooms with a valid SFU", async () => {
    const previousLiveKitUrl = process.env.LIVEKIT_URL;
    const previousLiveKitKey = process.env.LIVEKIT_API_KEY;
    const previousLiveKitSecret = process.env.LIVEKIT_API_SECRET;
    try {
      delete process.env.LIVEKIT_URL;
      delete process.env.LIVEKIT_API_KEY;
      delete process.env.LIVEKIT_API_SECRET;
      const p2pRoom = await createMeeting("host-p2p", { title: "P2P group cap", maxParticipants: 50 });
      expect(p2pRoom.maxParticipants).toBe(4);

      process.env.LIVEKIT_URL = "wss://sfu.example.test";
      process.env.LIVEKIT_API_KEY = "test-api-key";
      process.env.LIVEKIT_API_SECRET = "test-livekit-secret-at-least-sixteen";
      const sfuRoom = await createMeeting("host-sfu", { title: "SFU group cap", maxParticipants: 50 });
      expect(sfuRoom.maxParticipants).toBe(50);

      delete process.env.LIVEKIT_URL;
      delete process.env.LIVEKIT_API_KEY;
      delete process.env.LIVEKIT_API_SECRET;
      await joinMeeting("sfu-guest-1", sfuRoom.id);
      await joinMeeting("sfu-guest-2", sfuRoom.id);
      await joinMeeting("sfu-guest-3", sfuRoom.id);
      await expect(joinMeeting("sfu-guest-4", sfuRoom.id)).rejects.toMatchObject({ statusCode: 409 });
    } finally {
      if (previousLiveKitUrl === undefined) delete process.env.LIVEKIT_URL;
      else process.env.LIVEKIT_URL = previousLiveKitUrl;
      if (previousLiveKitKey === undefined) delete process.env.LIVEKIT_API_KEY;
      else process.env.LIVEKIT_API_KEY = previousLiveKitKey;
      if (previousLiveKitSecret === undefined) delete process.env.LIVEKIT_API_SECRET;
      else process.env.LIVEKIT_API_SECRET = previousLiveKitSecret;
    }
  });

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

  it("returns a public HTTPS signaling URL in production and rejects loopback overrides", async () => {
    const previousNodeEnv = process.env.NODE_ENV;
    const previousApiPublicUrl = process.env.API_PUBLIC_URL;
    const previousJwtSecret = process.env.JWT_SECRET;
    const previousLiveKitUrl = process.env.LIVEKIT_URL;
    const previousLiveKitApiKey = process.env.LIVEKIT_API_KEY;
    const previousLiveKitApiSecret = process.env.LIVEKIT_API_SECRET;
    try {
      process.env.NODE_ENV = "production";
      delete process.env.API_PUBLIC_URL;
      process.env.JWT_SECRET = "test-signing-secret-that-is-at-least-thirty-two-characters";
      delete process.env.LIVEKIT_URL;
      delete process.env.LIVEKIT_API_KEY;
      delete process.env.LIVEKIT_API_SECRET;
      const room = await createMeeting("signaling-host", "Signaling URL resolution");

      await expect(generateParticipantMeetingToken("signaling-host", room.id)).resolves.toMatchObject({
        serverUrl: "wss://vidora-platform.onrender.com/api/v1/calls/ws",
      });

      process.env.API_PUBLIC_URL = "http://localhost:5000";
      await expect(generateParticipantMeetingToken("signaling-host", room.id)).rejects.toMatchObject({ statusCode: 503 });

      for (const invalidProductionUrl of [
        "ftp://calls.example.test",
        "https://user:pass@calls.example.test",
        "https://calls.example.test?token=not-allowed",
      ]) {
        process.env.API_PUBLIC_URL = invalidProductionUrl;
        await expect(generateParticipantMeetingToken("signaling-host", room.id)).rejects.toMatchObject({
          statusCode: 503,
          message: "Public call signaling URL is invalid.",
        });
      }

      process.env.API_PUBLIC_URL = "https://calls.example.test";
      await expect(generateParticipantMeetingToken("signaling-host", room.id)).resolves.toMatchObject({
        serverUrl: "wss://calls.example.test/api/v1/calls/ws",
      });
    } finally {
      if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previousNodeEnv;
      if (previousApiPublicUrl === undefined) delete process.env.API_PUBLIC_URL;
      else process.env.API_PUBLIC_URL = previousApiPublicUrl;
      if (previousJwtSecret === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = previousJwtSecret;
      if (previousLiveKitUrl === undefined) delete process.env.LIVEKIT_URL;
      else process.env.LIVEKIT_URL = previousLiveKitUrl;
      if (previousLiveKitApiKey === undefined) delete process.env.LIVEKIT_API_KEY;
      else process.env.LIVEKIT_API_KEY = previousLiveKitApiKey;
      if (previousLiveKitApiSecret === undefined) delete process.env.LIVEKIT_API_SECRET;
      else process.env.LIVEKIT_API_SECRET = previousLiveKitApiSecret;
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

  it("supports singular TURN_URL, semicolon lists, TURN_TTL_SECONDS, LiveKit fallbackReason, and managed TURN APIs without leaking secrets", async () => {
    const prevTurnUrl = process.env.TURN_URL;
    const prevTtlAlias = process.env.TURN_TTL_SECONDS;
    const prevCfTokenId = process.env.CLOUDFLARE_TURN_TOKEN_ID;
    const prevCfApiToken = process.env.CLOUDFLARE_TURN_API_TOKEN;
    const prevMeteredDomain = process.env.METERED_TURN_DOMAIN;
    const prevMeteredCredentialApiKey = process.env.METERED_TURN_CREDENTIAL_API_KEY;
    const prevMeteredQueryKeyApproval = process.env.METERED_TURN_QUERY_KEY_APPROVED;
    const prevMeteredLegacySecret = process.env.METERED_TURN_SECRET_KEY;
    const prevLkUrl = process.env.LIVEKIT_URL;
    const prevLkKey = process.env.LIVEKIT_API_KEY;
    const prevLkSecret = process.env.LIVEKIT_API_SECRET;
    const prevJwt = process.env.JWT_SECRET;
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const room = await createMeeting("host", "Extended ICE & LiveKit test");

      // Supports TURN_URL alias, semicolon delimiter, quoted URLs, and TURN_TTL_SECONDS
      delete process.env.TURN_URLS;
      process.env.TURN_URL = `'turn:turn1.example.com:3478?transport=udp'; "turns:turn2.example.com:5349?transport=tcp"`;
      process.env.TURN_SHARED_SECRET = "turn-shared-secret-value-at-least-32-bytes";
      process.env.TURN_TTL_SECONDS = "1800";
      const singularConfig = getCallIceConfig("host", room.id);
      const singularTurn = singularConfig.iceServers.find((entry) => Array.isArray(entry.urls));
      expect(singularTurn?.urls).toEqual([
        "turn:turn1.example.com:3478?transport=udp",
        "turns:turn2.example.com:5349?transport=tcp",
      ]);
      const [exp] = (singularTurn?.username ?? "").split(":");
      expect(Number(exp)).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) + 1805);

      // Warns once without leaking secret when TURN secret is too short (<32 chars) and omits incomplete TURN entry
      process.env.TURN_SHARED_SECRET = "short-secret";
      const rejectedConfig = getCallIceConfig("host", room.id);
      expect(rejectedConfig.iceServers).toEqual([{ urls: "stun:stun.l.google.com:19302" }]);
      expect(warnSpy).toHaveBeenCalled();
      expect(JSON.stringify(warnSpy.mock.calls)).not.toContain("short-secret");

      // Managed Cloudflare TURN resolution when no self-hosted TURN is configured
      delete process.env.TURN_URL;
      delete process.env.TURN_SHARED_SECRET;
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          iceServers: [{
            urls: ["turn:global.turn.example.com:3478?transport=udp", "turns:global.turn.example.com:5349?transport=tcp"],
            username: "ephemeral-cf-user",
            credential: "ephemeral-cf-cred",
          }],
        }),
      });
      vi.stubGlobal("fetch", fetchMock);

      process.env.CLOUDFLARE_TURN_TOKEN_ID = "cf-key-id";
      delete process.env.CLOUDFLARE_TURN_API_TOKEN;
      const incompleteCf = await resolveCallIceConfig("host", room.id);
      expect(incompleteCf.iceServers).toEqual([{ urls: "stun:stun.l.google.com:19302" }]);
      expect(fetchMock).not.toHaveBeenCalled();

      process.env.CLOUDFLARE_TURN_API_TOKEN = "cf-secret-token";
      const cfResolved = await resolveCallIceConfig("host", room.id);
      expect(cfResolved.iceServers).toEqual([
        { urls: "stun:stun.l.google.com:19302" },
        {
          urls: ["turn:global.turn.example.com:3478?transport=udp", "turns:global.turn.example.com:5349?transport=tcp"],
          username: "ephemeral-cf-user",
          credential: "ephemeral-cf-cred",
        },
      ]);
      expect(fetchMock.mock.calls[0]?.[0]).toBe("https://rtc.live.cloudflare.com/v1/turn/keys/cf-key-id/credentials/generate-ice-servers");
      expect(fetchMock.mock.calls[0]?.[1]?.headers?.Authorization).toBe("Bearer cf-secret-token");
      expect(String(fetchMock.mock.calls[0]?.[0])).not.toContain("cf-secret-token");
      expect(JSON.stringify(cfResolved)).not.toContain("cf-secret-token");

      // Metered fallback when Cloudflare env vars are absent
      delete process.env.CLOUDFLARE_TURN_TOKEN_ID;
      delete process.env.CLOUDFLARE_TURN_API_TOKEN;
      process.env.METERED_TURN_DOMAIN = "app.metered.example.com";
      process.env.METERED_TURN_SECRET_KEY = "legacy-secret-name-is-not-enabled";
      delete process.env.METERED_TURN_CREDENTIAL_API_KEY;
      delete process.env.METERED_TURN_QUERY_KEY_APPROVED;
      fetchMock.mockClear();
      const legacyMeteredConfig = await resolveCallIceConfig("host", room.id);
      expect(legacyMeteredConfig.iceServers).toEqual([{ urls: "stun:stun.l.google.com:19302" }]);
      expect(fetchMock).not.toHaveBeenCalled();

      process.env.METERED_TURN_CREDENTIAL_API_KEY = "unit-test-credential-api-key";
      const unapprovedMeteredConfig = await resolveCallIceConfig("host", room.id);
      expect(unapprovedMeteredConfig.iceServers).toEqual([{ urls: "stun:stun.l.google.com:19302" }]);
      expect(fetchMock).not.toHaveBeenCalled();

      process.env.METERED_TURN_QUERY_KEY_APPROVED = "true";
      fetchMock.mockRejectedValueOnce(new Error("request failed with apiKey=unit-test-credential-api-key"));
      const failedMeteredConfig = await resolveCallIceConfig("host", room.id);
      expect(failedMeteredConfig.iceServers).toEqual([{ urls: "stun:stun.l.google.com:19302" }]);
      expect(JSON.stringify(warnSpy.mock.calls)).not.toContain("unit-test-credential-api-key");
      expect(JSON.stringify(warnSpy.mock.calls)).not.toContain("app.metered.example.com");
      expect(JSON.stringify(warnSpy.mock.calls)).not.toContain("request failed");

      fetchMock.mockResolvedValueOnce({
        ok: true,
        json: async () => ([{
          urls: "turns:a.relay.example.com:443?transport=tcp",
          username: "metered-user",
          credential: "metered-cred",
        }]),
      });
      const meteredResolved = await resolveCallIceConfig("host", room.id);
      expect(meteredResolved.iceServers[1]).toEqual({
        urls: "turns:a.relay.example.com:443?transport=tcp",
        username: "metered-user",
        credential: "metered-cred",
      });
      expect(JSON.stringify(meteredResolved)).not.toContain("unit-test-credential-api-key");
      expect(String(fetchMock.mock.calls.at(-1)?.[0])).toContain("apiKey=unit-test-credential-api-key");

      // LiveKit fallbackReason surfaces exact non-secret config gap
      process.env.JWT_SECRET = "jwt-signing-secret-with-at-least-32-characters";
      delete process.env.LIVEKIT_URL;
      delete process.env.LIVEKIT_API_KEY;
      delete process.env.LIVEKIT_API_SECRET;
      expect((await generateParticipantMeetingToken("host", room.id)).fallbackReason).toBe("livekit_not_configured");

      process.env.LIVEKIT_URL = "ftp://invalid-scheme.example.com";
      process.env.LIVEKIT_API_KEY = "lk-key";
      process.env.LIVEKIT_API_SECRET = "livekit-secret-at-least-16";
      expect((await generateParticipantMeetingToken("host", room.id)).fallbackReason).toBe("livekit_invalid_url");

      process.env.LIVEKIT_URL = "wss://livekit.example.com";
      process.env.LIVEKIT_API_SECRET = "too-short";
      expect((await generateParticipantMeetingToken("host", room.id)).fallbackReason).toBe("livekit_secret_too_short");
    } finally {
      warnSpy.mockRestore();
      vi.unstubAllGlobals();
      if (prevTurnUrl === undefined) delete process.env.TURN_URL;
      else process.env.TURN_URL = prevTurnUrl;
      if (prevTtlAlias === undefined) delete process.env.TURN_TTL_SECONDS;
      else process.env.TURN_TTL_SECONDS = prevTtlAlias;
      if (prevCfTokenId === undefined) delete process.env.CLOUDFLARE_TURN_TOKEN_ID;
      else process.env.CLOUDFLARE_TURN_TOKEN_ID = prevCfTokenId;
      if (prevCfApiToken === undefined) delete process.env.CLOUDFLARE_TURN_API_TOKEN;
      else process.env.CLOUDFLARE_TURN_API_TOKEN = prevCfApiToken;
      if (prevMeteredDomain === undefined) delete process.env.METERED_TURN_DOMAIN;
      else process.env.METERED_TURN_DOMAIN = prevMeteredDomain;
      if (prevMeteredCredentialApiKey === undefined) delete process.env.METERED_TURN_CREDENTIAL_API_KEY;
      else process.env.METERED_TURN_CREDENTIAL_API_KEY = prevMeteredCredentialApiKey;
      if (prevMeteredQueryKeyApproval === undefined) delete process.env.METERED_TURN_QUERY_KEY_APPROVED;
      else process.env.METERED_TURN_QUERY_KEY_APPROVED = prevMeteredQueryKeyApproval;
      if (prevMeteredLegacySecret === undefined) delete process.env.METERED_TURN_SECRET_KEY;
      else process.env.METERED_TURN_SECRET_KEY = prevMeteredLegacySecret;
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
