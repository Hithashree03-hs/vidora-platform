import http from "node:http";
import jwt from "jsonwebtoken";
import { WebSocket } from "ws";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    user: { findUnique: vi.fn() },
    meeting: {
      create: vi.fn(),
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    meetingParticipant: {
      upsert: vi.fn(),
      updateMany: vi.fn(),
      findMany: vi.fn(),
    },
  },
}));

vi.mock("../src/config/prisma.js", () => ({
  default: {
    user: prismaMock.user,
    meeting: prismaMock.meeting,
    meetingParticipant: prismaMock.meetingParticipant,
  },
}));

import {
  createMeeting,
  joinMeeting,
  leaveMeeting,
  hostControl,
  checkParticipantEligibility,
  getCallIceConfig,
  generateParticipantMeetingToken,
  getMeetingState,
  postMeetingChat,
  sendCallSignal,
  uploadMeetingFile,
  CallError,
} from "../src/services/call.service.js";
import { setupCallWebSocketServer, getActiveSocketCount } from "../src/services/call-socket.service.js";

const TEST_SECRET = "super-secret-jwt-key-with-at-least-32-chars-long";

describe("Call Reliability, Network Recovery & Security", () => {
  let server: http.Server;
  let port: number;

  beforeEach(async () => {
    vi.clearAllMocks();
    process.env.JWT_SECRET = TEST_SECRET;
    process.env.TURN_SHARED_SECRET = "super-secret-turn-shared-secret-at-least-32-chars";
    process.env.TURN_URLS = "turn:turn.vidora.local:3478?transport=udp,turn:turn.vidora.local:3478?transport=tcp";

    prismaMock.user.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) => {
      const names: Record<string, string> = {
        "user-host": "Host User",
        "user-guest": "Guest Participant",
        "user-cohost": "CoHost User",
        "user-3": "Third Participant",
      };
      return { id: where.id, name: names[where.id] ?? "Test User", username: `usr_${where.id}` };
    });

    prismaMock.meeting.create.mockImplementation(async ({ data }: any) => ({
      id: "meeting-uuid-1",
      code: data.code,
      title: data.title,
      hostId: data.hostId,
      status: "ACTIVE",
      createdAt: new Date(),
    }));

    prismaMock.meetingParticipant.upsert.mockResolvedValue({ id: "part-1" });
    prismaMock.meetingParticipant.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.meeting.update.mockResolvedValue({ id: "meeting-uuid-1" });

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

  describe("Idempotent Reconnection & Participant Integrity", () => {
    it("handles repeated join requests without creating duplicate participant records", async () => {
      const meeting = await createMeeting("user-host", "Reliability Meeting");

      // First join
      const join1 = await joinMeeting("user-guest", meeting.id);
      expect(join1.participants.filter((p) => p.userId === "user-guest")).toHaveLength(1);

      // Reconnect join (simulating Wi-Fi switch or tab reload)
      const join2 = await joinMeeting("user-guest", meeting.id);
      expect(join2.participants.filter((p) => p.userId === "user-guest")).toHaveLength(1);
      expect(join2.participants).toHaveLength(2); // host + guest only
    });

    it("verifies participant eligibility for active participants", async () => {
      const meeting = await createMeeting("user-host", "Eligibility Meeting");
      await joinMeeting("user-guest", meeting.id);

      const eligible = await checkParticipantEligibility("user-guest", meeting.id);
      expect(eligible).toBe(true);
    });
  });

  describe("End-to-end encrypted meeting data", () => {
    it("rejects plaintext chat and file uploads while accepting encrypted chat", async () => {
      const meeting = await createMeeting("user-host", "Encrypted Data");
      const ciphertext = `enc:v1:${"A".repeat(39)}`;

      expect(() => sendCallSignal("user-host", meeting.id, "ALL", "CHAT", { text: "plaintext chat" }))
        .toThrow("Chat messages must be end-to-end encrypted");
      await expect(postMeetingChat("user-host", meeting.id, "plaintext chat"))
        .rejects.toThrow("Chat messages must be end-to-end encrypted");
      await postMeetingChat("user-host", meeting.id, ciphertext);
      expect(getMeetingState("user-host", meeting.id).chat[0]?.text).toBe(ciphertext);

      await expect(uploadMeetingFile("user-host", meeting.id, {
        fileName: "notes.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("plaintext file"),
      })).rejects.toThrow("Meeting files must be end-to-end encrypted before upload.");
    });
  });

  describe("Access Rejection on Removal or Meeting Ended", () => {
    it("rejects reconnection and marks participant as removed when kicked by host", async () => {
      const meeting = await createMeeting("user-host", "Moderation Meeting");
      await joinMeeting("user-guest", meeting.id);

      // Host removes guest
      await hostControl("user-host", meeting.id, "REMOVE", "user-guest");

      // Checking eligibility should throw 403
      await expect(checkParticipantEligibility("user-guest", meeting.id)).rejects.toThrow(
        "You were removed from this meeting.",
      );

      // Attempting to rejoin should throw 403
      await expect(joinMeeting("user-guest", meeting.id)).rejects.toThrow(
        "You were removed from this meeting.",
      );
    });

    it("rejects any connection or join when meeting has ended", async () => {
      const meeting = await createMeeting("user-host", "Ended Meeting Room");
      await joinMeeting("user-guest", meeting.id);

      // Host ends the meeting
      await hostControl("user-host", meeting.id, "END");

      // Eligibility check throws 410
      await expect(checkParticipantEligibility("user-guest", meeting.id)).rejects.toThrow(
        "This meeting has ended.",
      );

      // Join throws 410
      await expect(joinMeeting("user-guest", meeting.id)).rejects.toThrow(
        "This meeting has ended.",
      );
    });
  });

  describe("Scoped WebSocket Security & Protocol Header Authentication", () => {
    it("rejects WebSocket connection when token is scoped to a different room", async () => {
      const meetingA = await createMeeting("user-host", "Room A");
      const meetingB = await createMeeting("user-host", "Room B");

      // Generate token specifically for Room A
      const tokenCredentials = await generateParticipantMeetingToken("user-host", meetingA.id);

      // Attempt to use Room A's token to connect to Room B's WebSocket endpoint
      const ws = new WebSocket(
        `ws://127.0.0.1:${port}/api/v1/calls/ws?token=${tokenCredentials.token}&roomId=${meetingB.id}`,
      );

      const result = await new Promise<string>((resolve) => {
        ws.on("error", () => resolve("error"));
        ws.on("close", (code) => resolve(`close:${code}`));
        ws.on("open", () => resolve("open"));
      });

      expect(["error", "close:1006"]).toContain(result);
      expect(getActiveSocketCount(meetingB.id)).toBe(0);
    });

    it("authenticates via Sec-WebSocket-Protocol without query parameter", async () => {
      const meeting = await createMeeting("user-host", "Header Protocol Room");
      const token = jwt.sign({ sub: "user-host", roomId: meeting.id }, TEST_SECRET, { expiresIn: "1h" });

      // Pass token via Sec-WebSocket-Protocol header array ['vidora-token', token]
      const ws = new WebSocket(`ws://127.0.0.1:${port}/api/v1/calls/ws?roomId=${meeting.id}`, [
        "vidora-token",
        token,
      ]);

      const connected = await new Promise<any>((resolve, reject) => {
        ws.on("message", (raw) => resolve(JSON.parse(raw.toString())));
        ws.on("error", reject);
      });

      expect(connected).toMatchObject({
        type: "CONNECTED",
        userId: "user-host",
        roomId: meeting.id,
      });

      ws.close();
    });

    it("rejects WebSocket upgrade for a participant who was removed", async () => {
      const meeting = await createMeeting("user-host", "Kick WebSocket Room");
      await joinMeeting("user-guest", meeting.id);

      await hostControl("user-host", meeting.id, "REMOVE", "user-guest");

      const token = jwt.sign({ sub: "user-guest", roomId: meeting.id }, TEST_SECRET, { expiresIn: "1h" });
      const ws = new WebSocket(
        `ws://127.0.0.1:${port}/api/v1/calls/ws?token=${token}&roomId=${meeting.id}`,
      );

      const result = await new Promise<string>((resolve) => {
        ws.on("error", () => resolve("error"));
        ws.on("close", (code) => resolve(`close:${code}`));
        ws.on("open", () => resolve("open"));
      });

      expect(["error", "close:1006"]).toContain(result);
    });

    it("rejects WebSocket upgrade and eligibility check for an outsider who has not joined an unlocked room", async () => {
      const meeting = await createMeeting("user-host", "Unlocked Private Room");
      await expect(checkParticipantEligibility("user-outsider", meeting.id)).rejects.toMatchObject({ statusCode: 403 });

      const outsiderToken = jwt.sign({ sub: "user-outsider", roomId: meeting.id }, TEST_SECRET, { expiresIn: "1h" });
      const ws = new WebSocket(
        `ws://127.0.0.1:${port}/api/v1/calls/ws?token=${outsiderToken}&roomId=${meeting.id}`,
      );
      const result = await new Promise<string>((resolve) => {
        ws.on("error", () => resolve("error"));
        ws.on("close", (code) => resolve(`close:${code}`));
        ws.on("open", () => resolve("open"));
      });
      expect(["error", "close:1006"]).toContain(result);
      expect(getActiveSocketCount(meeting.id)).toBe(0);
    });
  });

  describe("Host Succession & Room Ownership", () => {
    it("promotes co-host to host when original host departs", async () => {
      const meeting = await createMeeting("user-host", "Succession Meeting");
      await joinMeeting("user-cohost", meeting.id);
      await joinMeeting("user-3", meeting.id);

      // Assign user-cohost as co-host
      await hostControl("user-host", meeting.id, "ASSIGN_COHOST", "user-cohost");

      // Host leaves
      await leaveMeeting("user-host", meeting.id);

      // user-cohost should now be the host
      const nextJoin = await joinMeeting("user-3", meeting.id);
      expect(nextJoin.hostId).toBe("user-cohost");
    });

    it("promotes next available participant if no co-host exists when host leaves", async () => {
      const meeting = await createMeeting("user-host", "Simple Succession");
      await joinMeeting("user-guest", meeting.id);

      await leaveMeeting("user-host", meeting.id);

      const nextJoin = await joinMeeting("user-guest", meeting.id);
      expect(nextJoin.hostId).toBe("user-guest");
    });
  });

  describe("Time-Limited RFC 5766 TURN Credentials", () => {
    it("generates time-limited HMAC-SHA1 TURN credentials without exposing shared secret", async () => {
      const meeting = await createMeeting("user-host", "TURN ICE Meeting");
      const iceConfig = await getCallIceConfig("user-host", meeting.id);

      expect(iceConfig.iceServers.length).toBeGreaterThanOrEqual(1);

      const turnServer = iceConfig.iceServers.find((s) => {
        const urls = Array.isArray(s.urls) ? s.urls : [s.urls];
        return urls.some((u) => typeof u === "string" && u.startsWith("turn:"));
      });
      expect(turnServer).toBeDefined();
      expect(turnServer?.username).toBeDefined();
      expect(turnServer?.credential).toBeDefined();

      // Username must match format <timestamp>:<username>
      const [expiryTimestamp] = (turnServer?.username ?? "").split(":");
      expect(Number(expiryTimestamp)).toBeGreaterThan(Math.floor(Date.now() / 1000));

      // Credential must be base64-encoded HMAC-SHA1
      expect(turnServer?.credential).toMatch(/^[A-Za-z0-9+/=]+$/);

      // Shared secret is never included in the client response
      expect(JSON.stringify(iceConfig)).not.toContain("super-secret-turn-shared-secret-at-least-32-chars");
    });
  });
});
