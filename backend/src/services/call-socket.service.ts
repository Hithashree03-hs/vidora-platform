import { WebSocketServer, WebSocket } from "ws";
import type { Server as HttpServer, IncomingMessage } from "node:http";
import jwt from "jsonwebtoken";
import {
  onCallSignal,
  sendCallSignal,
  setParticipantState,
  getMeetingState,
  checkParticipantEligibility,
  touchParticipantActivity,
  CallError,
} from "./call.service.js";

type SocketMeta = {
  userId: string;
  roomId: string;
  isAlive: boolean;
};

// Map of roomId -> Map<userId, Set<WebSocket>>
const roomSockets = new Map<string, Map<string, Set<WebSocket>>>();
const socketMetaMap = new WeakMap<WebSocket, SocketMeta>();

function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error("JWT_SECRET must be configured with at least 32 characters");
  }
  return secret;
}

function extractWsToken(req: IncomingMessage, url: URL): string {
  const protocolHeader = req.headers["sec-websocket-protocol"];
  if (typeof protocolHeader === "string") {
    const parts = protocolHeader.split(",").map((p) => p.trim());
    if (parts.length >= 2 && (parts[0] === "vidora-token" || parts[0] === "vidora-auth")) {
      return parts[1];
    }
    if (parts.length === 1 && parts[0].startsWith("eyJ")) {
      return parts[0];
    }
  }
  const authHeader = req.headers.authorization;
  if (typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
    return authHeader.slice(7).trim();
  }
  return url.searchParams.get("token") ?? "";
}

async function verifyWsAuth(req: IncomingMessage): Promise<{ userId: string; roomId: string }> {
  const url = new URL(req.url ?? "", "http://localhost");
  const token = extractWsToken(req, url);
  let roomId = (
    url.searchParams.get("roomId") ||
    (typeof req.headers["x-room-id"] === "string" ? req.headers["x-room-id"] : "")
  ).trim().toUpperCase();

  if (!token) {
    throw new CallError("Token is required for call WebSocket connection.", 401);
  }

  let payload: {
    sub?: string;
    userId?: string;
    type?: string;
    roomCode?: string;
    roomId?: string;
  };
  try {
    const decoded = jwt.verify(token, getJwtSecret());
    if (typeof decoded === "string") throw new Error("Invalid token");
    payload = decoded as typeof payload;
  } catch {
    throw new CallError("Invalid or expired authentication token.", 401);
  }

  const userId = payload.sub || payload.userId;
  if (!userId) {
    throw new CallError("Invalid token payload.", 401);
  }

  // Enforce room scoping if token is bound to a specific meeting
  const tokenRoom = (payload.roomCode || payload.roomId || "").trim().toUpperCase();
  if (tokenRoom) {
    if (roomId && tokenRoom !== roomId) {
      throw new CallError("Token is not authorized for this meeting room.", 403);
    }
    if (!roomId) {
      roomId = tokenRoom;
    }
  }

  if (!roomId) {
    throw new CallError("RoomId is required for call WebSocket connection.", 400);
  }

  // Verify participant eligibility (active meeting, user not kicked/removed)
  await checkParticipantEligibility(userId, roomId);

  return { userId, roomId };
}

function addSocket(roomId: string, userId: string, ws: WebSocket) {
  let roomUsers = roomSockets.get(roomId);
  if (!roomUsers) {
    roomUsers = new Map();
    roomSockets.set(roomId, roomUsers);
  }
  let userSockets = roomUsers.get(userId);
  if (!userSockets) {
    userSockets = new Set();
    roomUsers.set(userId, userSockets);
  }
  userSockets.add(ws);
}

function removeSocket(roomId: string, userId: string, ws: WebSocket) {
  const roomUsers = roomSockets.get(roomId);
  if (!roomUsers) return;
  const userSockets = roomUsers.get(userId);
  if (userSockets) {
    userSockets.delete(ws);
    if (userSockets.size === 0) {
      roomUsers.delete(userId);
    }
  }
  if (roomUsers.size === 0) {
    roomSockets.delete(roomId);
  }
}

export function pushSignalToUser(roomId: string, toUserId: string, signal: unknown) {
  const roomUsers = roomSockets.get(roomId);
  if (!roomUsers) return false;
  const sockets = roomUsers.get(toUserId);
  if (!sockets || sockets.size === 0) return false;

  const payload = JSON.stringify({ type: "SIGNAL", signal });
  let delivered = false;
  for (const ws of sockets) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(payload);
      delivered = true;
    }
  }
  return delivered;
}

export function disconnectUser(
  roomId: string,
  userId: string,
  code = 1008,
  reason = "Removed from meeting",
) {
  const roomUsers = roomSockets.get(roomId);
  if (!roomUsers) return;
  const userSockets = roomUsers.get(userId);
  if (!userSockets) return;
  for (const ws of userSockets) {
    try {
      ws.close(code, reason);
    } catch {
      ws.terminate();
    }
  }
  userSockets.clear();
  roomUsers.delete(userId);
  if (roomUsers.size === 0) {
    roomSockets.delete(roomId);
  }
}

export function setupCallWebSocketServer(server: HttpServer): WebSocketServer {
  const wss = new WebSocketServer({
    noServer: true,
    handleProtocols: (protocols) => {
      if (protocols.has("vidora-token")) {
        return "vidora-token";
      }
      if (protocols.has("vidora-auth")) {
        return "vidora-auth";
      }
      return false;
    },
  });

  // Hook into call.service signal generation
  onCallSignal((roomId, signal) => {
    pushSignalToUser(roomId, signal.toUserId, signal);
    if (signal.kind === "REMOVED") {
      setTimeout(() => {
        disconnectUser(roomId, signal.toUserId, 1008, "Removed from meeting");
      }, 50);
    }
    if (signal.kind === "MEETING_ENDED") {
      setTimeout(() => {
        const roomUsers = roomSockets.get(roomId);
        if (roomUsers) {
          for (const sockets of roomUsers.values()) {
            for (const ws of sockets) {
              try {
                ws.close(1000, "Meeting ended");
              } catch {
                ws.terminate();
              }
            }
          }
          roomSockets.delete(roomId);
        }
      }, 50);
    }
  });

  server.on("upgrade", async (req, socket, head) => {
    const pathname = new URL(req.url ?? "", "http://localhost").pathname;
    if (pathname === "/api/v1/calls/ws") {
      try {
        const { userId, roomId } = await verifyWsAuth(req);
        wss.handleUpgrade(req, socket, head, (ws) => {
          wss.emit("connection", ws, req, { userId, roomId });
        });
      } catch (err) {
        const statusCode = err instanceof CallError ? err.statusCode : 401;
        const statusText =
          statusCode === 403
            ? "Forbidden"
            : statusCode === 410
              ? "Gone"
              : statusCode === 404
                ? "Not Found"
                : "Unauthorized";
        socket.write(`HTTP/1.1 ${statusCode} ${statusText}\r\n\r\n`);
        socket.destroy();
      }
    }
  });

  wss.on("connection", (ws: WebSocket, _req: IncomingMessage, auth: { userId: string; roomId: string }) => {
    const { userId, roomId } = auth;
    const meta: SocketMeta = { userId, roomId, isAlive: true };
    socketMetaMap.set(ws, meta);
    addSocket(roomId, userId, ws);
    touchParticipantActivity(roomId, userId);

    // Send connection ACK
    ws.send(JSON.stringify({
      type: "CONNECTED",
      userId,
      roomId,
      timestamp: new Date().toISOString(),
    }));

    ws.on("pong", () => {
      const currentMeta = socketMetaMap.get(ws);
      if (currentMeta) currentMeta.isAlive = true;
      touchParticipantActivity(roomId, userId);
    });

    ws.on("message", (raw: string | Buffer) => {
      try {
        touchParticipantActivity(roomId, userId);
        const message = JSON.parse(raw.toString()) as {
          type?: string;
          toUserId?: string;
          kind?: string;
          payload?: unknown;
          patch?: { handRaised?: boolean; muted?: boolean; cameraOff?: boolean };
        };

        if (message.type === "PING") {
          ws.send(JSON.stringify({ type: "PONG" }));
          return;
        }

        if (message.type === "SIGNAL" && message.toUserId && message.kind) {
          sendCallSignal(userId, roomId, message.toUserId, message.kind, message.payload);
          return;
        }

        if (message.type === "STATE_UPDATE" && message.patch) {
          setParticipantState(userId, roomId, message.patch);
          return;
        }

        if (message.type === "GET_STATE") {
          const state = getMeetingState(userId, roomId);
          ws.send(JSON.stringify({ type: "STATE", state }));
          return;
        }
      } catch (error) {
        ws.send(JSON.stringify({
          type: "ERROR",
          message: error instanceof Error ? error.message : "Failed to process message",
        }));
      }
    });

    ws.on("close", () => {
      removeSocket(roomId, userId, ws);
    });

    ws.on("error", () => {
      removeSocket(roomId, userId, ws);
    });
  });

  // Heartbeat ping interval
  const pingInterval = setInterval(() => {
    for (const ws of wss.clients) {
      const meta = socketMetaMap.get(ws);
      if (!meta) continue;
      if (!meta.isAlive) {
        removeSocket(meta.roomId, meta.userId, ws);
        ws.terminate();
        continue;
      }
      meta.isAlive = false;
      ws.ping();
    }
  }, 30_000);

  wss.on("close", () => {
    clearInterval(pingInterval);
  });

  return wss;
}

export function getActiveSocketCount(roomId?: string): number {
  if (!roomId) {
    let count = 0;
    for (const users of roomSockets.values()) {
      for (const sockets of users.values()) {
        count += sockets.size;
      }
    }
    return count;
  }
  const users = roomSockets.get(roomId);
  if (!users) return 0;
  let count = 0;
  for (const sockets of users.values()) {
    count += sockets.size;
  }
  return count;
}
