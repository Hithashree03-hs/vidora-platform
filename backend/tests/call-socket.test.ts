import http from "node:http";
import jwt from "jsonwebtoken";
import { WebSocket } from "ws";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    user: { findUnique: vi.fn() },
  },
}));
vi.mock("../src/config/prisma.js", () => ({ default: { user: prismaMock.user } }));

import { createMeeting, getMeetingState, joinMeeting, sendCallSignal } from "../src/services/call.service.js";
import { setupCallWebSocketServer, getActiveSocketCount, pushSignalToUser } from "../src/services/call-socket.service.js";

const TEST_SECRET = "super-secret-jwt-key-with-at-least-32-chars-long";

describe("WebRTC WebSocket Signaling Server", () => {
  let server: http.Server;
  let port: number;

  beforeEach(async () => {
    vi.clearAllMocks();
    process.env.JWT_SECRET = TEST_SECRET;
    prismaMock.user.findUnique.mockResolvedValue({ name: "Tester" });

    server = http.createServer((_req, res) => {
      res.writeHead(200);
      res.end("ok");
    });
    setupCallWebSocketServer(server);

    await new Promise<void>((resolve) => {
      server.listen(0, () => {
        const address = server.address();
        if (address && typeof address === "object") {
          port = address.port;
        }
        resolve();
      });
    });
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  });

  function createToken(userId: string) {
    return jwt.sign({ sub: userId }, TEST_SECRET, { expiresIn: "1h" });
  }

  it("rejects WebSocket connections without a valid token", async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/v1/calls/ws?roomId=ROOM123`);

    const result = await new Promise<string>((resolve) => {
      ws.on("error", () => resolve("error"));
      ws.on("close", (code) => resolve(`close:${code}`));
      ws.on("open", () => resolve("open"));
    });

    expect(["error", "close:1006"]).toContain(result);
  });

  it("authenticates and connects an authorized participant", async () => {
    const meeting = await createMeeting("user-1", "Test Meeting");
    const token = createToken("user-1");

    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/v1/calls/ws?token=${token}&roomId=${meeting.id}`);

    const welcome = await new Promise<any>((resolve, reject) => {
      ws.on("message", (data) => resolve(JSON.parse(data.toString())));
      ws.on("error", reject);
    });

    expect(welcome).toMatchObject({
      type: "CONNECTED",
      userId: "user-1",
      roomId: meeting.id,
    });
    expect(getActiveSocketCount(meeting.id)).toBe(1);

    ws.close();
    await new Promise((r) => setTimeout(r, 50));
    expect(getActiveSocketCount(meeting.id)).toBe(0);
  });

  it("pushes signals in real-time to connected participants", async () => {
    const meeting = await createMeeting("user-host", "Live Room");
    await joinMeeting("user-guest", meeting.id);

    const tokenHost = createToken("user-host");
    const tokenGuest = createToken("user-guest");

    const wsHost = new WebSocket(`ws://127.0.0.1:${port}/api/v1/calls/ws?token=${tokenHost}&roomId=${meeting.id}`);
    const wsGuest = new WebSocket(`ws://127.0.0.1:${port}/api/v1/calls/ws?token=${tokenGuest}&roomId=${meeting.id}`);

    await Promise.all([
      new Promise<void>((res) => wsHost.on("open", () => res())),
      new Promise<void>((res) => wsGuest.on("open", () => res())),
    ]);

    // Guest should receive an offer sent by Host
    const guestReceivedSignal = new Promise<any>((resolve) => {
      wsGuest.on("message", (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === "SIGNAL") resolve(msg);
      });
    });

    sendCallSignal("user-host", meeting.id, "user-guest", "OFFER", { sdp: "dummy-offer-sdp" });

    const received = await guestReceivedSignal;
    expect(received.type).toBe("SIGNAL");
    expect(received.signal).toMatchObject({
      fromUserId: "user-host",
      toUserId: "user-guest",
      kind: "OFFER",
      payload: { sdp: "dummy-offer-sdp" },
    });

    wsHost.close();
    wsGuest.close();
  });

  it("handles ping/pong heartbeat messages", async () => {
    const meeting = await createMeeting("user-heartbeat", "Ping Room");
    const token = createToken("user-heartbeat");

    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/v1/calls/ws?token=${token}&roomId=${meeting.id}`);

    await new Promise<void>((res) => ws.on("open", () => res()));

    const pongPromise = new Promise<any>((resolve) => {
      ws.on("message", (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === "PONG") resolve(msg);
      });
    });

    ws.send(JSON.stringify({ type: "PING" }));

    const response = await pongPromise;
    expect(response).toEqual({ type: "PONG" });

    ws.close();
  });

  it("refreshes participant liveness via WebSocket PING when HTTP polling pauses", async () => {
    const prevTimeout = process.env.CALL_PARTICIPANT_TIMEOUT_MS;
    process.env.CALL_PARTICIPANT_TIMEOUT_MS = "30000";
    let offsetMs = 0;
    const realNow = Date.now;
    vi.spyOn(Date, "now").mockImplementation(() => realNow() + offsetMs);
    try {
      const meeting = await createMeeting("user-host-ws", "WS Liveness Room");
      const token = createToken("user-host-ws");
      const ws = new WebSocket(`ws://127.0.0.1:${port}/api/v1/calls/ws?token=${token}&roomId=${meeting.id}`);

      await new Promise<void>((res) => ws.on("open", () => res()));
      offsetMs += 20_000;
      const pongPromise = new Promise<void>((res) => {
        ws.on("message", (raw) => {
          const parsed = JSON.parse(raw.toString()) as { type?: string };
          if (parsed.type === "PONG") res();
        });
      });
      ws.send(JSON.stringify({ type: "PING" }));
      await pongPromise;

      offsetMs += 20_000;
      const state = getMeetingState("user-host-ws", meeting.id);
      expect(state.participants.map((p) => p.userId)).toEqual(["user-host-ws"]);
      expect(getActiveSocketCount(meeting.id)).toBe(1);
      ws.close();
    } finally {
      vi.restoreAllMocks();
      if (prevTimeout === undefined) delete process.env.CALL_PARTICIPANT_TIMEOUT_MS;
      else process.env.CALL_PARTICIPANT_TIMEOUT_MS = prevTimeout;
    }
  });
});
