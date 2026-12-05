import { createHmac, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import jwt from "jsonwebtoken";
import prisma from "../config/prisma.js";

export type Participant = {
  userId: string;
  name: string;
  joinedAt: string;
  handRaised: boolean;
  muted: boolean;
  cameraOff: boolean;
  role?: "HOST" | "CO_HOST" | "PARTICIPANT";
};

export type Signal = {
  seq: number;
  fromUserId: string;
  toUserId: string;
  kind: string;
  payload: unknown;
  createdAt: string;
};

export type ChatMessage = {
  id: string;
  userId: string;
  name: string;
  text: string;
  createdAt: string;
};

export type Room = {
  id: string; // meeting code
  dbId?: string; // database CUID
  title: string;
  description?: string | null;
  hostId: string;
  createdAt: number;
  locked: boolean;
  ended: boolean;
  endedAt: number | null;
  maxParticipants: number;
  removedUsers: Set<string>;
  coHostUserIds: Set<string>;
  chatRestricted: boolean;
  screenSharingRestricted: boolean;
  screenSharingUsers: Set<string>;
  participants: Map<string, Participant>;
  lastSeenAt: Map<string, number>;
  recentUnloadUsers?: Map<string, number>;
  signals: Signal[];
  chat: ChatMessage[];
  seq: number;
};

const rooms = new Map<string, Room>();
const ROOM_LIFETIME_MS = 6 * 60 * 60_000;
const ENDED_ROOM_GRACE_MS = 60_000;
const DEFAULT_PARTICIPANT_TIMEOUT_MS = 60_000;
const MIN_PARTICIPANT_TIMEOUT_MS = 30_000;
const UNLOAD_REFRESH_GRACE_MS = 15_000;
const DEFAULT_TURN_CREDENTIAL_TTL_SECONDS = 60 * 60;
const MIN_TURN_CREDENTIAL_TTL_SECONDS = 60;
const MAX_TURN_CREDENTIAL_TTL_SECONDS = 24 * 60 * 60;
const MAX_P2P_MESH_PARTICIPANTS = 4;
const DEFAULT_PRODUCTION_API_PUBLIC_URL = "https://vidora-platform.onrender.com";

function hasValidLiveKitConfiguration(): boolean {
  const url = process.env.LIVEKIT_URL?.trim();
  const apiKey = process.env.LIVEKIT_API_KEY?.trim();
  const apiSecret = process.env.LIVEKIT_API_SECRET?.trim();
  return Boolean(url && /^(?:wss?|https?):\/\/[^\s]+$/iu.test(url) && apiKey && apiSecret && apiSecret.length >= 16);
}

function effectiveRoomParticipantLimit(requestedLimit: number): number {
  const topologyLimit = hasValidLiveKitConfiguration() ? 100 : MAX_P2P_MESH_PARTICIPANTS;
  return Math.min(requestedLimit > 0 ? requestedLimit : 50, topologyLimit);
}

function turnCredentialTtlSeconds(): number {
  const rawTtl = process.env.TURN_CREDENTIAL_TTL_SECONDS?.trim() || process.env.TURN_TTL_SECONDS?.trim();
  const configured = rawTtl ? Number(rawTtl) : Number.NaN;
  return Number.isSafeInteger(configured) &&
    configured >= MIN_TURN_CREDENTIAL_TTL_SECONDS &&
    configured <= MAX_TURN_CREDENTIAL_TTL_SECONDS
    ? configured
    : DEFAULT_TURN_CREDENTIAL_TTL_SECONDS;
}

const participantLastReaction = new Map<string, number>();
export const ALLOWED_REACTION_EMOJIS = new Set(["❤️", "👍", "👏", "🎉", "🔥", "😂"]);
export const MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB
const ENCRYPTED_CHAT_PREFIX = "enc:v1:";
const ENCRYPTED_FILE_MAGIC = Buffer.from([0x56, 0x44, 0x46, 0x31]); // VDF1

function isEncryptedMeetingChat(text: string): boolean {
  if (!text.startsWith(ENCRYPTED_CHAT_PREFIX)) return false;
  const ciphertext = text.slice(ENCRYPTED_CHAT_PREFIX.length);
  return ciphertext.length >= 39 && /^[A-Za-z0-9_-]+$/u.test(ciphertext);
}

export const DANGEROUS_EXTENSIONS = new Set([
  ".exe", ".bat", ".cmd", ".sh", ".scr", ".msi", ".vbs", ".ps1", ".com",
  ".jar", ".pif", ".reg", ".hta", ".vbe", ".cpl", ".wsf", ".action", ".apk",
  ".app", ".bin", ".command", ".csh", ".gadget", ".inf1", ".ins", ".inx",
  ".ipa", ".isu", ".job", ".jse", ".ksh", ".lnk", ".msc", ".msp", ".mst",
  ".osx", ".out", ".paf", ".prg", ".rgs", ".sct", ".u3p", ".vb", ".vbscript",
  ".workflow", ".ws", ".wsc", ".wsh",
]);

export const DANGEROUS_MIMES = new Set([
  "application/x-msdownload",
  "application/x-sh",
  "application/x-bat",
  "application/x-dosexec",
  "application/x-executable",
  "application/x-msdos-program",
  "application/x-pie-executable",
]);

export function sanitizeFileName(rawName: string): string {
  const base = path.basename(rawName).trim();
  const cleaned = base.replace(/[\p{Cc}<>:"/\\|?*]/gu, "_").trim();
  return cleaned.slice(0, 200) || "shared-file";
}

function participantTimeoutMs(): number {
  const configured = Number(process.env.CALL_PARTICIPANT_TIMEOUT_MS);
  return Number.isSafeInteger(configured) && configured >= MIN_PARTICIPANT_TIMEOUT_MS && configured <= ROOM_LIFETIME_MS
    ? configured
    : DEFAULT_PARTICIPANT_TIMEOUT_MS;
}

export class CallError extends Error {
  constructor(message: string, public readonly statusCode: number) {
    super(message);
    this.name = "CallError";
  }
}

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/gu, "").toLowerCase();
  return host === "localhost" || host.endsWith(".localhost") || host === "::1" || /^127(?:\.\d{1,3}){3}$/u.test(host);
}

function getCallSignalingServerUrl(): string {
  const isProduction = process.env.NODE_ENV?.trim().toLowerCase() === "production";
  const configuredBase = process.env.API_PUBLIC_URL?.trim();
  const base = configuredBase || (isProduction ? DEFAULT_PRODUCTION_API_PUBLIC_URL : "http://localhost:5000");
  let parsed: URL;
  try {
    parsed = new URL(base);
  } catch {
    throw new CallError("Public call signaling URL is invalid.", 503);
  }

  if (
    !["http:", "https:"].includes(parsed.protocol) ||
    parsed.username.length > 0 || parsed.password.length > 0 || parsed.search.length > 0 || parsed.hash.length > 0 ||
    (isProduction && (parsed.protocol !== "https:" || isLoopbackHost(parsed.hostname)))
  ) {
    throw new CallError("Public call signaling URL is invalid.", 503);
  }

  const websocketProtocol = parsed.protocol === "https:" ? "wss:" : "ws:";
  const basePath = parsed.pathname.replace(/\/+$/u, "");
  return `${websocketProtocol}//${parsed.host}${basePath}/api/v1/calls/ws`;
}

export type CallSignalListener = (roomId: string, signal: Signal) => void;
let callSignalListener: CallSignalListener | null = null;

export function onCallSignal(listener: CallSignalListener | null) {
  callSignalListener = listener;
}

function emitSignal(room: Room, signal: Signal) {
  room.signals.push(signal);
  if (room.signals.length > 2000) {
    room.signals = room.signals.slice(-1000);
  }
  if (callSignalListener) {
    try {
      callSignalListener(room.id, signal);
    } catch {
      // Best-effort push to WebSocket clients
    }
  }
}

function cleanupRooms(now = Date.now()) {
  for (const [roomId, room] of rooms) {
    if (now - room.createdAt > ROOM_LIFETIME_MS || (room.endedAt !== null && now - room.endedAt >= ENDED_ROOM_GRACE_MS)) {
      rooms.delete(roomId);
      continue;
    }
    if (room.ended) continue;
    for (const [userId, lastSeen] of room.lastSeenAt) {
      if (now - lastSeen < participantTimeoutMs()) continue;
      room.participants.delete(userId);
      room.lastSeenAt.delete(userId);
      room.recentUnloadUsers?.delete(userId);
      room.coHostUserIds.delete(userId);
      room.screenSharingUsers.delete(userId);
      if (room.dbId && prisma?.meetingParticipant?.updateMany) {
        prisma.meetingParticipant.updateMany({
          where: { meetingId: room.dbId, userId, leftAt: null },
          data: { leftAt: new Date() },
        }).catch(() => undefined);
      }
      broadcast(room, userId, "PARTICIPANT_LEFT", { userId, reason: "STALE" });
      void transferHost(room, userId);
    }
  }
}

async function resolveRoom(id: string): Promise<Room> {
  cleanupRooms();
  const normalizedCode = id.trim().toUpperCase();
  let room = rooms.get(normalizedCode);
  if (room) return room;

  // Attempt to restore active room from database
  if (prisma?.meeting?.findFirst) {
    try {
      const dbMeeting = await prisma.meeting.findFirst({
        where: {
          OR: [{ code: normalizedCode }, { id: normalizedCode }],
        },
        include: {
          participants: {
            include: { user: { select: { id: true, name: true } } },
          },
          chats: {
            include: { user: { select: { id: true, name: true } } },
            orderBy: { createdAt: "asc" },
            take: 200,
          },
        },
      });

      if (dbMeeting) {
        const isEnded = dbMeeting.status === "ENDED" || dbMeeting.status === "CANCELLED";
        const coHosts = new Set<string>();
        const removed = new Set<string>();
        const participants = new Map<string, Participant>();
        const lastSeen = new Map<string, number>();
        const now = Date.now();

        for (const p of dbMeeting.participants) {
          if (p.isRemoved) {
            removed.add(p.userId);
            continue;
          }
          if (p.role === "CO_HOST") coHosts.add(p.userId);
          if (!p.leftAt && !isEnded) {
            participants.set(p.userId, {
              userId: p.userId,
              name: p.user.name,
              joinedAt: p.joinedAt.toISOString(),
              handRaised: p.isHandRaised,
              muted: p.isMuted,
              cameraOff: p.isCameraOff,
              role: p.role,
            });
            lastSeen.set(p.userId, now);
          }
        }

        const restoredChats: ChatMessage[] = (dbMeeting.chats || []).map((c) => ({
          id: c.id,
          userId: c.userId,
          name: c.user?.name || "Participant",
          text: c.text,
          createdAt: c.createdAt.toISOString(),
        }));

        room = {
          id: dbMeeting.code,
          dbId: dbMeeting.id,
          title: dbMeeting.title,
          description: dbMeeting.description,
          hostId: dbMeeting.hostId,
          createdAt: dbMeeting.createdAt.getTime(),
          locked: dbMeeting.isLocked,
          ended: isEnded,
          endedAt: dbMeeting.endedAt ? dbMeeting.endedAt.getTime() : null,
          maxParticipants: dbMeeting.maxParticipants,
          removedUsers: removed,
          coHostUserIds: coHosts,
          chatRestricted: dbMeeting.chatRestricted,
          screenSharingRestricted: dbMeeting.screenShareRestricted,
          screenSharingUsers: new Set(),
          participants,
          lastSeenAt: lastSeen,
          signals: [],
          chat: restoredChats,
          seq: 0,
        };
        rooms.set(dbMeeting.code, room);
        return room;
      }
    } catch {
      // Ignore database restoration error and fallback to throwing
    }
  }

  throw new CallError("Meeting not found or expired.", 404);
}

function roomOrThrow(id: string): Room {
  cleanupRooms();
  const normalizedCode = id.trim().toUpperCase();
  const room = rooms.get(normalizedCode);
  if (!room) {
    throw new CallError("Meeting not found or expired.", 404);
  }
  return room;
}

function participantOrThrow(room: Room, userId: string): Participant {
  const participant = room.participants.get(userId);
  if (!participant) throw new CallError("Join this meeting first.", 403);
  room.lastSeenAt.set(userId, Date.now());
  return participant;
}

/**
 * Refreshes participant liveness from active WebSocket heartbeats so mobile
 * browsers whose background HTTP timers are throttled are not evicted as stale.
 */
export function touchParticipantActivity(roomId: string, userId: string): boolean {
  const room = rooms.get(roomId.trim().toUpperCase());
  if (!room || room.ended || !room.participants.has(userId)) {
    return false;
  }
  room.lastSeenAt.set(userId, Date.now());
  return true;
}

function participantList(room: Room): Participant[] {
  return [...room.participants.values()];
}

function isModerator(room: Room, userId: string): boolean {
  return room.hostId === userId || room.coHostUserIds.has(userId);
}

function controlState(room: Room) {
  return {
    locked: room.locked,
    chatRestricted: room.chatRestricted,
    screenSharingRestricted: room.screenSharingRestricted,
    coHostUserIds: [...room.coHostUserIds],
    screenSharingUserIds: [...room.screenSharingUsers],
  };
}

function broadcast(room: Room, fromUserId: string, kind: string, payload: unknown) {
  for (const toUserId of room.participants.keys()) {
    if (toUserId === fromUserId) continue;
    emitSignal(room, {
      seq: ++room.seq,
      fromUserId,
      toUserId,
      kind,
      payload,
      createdAt: new Date().toISOString(),
    });
  }
}

async function transferHost(room: Room, departingUserId: string) {
  if (room.hostId !== departingUserId || !room.participants.size) return;
  const nextHostId = [...room.participants.keys()].find((userId) => room.coHostUserIds.has(userId))
    ?? room.participants.keys().next().value as string;
  room.hostId = nextHostId;
  room.coHostUserIds.delete(nextHostId);

  // Update in database
  if (room.dbId && prisma?.meeting?.update) {
    try {
      await prisma.meeting.update({
        where: { id: room.dbId },
        data: { hostId: nextHostId },
      });
      await prisma.meetingParticipant.updateMany({
        where: { meetingId: room.dbId, userId: nextHostId },
        data: { role: "HOST" },
      });
    } catch {
      // Best-effort DB persistence
    }
  }

  broadcast(room, departingUserId, "HOST_CHANGED", { hostId: nextHostId });
}

function setScreenShareState(room: Room, userId: string, sharing: boolean) {
  if (sharing && room.screenSharingRestricted && !isModerator(room, userId)) {
    throw new CallError("The host has disabled participant screen sharing in this meeting.", 403);
  }
  if (sharing) room.screenSharingUsers.add(userId);
  else room.screenSharingUsers.delete(userId);
  for (const toUserId of room.participants.keys()) {
    if (toUserId === userId) continue;
    emitSignal(room, {
      seq: ++room.seq,
      fromUserId: userId,
      toUserId,
      kind: "SCREEN_STATE",
      payload: { userId, sharing },
      createdAt: new Date().toISOString(),
    });
  }
  return { sharing, ...controlState(room) };
}

export function generateMeetingCode(): string {
  return randomUUID().replace(/-/gu, "").toUpperCase();
}

export function buildMeetingInvitationLink(code: string): string {
  const base = process.env.NODE_ENV?.trim().toLowerCase() === "production"
    ? "https://vidora-platform-umber.vercel.app"
    : (process.env.FRONTEND_URL || "http://localhost:5173").replace(/\/+$/u, "");
  return `${base}/?meeting=${encodeURIComponent(code)}`;
}

// ─── Public API Service Functions ───────────────────────────────────────────

export interface CreateMeetingInput {
  title?: string;
  description?: string;
  type?: "ONE_TO_ONE" | "GROUP";
  maxParticipants?: number;
}

export async function createMeeting(
  userId: string,
  titleOrInput: string | CreateMeetingInput = "Vidora meeting",
) {
  cleanupRooms();

  const title = typeof titleOrInput === "string"
    ? titleOrInput.trim() || "Vidora meeting"
    : (titleOrInput.title?.trim() || "Vidora meeting");
  const description = typeof titleOrInput === "object" ? titleOrInput.description?.trim() : undefined;
  const type = typeof titleOrInput === "object" && titleOrInput.type === "ONE_TO_ONE" ? "ONE_TO_ONE" : "GROUP";
  const requestedMaxParticipants = typeof titleOrInput === "object" && Number.isInteger(titleOrInput.maxParticipants) && (titleOrInput.maxParticipants ?? 0) > 0
    ? Math.min(100, titleOrInput.maxParticipants!)
    : 50;
  const maxParticipants = type === "ONE_TO_ONE"
    ? 2
    : effectiveRoomParticipantLimit(requestedMaxParticipants);

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, name: true, username: true },
  });
  if (!user) throw new CallError("User not found.", 404);

  const code = generateMeetingCode();
  const now = Date.now();
  let dbId: string | undefined;

  // Persist in database
  if (prisma?.meeting?.create) {
    try {
      const dbMeeting = await prisma.meeting.create({
        data: {
          code,
          title,
          description,
          hostId: userId,
          type,
          status: "ACTIVE",
          maxParticipants,
          participants: {
            create: {
              userId,
              role: "HOST",
            },
          },
        },
      });
      dbId = dbMeeting.id;
    } catch {
      // In mock environments where only prisma.user is mocked, continue with memory
    }
  }

  const participant: Participant = {
    userId,
    name: user.name,
    joinedAt: new Date().toISOString(),
    handRaised: false,
    muted: false,
    cameraOff: false,
    role: "HOST",
  };

  const room: Room = {
    id: code,
    dbId,
    title,
    description,
    hostId: userId,
    createdAt: now,
    locked: false,
    ended: false,
    endedAt: null,
    maxParticipants,
    removedUsers: new Set(),
    coHostUserIds: new Set(),
    chatRestricted: false,
    screenSharingRestricted: false,
    screenSharingUsers: new Set(),
    participants: new Map([[userId, participant]]),
    lastSeenAt: new Map([[userId, now]]),
    signals: [],
    chat: [],
    seq: 0,
  };
  rooms.set(code, room);

  const invitationLink = buildMeetingInvitationLink(code);

  return {
    id: code,
    code,
    title,
    description,
    hostId: userId,
    type,
    maxParticipants,
    invitationLink,
    startedAt: room.createdAt,
    participants: participantList(room),
    host: true,
    ...controlState(room),
    signalCursor: room.seq,
  };
}

export async function listUserMeetings(userId: string) {
  if (prisma?.meeting?.findMany) {
    try {
      const dbMeetings = await prisma.meeting.findMany({
        where: {
          OR: [
            { hostId: userId },
            { participants: { some: { userId, isRemoved: false } } },
          ],
        },
        include: {
          host: { select: { id: true, name: true, username: true } },
          _count: { select: { participants: true } },
        },
        orderBy: { createdAt: "desc" },
        take: 30,
      });

      return dbMeetings.map((m) => ({
        id: m.code,
        code: m.code,
        title: m.title,
        description: m.description,
        hostId: m.hostId,
        host: m.host,
        type: m.type,
        status: m.status,
        isLocked: m.isLocked,
        participantCount: m._count.participants,
        invitationLink: buildMeetingInvitationLink(m.code),
        startedAt: m.startedAt.toISOString(),
        endedAt: m.endedAt ? m.endedAt.toISOString() : null,
        createdAt: m.createdAt.toISOString(),
      }));
    } catch {
      // Fallback to in-memory list
    }
  }

  // Fallback from memory
  const userRooms = [...rooms.values()].filter(
    (r) => r.hostId === userId || r.participants.has(userId),
  );
  return userRooms.map((r) => ({
    id: r.id,
    code: r.id,
    title: r.title,
    description: r.description,
    hostId: r.hostId,
    type: "GROUP",
    status: r.ended ? "ENDED" : "ACTIVE",
    isLocked: r.locked,
    participantCount: r.participants.size,
    invitationLink: buildMeetingInvitationLink(r.id),
    startedAt: new Date(r.createdAt).toISOString(),
    endedAt: r.endedAt ? new Date(r.endedAt).toISOString() : null,
    createdAt: new Date(r.createdAt).toISOString(),
  }));
}

export async function getMeetingDetails(userId: string, codeOrId: string) {
  const room = await resolveRoom(codeOrId);
  if (room.removedUsers.has(userId)) {
    throw new CallError("You were removed from this meeting.", 403);
  }
  if (room.hostId !== userId && !room.participants.has(userId)) {
    throw new CallError("Join this meeting first.", 403);
  }

  return {
    id: room.id,
    code: room.id,
    title: room.title,
    description: room.description,
    hostId: room.hostId,
    status: room.ended ? "ENDED" : "ACTIVE",
    isLocked: room.locked,
    maxParticipants: effectiveRoomParticipantLimit(room.maxParticipants),
    participantCount: room.participants.size,
    invitationLink: buildMeetingInvitationLink(room.id),
    startedAt: new Date(room.createdAt).toISOString(),
    endedAt: room.endedAt ? new Date(room.endedAt).toISOString() : null,
    isHost: room.hostId === userId,
    isCoHost: room.coHostUserIds.has(userId),
    isParticipant: room.participants.has(userId),
    ...controlState(room),
  };
}

export async function joinMeeting(userId: string, id: string) {
  const room = await resolveRoom(id);

  if (room.ended) throw new CallError("This meeting has ended.", 410);
  if (room.removedUsers.has(userId)) {
    throw new CallError("You were removed from this meeting.", 403);
  }

  const existing = room.participants.get(userId);
  if (existing) {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { name: true } });
    if (!user) throw new CallError("User not found.", 404);
    const refreshed: Participant = {
      ...existing,
      name: user.name,
    };
    room.participants.set(userId, refreshed);
    room.lastSeenAt.set(userId, Date.now());
    if (room.dbId && prisma?.meetingParticipant?.updateMany) {
      prisma.meetingParticipant.updateMany({
        where: { meetingId: room.dbId, userId },
        data: { lastSeenAt: new Date(), leftAt: null },
      }).catch(() => undefined);
    }
    broadcast(room, userId, "PARTICIPANT_JOINED", { userId, name: user.name, rejoined: true });

    return {
      id: room.id,
      code: room.id,
      title: room.title,
      hostId: room.hostId,
      startedAt: room.createdAt,
      participants: participantList(room),
      host: room.hostId === userId,
      chat: room.chat,
      ...controlState(room),
      signalCursor: room.seq,
    };
  }

  const unloadAt = room.recentUnloadUsers?.get(userId);
  const hasRefreshGrace = typeof unloadAt === "number" && Date.now() - unloadAt <= UNLOAD_REFRESH_GRACE_MS;

  if (room.locked && room.hostId !== userId && !room.coHostUserIds.has(userId) && !hasRefreshGrace) {
    throw new CallError("The host locked this meeting.", 403);
  }

  const limit = effectiveRoomParticipantLimit(room.maxParticipants);
  if (room.participants.size >= limit) {
    throw new CallError(`This meeting has reached its ${limit} participant limit.`, 409);
  }

  const user = await prisma.user.findUnique({ where: { id: userId }, select: { name: true } });
  if (!user) throw new CallError("User not found.", 404);

  if (room.participants.size === 0 && room.hostId !== userId) {
    room.hostId = userId;
  }

  const role: "HOST" | "CO_HOST" | "PARTICIPANT" = room.hostId === userId
    ? "HOST"
    : room.coHostUserIds.has(userId)
      ? "CO_HOST"
      : "PARTICIPANT";

  // Persist participant in PostgreSQL
  if (room.dbId && prisma?.meetingParticipant?.upsert) {
    try {
      await prisma.meetingParticipant.upsert({
        where: { meetingId_userId: { meetingId: room.dbId, userId } },
        update: {
          leftAt: null,
          lastSeenAt: new Date(),
          isRemoved: false,
          role,
        },
        create: {
          meetingId: room.dbId,
          userId,
          role,
        },
      });
    } catch {
      // In mock environments continue gracefully
    }
  }

  room.participants.set(userId, {
    userId,
    name: user.name,
    joinedAt: new Date().toISOString(),
    handRaised: false,
    muted: false,
    cameraOff: false,
    role,
  });
  room.lastSeenAt.set(userId, Date.now());
  room.recentUnloadUsers?.delete(userId);
  broadcast(room, userId, "PARTICIPANT_JOINED", { userId, name: user.name });

  return {
    id: room.id,
    code: room.id,
    title: room.title,
    hostId: room.hostId,
    startedAt: room.createdAt,
    participants: participantList(room),
    host: room.hostId === userId,
    chat: room.chat,
    ...controlState(room),
    signalCursor: room.seq,
  };
}

export async function leaveMeeting(userId: string, roomId: string, reason?: string) {
  let room: Room;
  try {
    room = await resolveRoom(roomId);
  } catch {
    return { left: true }; // Idempotent leave
  }

  if (!room.participants.has(userId)) {
    return { left: true }; // Idempotent leave
  }

  if (reason === "UNLOAD" && !room.ended && !room.removedUsers.has(userId)) {
    (room.recentUnloadUsers ??= new Map()).set(userId, Date.now());
  } else {
    room.recentUnloadUsers?.delete(userId);
  }

  room.participants.delete(userId);
  room.lastSeenAt.delete(userId);
  room.coHostUserIds.delete(userId);
  room.screenSharingUsers.delete(userId);

  // Update in database
  if (room.dbId && prisma?.meetingParticipant?.updateMany) {
    try {
      await prisma.meetingParticipant.updateMany({
        where: { meetingId: room.dbId, userId },
        data: { leftAt: new Date() },
      });
    } catch {
      // Best effort DB update
    }
  }

  broadcast(room, userId, "PARTICIPANT_LEFT", { userId });

  if (!room.participants.size) {
    rooms.delete(room.id);
  } else {
    await transferHost(room, userId);
  }

  return { left: true };
}

export async function hostControl(
  userId: string,
  roomId: string,
  action: CallControlAction,
  targetUserId?: string,
) {
  const room = await resolveRoom(roomId);
  if (room.ended) throw new CallError("This meeting has ended.", 410);

  participantOrThrow(room, userId);

  const hostOnlyAction = ["LOCK", "UNLOCK", "REMOVE", "END", "CANCEL", "ASSIGN_COHOST", "REVOKE_COHOST"].includes(action);
  const restrictionAction = ["RESTRICT_CHAT", "ALLOW_CHAT", "RESTRICT_SCREEN_SHARING", "ALLOW_SCREEN_SHARING", "MUTE_PARTICIPANT"].includes(action);

  if (hostOnlyAction && room.hostId !== userId) {
    throw new CallError("Only the host can manage this meeting.", 403);
  }
  if (restrictionAction && !isModerator(room, userId)) {
    throw new CallError("Only the host or a co-host can change participant restrictions.", 403);
  }

  if (action === "LOCK") {
    room.locked = true;
    if (room.dbId && prisma?.meeting?.update) {
      await prisma.meeting.update({ where: { id: room.dbId }, data: { isLocked: true } }).catch(() => undefined);
    }
  }
  if (action === "UNLOCK") {
    room.locked = false;
    if (room.dbId && prisma?.meeting?.update) {
      await prisma.meeting.update({ where: { id: room.dbId }, data: { isLocked: false } }).catch(() => undefined);
    }
  }

  if (action === "ASSIGN_COHOST" || action === "REVOKE_COHOST") {
    if (!targetUserId || targetUserId === room.hostId || !room.participants.has(targetUserId)) {
      throw new CallError("Choose another participant in this meeting.", 404);
    }
    if (action === "ASSIGN_COHOST") {
      room.coHostUserIds.add(targetUserId);
      const participant = room.participants.get(targetUserId);
      if (participant) participant.role = "CO_HOST";
      if (room.dbId && prisma?.meetingParticipant?.updateMany) {
        await prisma.meetingParticipant.updateMany({
          where: { meetingId: room.dbId, userId: targetUserId },
          data: { role: "CO_HOST" },
        }).catch(() => undefined);
      }
    } else {
      room.coHostUserIds.delete(targetUserId);
      const participant = room.participants.get(targetUserId);
      if (participant) participant.role = "PARTICIPANT";
      if (room.dbId && prisma?.meetingParticipant?.updateMany) {
        await prisma.meetingParticipant.updateMany({
          where: { meetingId: room.dbId, userId: targetUserId },
          data: { role: "PARTICIPANT" },
        }).catch(() => undefined);
      }
      if (room.screenSharingRestricted && room.screenSharingUsers.delete(targetUserId)) {
        emitSignal(room, {
          seq: ++room.seq,
          fromUserId: userId,
          toUserId: targetUserId,
          kind: "SCREEN_SHARE_STOP",
          payload: {},
          createdAt: new Date().toISOString(),
        });
      }
    }
  }

  if (action === "RESTRICT_CHAT") {
    room.chatRestricted = true;
    if (room.dbId && prisma?.meeting?.update) {
      await prisma.meeting.update({ where: { id: room.dbId }, data: { chatRestricted: true } }).catch(() => undefined);
    }
  }
  if (action === "ALLOW_CHAT") {
    room.chatRestricted = false;
    if (room.dbId && prisma?.meeting?.update) {
      await prisma.meeting.update({ where: { id: room.dbId }, data: { chatRestricted: false } }).catch(() => undefined);
    }
  }

  if (action === "RESTRICT_SCREEN_SHARING") {
    room.screenSharingRestricted = true;
    if (room.dbId && prisma?.meeting?.update) {
      await prisma.meeting.update({ where: { id: room.dbId }, data: { screenShareRestricted: true } }).catch(() => undefined);
    }
    for (const sharerId of [...room.screenSharingUsers]) {
      if (isModerator(room, sharerId)) continue;
      room.screenSharingUsers.delete(sharerId);
      emitSignal(room, {
        seq: ++room.seq,
        fromUserId: userId,
        toUserId: sharerId,
        kind: "SCREEN_SHARE_STOP",
        payload: {},
        createdAt: new Date().toISOString(),
      });
    }
  }
  if (action === "ALLOW_SCREEN_SHARING") {
    room.screenSharingRestricted = false;
    if (room.dbId && prisma?.meeting?.update) {
      await prisma.meeting.update({ where: { id: room.dbId }, data: { screenShareRestricted: false } }).catch(() => undefined);
    }
  }

  if (action === "MUTE_PARTICIPANT") {
    if (!targetUserId || !room.participants.has(targetUserId)) {
      throw new CallError("Participant not found.", 404);
    }
    const target = room.participants.get(targetUserId)!;
    target.muted = true;
    if (room.dbId && prisma?.meetingParticipant?.updateMany) {
      await prisma.meetingParticipant.updateMany({
        where: { meetingId: room.dbId, userId: targetUserId },
        data: { isMuted: true },
      }).catch(() => undefined);
    }
    emitSignal(room, {
      seq: ++room.seq,
      fromUserId: userId,
      toUserId: targetUserId,
      kind: "MUTE_REQUEST",
      payload: { forced: true },
      createdAt: new Date().toISOString(),
    });
    broadcast(room, userId, "PARTICIPANT_STATE", target);
  }

  if (action === "REMOVE" && targetUserId) {
    if (!room.participants.has(targetUserId) || targetUserId === room.hostId) {
      throw new CallError("Participant not found.", 404);
    }
    emitSignal(room, {
      seq: ++room.seq,
      fromUserId: userId,
      toUserId: targetUserId,
      kind: "REMOVED",
      payload: {},
      createdAt: new Date().toISOString(),
    });
    room.participants.delete(targetUserId);
    room.lastSeenAt.delete(targetUserId);
    room.recentUnloadUsers?.delete(targetUserId);
    room.coHostUserIds.delete(targetUserId);
    room.screenSharingUsers.delete(targetUserId);
    room.removedUsers.add(targetUserId);

    if (room.dbId && prisma?.meetingParticipant?.updateMany) {
      await prisma.meetingParticipant.updateMany({
        where: { meetingId: room.dbId, userId: targetUserId },
        data: { isRemoved: true, leftAt: new Date() },
      }).catch(() => undefined);
    }

    for (const toUserId of room.participants.keys()) {
      if (toUserId === userId) continue;
      emitSignal(room, {
        seq: ++room.seq,
        fromUserId: targetUserId,
        toUserId,
        kind: "PARTICIPANT_LEFT",
        payload: { userId: targetUserId },
        createdAt: new Date().toISOString(),
      });
    }
  }

  if (action === "END" || action === "CANCEL") {
    broadcast(room, userId, "MEETING_ENDED", {});
    room.ended = true;
    room.endedAt = Date.now();

    const targetStatus = action === "CANCEL" ? "CANCELLED" : "ENDED";
    if (room.dbId && prisma?.meeting?.update) {
      await prisma.meeting.update({
        where: { id: room.dbId },
        data: { status: targetStatus, endedAt: new Date() },
      }).catch(() => undefined);
      await prisma.meetingParticipant.updateMany({
        where: { meetingId: room.dbId, leftAt: null },
        data: { leftAt: new Date() },
      }).catch(() => undefined);
    }

    const timer = setTimeout(() => {
      if (rooms.get(room.id) === room) rooms.delete(room.id);
    }, ENDED_ROOM_GRACE_MS);
    timer.unref?.();
  }

  return controlState(room);
}

/**
 * Verifies that a user is authorized and eligible to connect/reconnect to a meeting.
 * Ensures the meeting has not ended, the user has not been kicked/removed,
 * and the meeting is not locked to non-participants.
 */
export async function checkParticipantEligibility(userId: string, roomId: string): Promise<boolean> {
  const room = await resolveRoom(roomId);
  if (room.ended) {
    throw new CallError("This meeting has ended.", 410);
  }
  if (room.removedUsers.has(userId)) {
    throw new CallError("You were removed from this meeting.", 403);
  }
  if (room.locked && room.hostId !== userId && !room.coHostUserIds.has(userId) && !room.participants.has(userId)) {
    throw new CallError("The host locked this meeting.", 403);
  }
  if (!room.participants.has(userId)) {
    throw new CallError("Join this meeting first.", 403);
  }
  return true;
}

/**
 * Generates secure, short-lived meeting access credentials.
 * If LiveKit SFU credentials are configured in the environment, generates an official
 * LiveKit access token with video room grants.
 * Otherwise, generates a signed Vidora WebSocket meeting access token.
 */
export async function generateParticipantMeetingToken(userId: string, roomId: string) {
  const room = await resolveRoom(roomId);
  if (room.ended) throw new CallError("This meeting has ended.", 410);

  const participant = participantOrThrow(room, userId);
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, name: true, username: true },
  });
  if (!user) throw new CallError("User not found.", 404);

  const isHost = room.hostId === userId;
  const isCoHost = room.coHostUserIds.has(userId);
  const role = isHost ? "HOST" : isCoHost ? "CO_HOST" : "PARTICIPANT";
  const ttlSeconds = 60 * 60; // 1 hour
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000).toISOString();

  // Check if LiveKit credentials are configured
  const livekitUrl = process.env.LIVEKIT_URL?.trim();
  const livekitApiKey = process.env.LIVEKIT_API_KEY?.trim();
  const livekitApiSecret = process.env.LIVEKIT_API_SECRET?.trim();
  const livekitUrlValid = Boolean(livekitUrl && /^(?:wss?|https?):\/\/[^\s]+$/iu.test(livekitUrl));

  if (livekitUrlValid && livekitApiKey && livekitApiSecret && livekitApiSecret.length >= 16) {
    const now = Math.floor(Date.now() / 1000);
    const token = jwt.sign(
      {
        iss: livekitApiKey,
        sub: userId,
        name: user.name,
        video: {
          room: room.id,
          roomJoin: true,
          canPublish: true,
          canSubscribe: true,
          canPublishData: true,
          roomAdmin: isHost || isCoHost,
        },
        metadata: JSON.stringify({ userId, username: user.username, role }),
        iat: now,
        exp: now + ttlSeconds,
        nbf: now,
      },
      livekitApiSecret,
      { algorithm: "HS256" },
    );

    return {
      token,
      provider: "livekit" as const,
      serverUrl: livekitUrl!,
      roomCode: room.id,
      meetingId: room.dbId ?? room.id,
      role,
      expiresAt,
    };
  }

  const fallbackReason = !livekitUrl && !livekitApiKey && !livekitApiSecret
    ? "livekit_not_configured"
    : !livekitUrlValid
      ? "livekit_invalid_url"
      : !livekitApiSecret || livekitApiSecret.length < 16
        ? "livekit_secret_too_short"
        : "livekit_incomplete_credentials";

  // Fallback to Vidora signaling token
  const secret = process.env.JWT_SECRET?.trim();
  if (!secret || secret.length < 32) {
    throw new CallError("Call service is not configured correctly.", 503);
  }
  const now = Math.floor(Date.now() / 1000);
  const token = jwt.sign(
    {
      sub: userId,
      userId,
      name: user.name,
      username: user.username,
      roomId: room.id,
      roomCode: room.id,
      meetingId: room.dbId ?? room.id,
      role,
      type: "CALL_ACCESS_TOKEN",
      iat: now,
      exp: now + ttlSeconds,
    },
    secret,
    { algorithm: "HS256" },
  );

  const serverUrl = getCallSignalingServerUrl();

  return {
    token,
    provider: "webrtc-signaling" as const,
    fallbackReason,
    serverUrl,
    roomCode: room.id,
    meetingId: room.dbId ?? room.id,
    role,
    expiresAt,
  };
}

export function sendCallSignal(
  userId: string,
  roomId: string,
  toUserId: string,
  kind: string,
  payload: unknown,
) {
  const room = roomOrThrow(roomId.toUpperCase());
  if (room.ended) throw new CallError("This meeting has ended.", 410);
  participantOrThrow(room, userId);
  if (kind !== "REACTION" && kind !== "CHAT" && kind !== "FILE_SHARED") {
    if (!room.participants.has(toUserId) || toUserId === userId) {
      throw new CallError("Signal recipient is not in this meeting.", 404);
    }
  }
  if (!["OFFER", "ANSWER", "ICE", "NEGOTIATION_RESET", "CHAT", "HAND_RAISED", "MUTE_REQUEST", "CAMERA_STATE", "SCREEN_STATE", "REACTION", "FILE_SHARED"].includes(kind)) {
    throw new CallError("Unsupported meeting signal.", 400);
  }
  if (kind === "NEGOTIATION_RESET") {
    const reset = typeof payload === "object" && payload !== null ? payload as Record<string, unknown> : null;
    if (
      !reset || reset.version !== 1 || (reset.phase !== "request" && reset.phase !== "ack") ||
      reset.roomId !== room.id || typeof reset.negotiationId !== "string" ||
      reset.negotiationId.length < 8 || reset.negotiationId.length > 128 ||
      typeof reset.recoveryId !== "string" || reset.recoveryId.length < 8 || reset.recoveryId.length > 128
    ) {
      throw new CallError("Negotiation recovery details are invalid.", 400);
    }
  }
  if (kind === "MUTE_REQUEST" && !isModerator(room, userId)) {
    throw new CallError("Only the host or a co-host can request that a participant mute.", 403);
  }
  if (kind === "SCREEN_STATE") {
    const sharing = typeof payload === "object" && payload !== null && "sharing" in payload
      ? (payload as { sharing: unknown }).sharing
      : null;
    if (typeof sharing !== "boolean") throw new CallError("Screen-sharing state is invalid.", 400);
    return setScreenShareState(room, userId, sharing);
  }
  if (kind === "REACTION") {
    const rawEmoji = typeof payload === "object" && payload !== null && "emoji" in payload
      ? (payload as { emoji: unknown }).emoji
      : payload;
    const emoji = typeof rawEmoji === "string" ? rawEmoji.trim() : "";
    if (!ALLOWED_REACTION_EMOJIS.has(emoji)) {
      throw new CallError("Reaction must be one of: ❤️, 👍, 👏, 🎉, 🔥, 😂.", 400);
    }
    const now = Date.now();
    const lastReaction = participantLastReaction.get(userId) ?? 0;
    if (now - lastReaction < 1000) {
      throw new CallError("Please wait before sending another reaction.", 429);
    }
    participantLastReaction.set(userId, now);
    const participant = participantOrThrow(room, userId);
    const reactionPayload = {
      id: randomUUID(),
      emoji,
      fromUserId: userId,
      senderName: participant.name,
      createdAt: new Date().toISOString(),
    };
    for (const to of room.participants.keys()) {
      emitSignal(room, {
        seq: ++room.seq,
        fromUserId: userId,
        toUserId: to,
        kind: "REACTION",
        payload: reactionPayload,
        createdAt: reactionPayload.createdAt,
      });
    }
    return { sent: true, ...reactionPayload };
  }
  if (kind === "CHAT") {
    if (room.chatRestricted && !isModerator(room, userId)) {
      throw new CallError("The host has disabled participant chat in this meeting.", 403);
    }
    const text = typeof payload === "object" && payload !== null && "text" in payload
      ? (payload as { text: unknown }).text
      : null;
    if (typeof text !== "string" || text.length > 6000 || !isEncryptedMeetingChat(text.trim())) {
      throw new CallError("Chat messages must be end-to-end encrypted and no longer than 1,000 characters.", 400);
    }
    const participant = participantOrThrow(room, userId);
    const message = {
      id: randomUUID(),
      userId,
      name: participant.name,
      text: text.trim(),
      createdAt: new Date().toISOString(),
    };
    room.chat.push(message);
    room.chat = room.chat.slice(-200);

    // Persist chat in PostgreSQL if dbId is present
    if (room.dbId && prisma?.meetingChat?.create) {
      prisma.meetingChat.create({
        data: {
          meetingId: room.dbId,
          userId,
          text: message.text,
        },
      }).catch(() => undefined);
    }

    for (const to of room.participants.keys()) {
      emitSignal(room, {
        seq: ++room.seq,
        fromUserId: userId,
        toUserId: to,
        kind: "CHAT",
        payload: message,
        createdAt: message.createdAt,
      });
    }
    return { sent: true };
  }
  emitSignal(room, {
    seq: ++room.seq,
    fromUserId: userId,
    toUserId,
    kind,
    payload,
    createdAt: new Date().toISOString(),
  });
  return { sent: true };
}

export function getCallSignals(userId: string, roomId: string, after: number) {
  const room = roomOrThrow(roomId.toUpperCase());
  if (!room.participants.has(userId)) {
    const removed = room.signals.filter((signal) => signal.toUserId === userId && signal.kind === "REMOVED" && signal.seq > after);
    if (removed.length) return removed.slice(0, 100);
    throw new CallError("Join this meeting first.", 403);
  }
  room.lastSeenAt.set(userId, Date.now());
  return room.signals.filter((signal) => signal.toUserId === userId && signal.seq > after).slice(0, 100);
}

export function getMeetingState(userId: string, roomId: string) {
  const room = roomOrThrow(roomId.toUpperCase());
  if (room.ended) throw new CallError("This meeting has ended.", 410);
  participantOrThrow(room, userId);
  return {
    id: room.id,
    code: room.id,
    title: room.title,
    hostId: room.hostId,
    startedAt: room.createdAt,
    host: room.hostId === userId,
    participants: participantList(room),
    chat: room.chat,
    ...controlState(room),
  };
}

type IceServerEntry = { urls: string | string[]; username?: string; credential?: string };

let lastTurnWarnKey = "";
let lastManagedTurnWarnKey = "";

function parseIceUrlList(rawValue: string | undefined, pattern: RegExp): string[] {
  return (rawValue ?? "")
    .split(/[,\s;]+/u)
    .map((entry) => entry.trim().replace(/^['"]|['"]$/gu, ""))
    .filter((entry) => pattern.test(entry));
}

function normalizeDynamicIceServers(raw: unknown): IceServerEntry[] {
  const items = Array.isArray(raw) ? raw : raw && typeof raw === "object" ? [raw] : [];
  if (items.length === 0) return [];
  const entries: IceServerEntry[] = [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const server = item as { urls?: unknown; username?: unknown; credential?: unknown };
    const urls = (Array.isArray(server.urls) ? server.urls : [server.urls])
      .filter((url): url is string => typeof url === "string" && /^turns?:[^\s,@]+$/iu.test(url.trim()))
      .map((url) => url.trim());
    if (
      urls.length > 0 &&
      typeof server.username === "string" &&
      server.username.length > 0 &&
      typeof server.credential === "string" &&
      server.credential.length > 0
    ) {
      entries.push({
        urls: urls.length === 1 ? urls[0] : urls,
        username: server.username,
        credential: server.credential,
      });
    }
  }
  return entries;
}

export function getCallIceConfig(userId: string, roomId: string) {
  const room = roomOrThrow(roomId.toUpperCase());
  if (room.ended) throw new CallError("This meeting has ended.", 410);
  participantOrThrow(room, userId);

  const configuredStunUrls = parseIceUrlList(process.env.CALL_STUN_URL, /^stuns?:[^\s,@]+$/iu);
  const stunEntry = configuredStunUrls.length > 1
    ? { urls: configuredStunUrls }
    : { urls: configuredStunUrls[0] ?? "stun:stun.l.google.com:19302" };

  const iceServers: IceServerEntry[] = [stunEntry];
  const rawTurnUrls = process.env.TURN_URLS?.trim() ? process.env.TURN_URLS : process.env.TURN_URL;
  const turnUrls = parseIceUrlList(rawTurnUrls, /^turns?:[^\s,@]+$/iu);
  const sharedSecret = process.env.TURN_SHARED_SECRET?.trim();
  const staticUsername = process.env.TURN_USERNAME?.trim();
  const staticCredential = process.env.TURN_CREDENTIAL?.trim();

  if (turnUrls.length && sharedSecret && sharedSecret.length >= 32) {
    const expiresAt = Math.floor(Date.now() / 1000) + turnCredentialTtlSeconds();
    const username = `${expiresAt}:${userId}`;
    const credential = createHmac("sha1", sharedSecret).update(username).digest("base64");
    iceServers.push({ urls: turnUrls, username, credential });
  } else if (turnUrls.length && staticUsername && staticCredential) {
    iceServers.push({ urls: turnUrls, username: staticUsername, credential: staticCredential });
  } else if (rawTurnUrls?.trim()) {
    const warnKey = `${turnUrls.length}:${Boolean(sharedSecret)}:${sharedSecret?.length ?? 0}:${Boolean(staticUsername && staticCredential)}`;
    if (warnKey !== lastTurnWarnKey) {
      lastTurnWarnKey = warnKey;
      console.warn(
        `[call-ice] TURN_URLS/TURN_URL ignored because credentials are incomplete or invalid (validTurnUrls=${turnUrls.length}, sharedSecretLenOk=${Boolean(sharedSecret && sharedSecret.length >= 32)}, staticCredsSet=${Boolean(staticUsername && staticCredential)}).`,
      );
    }
  }
  return { iceServers };
}

export async function resolveCallIceConfig(userId: string, roomId: string) {
  const baseConfig = getCallIceConfig(userId, roomId);
  const hasTurn = baseConfig.iceServers.some((entry) => {
    const urls = Array.isArray(entry.urls) ? entry.urls : [entry.urls];
    return urls.some((url) => /^turns?:/iu.test(url));
  });
  if (hasTurn) return baseConfig;

  const cfTokenId = process.env.CLOUDFLARE_TURN_TOKEN_ID?.trim();
  const cfApiToken = process.env.CLOUDFLARE_TURN_API_TOKEN?.trim();
  if (cfTokenId && cfApiToken) {
    try {
      const response = await fetch(
        `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(cfTokenId)}/credentials/generate-ice-servers`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${cfApiToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ ttl: turnCredentialTtlSeconds() }),
          signal: AbortSignal.timeout(3000),
        },
      );
      if (response.ok) {
        const data = await response.json() as { iceServers?: unknown };
        const turnEntries = normalizeDynamicIceServers(data?.iceServers);
        if (turnEntries.length > 0) {
          return { iceServers: [...baseConfig.iceServers, ...turnEntries] };
        }
        if (lastManagedTurnWarnKey !== "cf:empty") {
          lastManagedTurnWarnKey = "cf:empty";
          console.warn("[call-ice] Managed Cloudflare TURN response did not contain usable TURN servers; falling back to STUN.");
        }
      } else if (lastManagedTurnWarnKey !== `cf:${response.status}`) {
        lastManagedTurnWarnKey = `cf:${response.status}`;
        console.warn(`[call-ice] Managed Cloudflare TURN request failed with HTTP ${response.status}; falling back to STUN.`);
      }
    } catch {
      console.warn("[call-ice] Managed Cloudflare TURN credential fetch failed; falling back to STUN.");
    }
  }

  const meteredQueryKeyApproved = process.env.METERED_TURN_QUERY_KEY_APPROVED?.trim().toLowerCase() === "true";
  const meteredDomain = process.env.METERED_TURN_DOMAIN?.trim().replace(/^https?:\/\//iu, "").replace(/\/+$/u, "");
  const meteredCredentialApiKey = process.env.METERED_TURN_CREDENTIAL_API_KEY?.trim();
  if (meteredDomain && meteredCredentialApiKey && !meteredQueryKeyApproved) {
    if (lastManagedTurnWarnKey !== "metered:unapproved") {
      lastManagedTurnWarnKey = "metered:unapproved";
      console.warn("[call-ice] METERED_TURN_DOMAIN and METERED_TURN_CREDENTIAL_API_KEY are set, but METERED_TURN_QUERY_KEY_APPROVED is not \"true\"; skipping Metered TURN.");
    }
  } else if (meteredQueryKeyApproved && meteredDomain && meteredCredentialApiKey && /^[A-Za-z0-9.-]+$/u.test(meteredDomain)) {
    try {
      // Metered documents apiKey as a required query parameter for this endpoint.
      // This stays opt-in because query strings can be captured by provider/proxy logs.
      const response = await fetch(
        `https://${meteredDomain}/api/v1/turn/credentials?apiKey=${encodeURIComponent(meteredCredentialApiKey)}`,
        { signal: AbortSignal.timeout(3000) },
      );
      if (response.ok) {
        const data = await response.json() as unknown;
        const payload = data && typeof data === "object" && "iceServers" in data
          ? (data as { iceServers?: unknown }).iceServers
          : data;
        const turnEntries = normalizeDynamicIceServers(payload);
        if (turnEntries.length > 0) {
          return { iceServers: [...baseConfig.iceServers, ...turnEntries] };
        }
        if (lastManagedTurnWarnKey !== "metered:empty") {
          lastManagedTurnWarnKey = "metered:empty";
          console.warn("[call-ice] Managed Metered TURN response did not contain usable TURN servers; falling back to STUN.");
        }
      } else if (lastManagedTurnWarnKey !== `metered:${response.status}`) {
        lastManagedTurnWarnKey = `metered:${response.status}`;
        console.warn(`[call-ice] Managed Metered TURN request failed with HTTP ${response.status}; falling back to STUN.`);
      }
    } catch {
      console.warn("[call-ice] Managed Metered TURN credential fetch failed; falling back to STUN.");
    }
  }

  return baseConfig;
}

export function setParticipantState(
  userId: string,
  roomId: string,
  patch: { handRaised?: boolean; muted?: boolean; cameraOff?: boolean },
) {
  const room = roomOrThrow(roomId.toUpperCase());
  if (room.ended) throw new CallError("This meeting has ended.", 410);
  const participant = participantOrThrow(room, userId);
  Object.assign(participant, patch);

  // Update in database
  if (room.dbId && prisma?.meetingParticipant?.updateMany) {
    prisma.meetingParticipant.updateMany({
      where: { meetingId: room.dbId, userId },
      data: {
        isHandRaised: participant.handRaised,
        isMuted: participant.muted,
        isCameraOff: participant.cameraOff,
      },
    }).catch(() => undefined);
  }

  broadcast(room, userId, "PARTICIPANT_STATE", participant);
  return participant;
}

export type CallControlAction =
  | "LOCK"
  | "UNLOCK"
  | "REMOVE"
  | "END"
  | "CANCEL"
  | "ASSIGN_COHOST"
  | "REVOKE_COHOST"
  | "RESTRICT_CHAT"
  | "ALLOW_CHAT"
  | "RESTRICT_SCREEN_SHARING"
  | "ALLOW_SCREEN_SHARING"
  | "MUTE_PARTICIPANT";

export function setParticipantScreenSharing(userId: string, roomId: string, sharing: boolean) {
  const room = roomOrThrow(roomId.toUpperCase());
  if (room.ended) throw new CallError("This meeting has ended.", 410);
  participantOrThrow(room, userId);
  return setScreenShareState(room, userId, sharing);
}

export async function getMeetingChatHistory(userId: string, roomId: string): Promise<ChatMessage[]> {
  const room = await resolveRoom(roomId);
  if (room.ended) throw new CallError("This meeting has ended.", 410);
  participantOrThrow(room, userId);

  if (room.dbId && prisma?.meetingChat?.findMany) {
    try {
      const records = await prisma.meetingChat.findMany({
        where: { meetingId: room.dbId },
        include: { user: { select: { id: true, name: true } } },
        orderBy: { createdAt: "asc" },
        take: 200,
      });
      return records.map((r) => ({
        id: r.id,
        userId: r.userId,
        name: r.user.name,
        text: r.text,
        createdAt: r.createdAt.toISOString(),
      }));
    } catch {
      // Fallback to in-memory messages
    }
  }

  return room.chat;
}

export async function postMeetingChat(userId: string, roomId: string, text: string): Promise<ChatMessage> {
  const room = await resolveRoom(roomId);
  if (room.ended) throw new CallError("This meeting has ended.", 410);
  const participant = participantOrThrow(room, userId);

  if (room.chatRestricted && !isModerator(room, userId)) {
    throw new CallError("The host has disabled participant chat in this meeting.", 403);
  }

  const trimmed = typeof text === "string" ? text.trim() : "";
  if (trimmed.length > 6000 || !isEncryptedMeetingChat(trimmed)) {
    throw new CallError("Chat messages must be end-to-end encrypted and no longer than 1,000 characters.", 400);
  }

  const message: ChatMessage = {
    id: randomUUID(),
    userId,
    name: participant.name,
    text: trimmed,
    createdAt: new Date().toISOString(),
  };

  room.chat.push(message);
  room.chat = room.chat.slice(-200);

  if (room.dbId && prisma?.meetingChat?.create) {
    try {
      const created = await prisma.meetingChat.create({
        data: {
          meetingId: room.dbId,
          userId,
          text: trimmed,
        },
      });
      message.id = created.id;
      message.createdAt = created.createdAt.toISOString();
    } catch {
      // In-memory fallback
    }
  }

  for (const to of room.participants.keys()) {
    emitSignal(room, {
      seq: ++room.seq,
      fromUserId: userId,
      toUserId: to,
      kind: "CHAT",
      payload: message,
      createdAt: message.createdAt,
    });
  }

  return message;
}

export async function uploadMeetingFile(
  userId: string,
  roomId: string,
  input: { fileName: string; mimeType: string; buffer: Buffer },
) {
  const room = await resolveRoom(roomId);
  if (room.ended) throw new CallError("This meeting has ended.", 410);
  const participant = participantOrThrow(room, userId);

  const buffer = input.buffer;
  if (!buffer || buffer.length === 0) {
    throw new CallError("Uploaded file cannot be empty.", 400);
  }
  if (buffer.length > MAX_FILE_SIZE_BYTES) {
    throw new CallError("File exceeds the maximum 10 MB limit.", 400);
  }
  if (buffer.length <= ENCRYPTED_FILE_MAGIC.length || !buffer.subarray(0, ENCRYPTED_FILE_MAGIC.length).equals(ENCRYPTED_FILE_MAGIC)) {
    throw new CallError("Meeting files must be end-to-end encrypted before upload.", 400);
  }

  const safeFileName = sanitizeFileName(input.fileName || "file");
  const ext = path.extname(safeFileName).toLowerCase();
  if (DANGEROUS_EXTENSIONS.has(ext)) {
    throw new CallError("Executable and script files cannot be shared.", 400);
  }

  const mimeType = (input.mimeType || "application/octet-stream").trim().toLowerCase().slice(0, 100);
  if (DANGEROUS_MIMES.has(mimeType)) {
    throw new CallError("This file type is not allowed for security reasons.", 400);
  }

  const fileId = randomUUID();
  const uploadsDir = path.resolve(process.cwd(), "uploads", "meetings", room.id);
  fs.mkdirSync(uploadsDir, { recursive: true });
  const diskFileName = `${fileId}-${safeFileName}`;
  const diskPath = path.join(uploadsDir, diskFileName);
  fs.writeFileSync(diskPath, buffer);

  const relativeStorage = path.join("uploads", "meetings", room.id, diskFileName);
  let dbRecordId: string = fileId;
  let createdAt = new Date().toISOString();

  if (room.dbId && prisma?.meetingFile?.create) {
    try {
      const created = await prisma.meetingFile.create({
        data: {
          meetingId: room.dbId,
          uploaderId: userId,
          fileName: safeFileName,
          fileSize: buffer.length,
          mimeType,
          storageUrl: relativeStorage,
        },
      });
      dbRecordId = created.id;
      createdAt = created.createdAt.toISOString();
    } catch {
      // In-memory fallback
    }
  }

  const filePayload = {
    id: dbRecordId,
    meetingId: room.id,
    fileName: safeFileName,
    fileSize: buffer.length,
    mimeType,
    uploaderId: userId,
    uploaderName: participant.name,
    createdAt,
    downloadUrl: `/api/v1/calls/${room.id}/files/${dbRecordId}/download`,
  };

  for (const to of room.participants.keys()) {
    emitSignal(room, {
      seq: ++room.seq,
      fromUserId: userId,
      toUserId: to,
      kind: "FILE_SHARED",
      payload: filePayload,
      createdAt,
    });
  }

  return filePayload;
}

export async function listMeetingFiles(userId: string, roomId: string) {
  const room = await resolveRoom(roomId);
  if (room.ended) throw new CallError("This meeting has ended.", 410);
  participantOrThrow(room, userId);

  if (room.dbId && prisma?.meetingFile?.findMany) {
    try {
      const records = await prisma.meetingFile.findMany({
        where: { meetingId: room.dbId },
        include: { uploader: { select: { id: true, name: true } } },
        orderBy: { createdAt: "desc" },
        take: 100,
      });
      return records.map((r) => ({
        id: r.id,
        meetingId: room.id,
        fileName: r.fileName,
        fileSize: r.fileSize,
        mimeType: r.mimeType,
        uploaderId: r.uploaderId,
        uploaderName: r.uploader.name,
        createdAt: r.createdAt.toISOString(),
        downloadUrl: `/api/v1/calls/${room.id}/files/${r.id}/download`,
      }));
    } catch {
      // In-memory fallback
    }
  }

  return [];
}

export async function getMeetingFileForDownload(userId: string, roomId: string, fileId: string) {
  const room = await resolveRoom(roomId);
  participantOrThrow(room, userId);

  let record: { id: string; fileName: string; fileSize: number; mimeType: string; storageUrl: string } | null = null;
  if (room.dbId && prisma?.meetingFile?.findFirst) {
    try {
      record = await prisma.meetingFile.findFirst({
        where: {
          id: fileId,
          meetingId: room.dbId,
        },
      });
    } catch {
      // Fallback
    }
  }

  if (!record) {
    const uploadsDir = path.resolve(process.cwd(), "uploads", "meetings", room.id);
    if (fs.existsSync(uploadsDir)) {
      const files = fs.readdirSync(uploadsDir);
      const match = files.find((f) => f.startsWith(`${fileId}-`));
      if (match) {
        const fullPath = path.join(uploadsDir, match);
        const stats = fs.statSync(fullPath);
        return {
          filePath: fullPath,
          fileName: match.slice(fileId.length + 1),
          fileSize: stats.size,
          mimeType: "application/octet-stream",
        };
      }
    }
    throw new CallError("Requested meeting file was not found.", 404);
  }

  const uploadsDir = path.resolve(process.cwd(), "uploads", "meetings", room.id);
  const absolutePath = path.resolve(process.cwd(), record.storageUrl);
  const relativeToUploadsDir = path.relative(uploadsDir, absolutePath);
  if (relativeToUploadsDir.startsWith("..") || path.isAbsolute(relativeToUploadsDir)) {
    throw new CallError("Requested meeting file was not found.", 404);
  }
  if (!fs.existsSync(absolutePath)) {
    throw new CallError("File content is unavailable on the server.", 404);
  }

  return {
    filePath: absolutePath,
    fileName: record.fileName,
    fileSize: record.fileSize,
    mimeType: record.mimeType,
  };
}
