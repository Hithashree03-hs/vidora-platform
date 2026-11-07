import { createHmac, randomUUID } from "node:crypto";
import prisma from "../config/prisma.js";

type Participant = { userId: string; name: string; joinedAt: string; handRaised: boolean; muted: boolean; cameraOff: boolean };
type Signal = { seq: number; fromUserId: string; toUserId: string; kind: string; payload: unknown; createdAt: string };
type ChatMessage = { id: string; userId: string; name: string; text: string; createdAt: string };
type Room = { id: string; title: string; hostId: string; createdAt: number; locked: boolean; ended: boolean; endedAt: number | null; removedUsers: Set<string>; coHostUserIds: Set<string>; chatRestricted: boolean; screenSharingRestricted: boolean; screenSharingUsers: Set<string>; participants: Map<string, Participant>; lastSeenAt: Map<string, number>; signals: Signal[]; chat: ChatMessage[]; seq: number };
const rooms = new Map<string, Room>();
const ROOM_LIFETIME_MS = 6 * 60 * 60_000;
const ENDED_ROOM_GRACE_MS = 60_000;
const DEFAULT_PARTICIPANT_TIMEOUT_MS = 60_000;
const MIN_PARTICIPANT_TIMEOUT_MS = 30_000;
const TURN_CREDENTIAL_TTL_SECONDS = 60 * 60;

function participantTimeoutMs() {
  const configured = Number(process.env.CALL_PARTICIPANT_TIMEOUT_MS);
  return Number.isSafeInteger(configured) && configured >= MIN_PARTICIPANT_TIMEOUT_MS && configured <= ROOM_LIFETIME_MS
    ? configured
    : DEFAULT_PARTICIPANT_TIMEOUT_MS;
}

export class CallError extends Error {
  constructor(message: string, public readonly statusCode: number) { super(message); this.name = "CallError"; }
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
      room.coHostUserIds.delete(userId);
      room.screenSharingUsers.delete(userId);
      broadcast(room, userId, "PARTICIPANT_LEFT", { userId, reason: "STALE" });
      transferHost(room, userId);
    }
  }
}

function roomOrThrow(id: string) {
  cleanupRooms();
  const room = rooms.get(id);
  if (!room) {
    rooms.delete(id);
    throw new CallError("Meeting not found or expired.", 404);
  }
  return room;
}

function participantOrThrow(room: Room, userId: string) {
  const participant = room.participants.get(userId);
  if (!participant) throw new CallError("Join this meeting first.", 403);
  room.lastSeenAt.set(userId, Date.now());
  return participant;
}

function participantList(room: Room) { return [...room.participants.values()]; }
function isModerator(room: Room, userId: string) { return room.hostId === userId || room.coHostUserIds.has(userId); }
function controlState(room: Room) {
  return { locked: room.locked, chatRestricted: room.chatRestricted, screenSharingRestricted: room.screenSharingRestricted, coHostUserIds: [...room.coHostUserIds], screenSharingUserIds: [...room.screenSharingUsers] };
}

function transferHost(room: Room, departingUserId: string) {
  if (room.hostId !== departingUserId || !room.participants.size) return;
  const nextHostId = [...room.participants.keys()].find((userId) => room.coHostUserIds.has(userId))
    ?? room.participants.keys().next().value as string;
  room.hostId = nextHostId;
  room.coHostUserIds.delete(nextHostId);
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
    room.signals.push({ seq: ++room.seq, fromUserId: userId, toUserId, kind: "SCREEN_STATE", payload: { userId, sharing }, createdAt: new Date().toISOString() });
  }
  return { sharing, ...controlState(room) };
}

export async function createMeeting(userId: string, title: string) {
  cleanupRooms();
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { name: true } });
  if (!user) throw new CallError("User not found.", 404);
  const id = randomUUID().replace(/-/gu, "").slice(0, 12).toUpperCase();
  const participant: Participant = { userId, name: user.name, joinedAt: new Date().toISOString(), handRaised: false, muted: false, cameraOff: false };
  const now = Date.now();
  const room: Room = { id, title, hostId: userId, createdAt: now, locked: false, ended: false, endedAt: null, removedUsers: new Set(), coHostUserIds: new Set(), chatRestricted: false, screenSharingRestricted: false, screenSharingUsers: new Set(), participants: new Map([[userId, participant]]), lastSeenAt: new Map([[userId, now]]), signals: [], chat: [], seq: 0 };
  rooms.set(id, room);
  return { id, title, hostId: userId, startedAt: room.createdAt, participants: participantList(room), host: true, ...controlState(room), signalCursor: room.seq };
}

export async function joinMeeting(userId: string, id: string) {
  const room = roomOrThrow(id.toUpperCase());
  if (room.ended) throw new CallError("This meeting has ended.", 410);
  const existing = room.participants.get(userId);
  if (existing) {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { name: true } });
    if (!user) throw new CallError("User not found.", 404);
    const refreshed: Participant = { ...existing, name: user.name, joinedAt: new Date().toISOString(), handRaised: false, muted: false, cameraOff: false };
    room.participants.set(userId, refreshed);
    room.lastSeenAt.set(userId, Date.now());
    broadcast(room, userId, "PARTICIPANT_JOINED", { userId, name: user.name, rejoined: true });
    return { id: room.id, title: room.title, hostId: room.hostId, startedAt: room.createdAt, participants: participantList(room), host: room.hostId === userId, chat: room.chat, ...controlState(room), signalCursor: room.seq };
  }
  if (room.removedUsers.has(userId)) throw new CallError("You were removed from this meeting.", 403);
  if (room.locked && room.hostId !== userId) throw new CallError("The host locked this meeting.", 403);
  if (room.participants.size >= 8) throw new CallError("This meeting has reached its 8 participant limit.", 409);
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { name: true } });
  if (!user) throw new CallError("User not found.", 404);
  if (room.participants.size === 0 && room.hostId !== userId) room.hostId = userId;
  room.participants.set(userId, { userId, name: user.name, joinedAt: new Date().toISOString(), handRaised: false, muted: false, cameraOff: false });
  room.lastSeenAt.set(userId, Date.now());
  broadcast(room, userId, "PARTICIPANT_JOINED", { userId, name: user.name });
  return { id: room.id, title: room.title, hostId: room.hostId, startedAt: room.createdAt, participants: participantList(room), host: room.hostId === userId, chat: room.chat, ...controlState(room), signalCursor: room.seq };
}

function broadcast(room: Room, fromUserId: string, kind: string, payload: unknown) {
  for (const toUserId of room.participants.keys()) {
    if (toUserId === fromUserId) continue;
    room.signals.push({ seq: ++room.seq, fromUserId, toUserId, kind, payload, createdAt: new Date().toISOString() });
  }
}

export function sendCallSignal(userId: string, roomId: string, toUserId: string, kind: string, payload: unknown) {
  const room = roomOrThrow(roomId.toUpperCase());
  if (room.ended) throw new CallError("This meeting has ended.", 410);
  participantOrThrow(room, userId);
  if (!room.participants.has(toUserId) || toUserId === userId) throw new CallError("Signal recipient is not in this meeting.", 404);
  if (!["OFFER", "ANSWER", "ICE", "CHAT", "HAND_RAISED", "MUTE_REQUEST", "CAMERA_STATE", "SCREEN_STATE"].includes(kind)) throw new CallError("Unsupported meeting signal.", 400);
  if (kind === "MUTE_REQUEST" && !isModerator(room, userId)) {
    throw new CallError("Only the host or a co-host can request that a participant mute.", 403);
  }
  if (kind === "SCREEN_STATE") {
    const sharing = typeof payload === "object" && payload !== null && "sharing" in payload ? (payload as { sharing: unknown }).sharing : null;
    if (typeof sharing !== "boolean") throw new CallError("Screen-sharing state is invalid.", 400);
    return setScreenShareState(room, userId, sharing);
  }
  if (kind === "CHAT") {
    if (room.chatRestricted && !isModerator(room, userId)) {
      throw new CallError("The host has disabled participant chat in this meeting.", 403);
    }
    const text = typeof payload === "object" && payload !== null && "text" in payload ? (payload as { text: unknown }).text : null;
    if (typeof text !== "string" || !text.trim() || text.length > 1000) throw new CallError("Chat messages must be between 1 and 1,000 characters.", 400);
    const participant = participantOrThrow(room, userId);
    const message = { id: randomUUID(), userId, name: participant.name, text: text.trim(), createdAt: new Date().toISOString() };
    room.chat.push(message);
    room.chat = room.chat.slice(-200);
    for (const to of room.participants.keys()) room.signals.push({ seq: ++room.seq, fromUserId: userId, toUserId: to, kind: "CHAT", payload: message, createdAt: message.createdAt });
    return { sent: true };
  }
  room.signals.push({ seq: ++room.seq, fromUserId: userId, toUserId, kind, payload, createdAt: new Date().toISOString() });
  return { sent: true };
}

export function getCallSignals(userId: string, roomId: string, after: number) {
  const room = roomOrThrow(roomId.toUpperCase());
  if (!room.participants.has(userId)) {
    const removed = room.signals.filter((signal) => signal.toUserId === userId && signal.kind === "REMOVED" && signal.seq > after);
    if (removed.length) return removed.slice(0, 100);
    throw new CallError("Join this meeting first.", 403);
  }
  // The authenticated long-poll is also the participant lease heartbeat.
  room.lastSeenAt.set(userId, Date.now());
  return room.signals.filter((signal) => signal.toUserId === userId && signal.seq > after).slice(0, 100);
}

export function getMeetingState(userId: string, roomId: string) {
  const room = roomOrThrow(roomId.toUpperCase());
  if (room.ended) throw new CallError("This meeting has ended.", 410);
  participantOrThrow(room, userId);
  return { id: room.id, title: room.title, hostId: room.hostId, startedAt: room.createdAt, host: room.hostId === userId, participants: participantList(room), chat: room.chat, ...controlState(room) };
}

/**
 * Returns room-authorized ICE servers. TURN credentials use coturn's
 * time-limited shared-secret REST format and are never read from VITE config.
 */
export function getCallIceConfig(userId: string, roomId: string) {
  const room = roomOrThrow(roomId.toUpperCase());
  if (room.ended) throw new CallError("This meeting has ended.", 410);
  participantOrThrow(room, userId);

  const configuredStun = process.env.CALL_STUN_URL?.trim() ?? "";
  const stunUrl = /^stuns?:[^\s,]+$/iu.test(configuredStun) ? configuredStun : "stun:stun.l.google.com:19302";
  const iceServers: Array<{ urls: string | string[]; username?: string; credential?: string }> = [{ urls: stunUrl }];
  const turnUrls = (process.env.TURN_URLS ?? "").split(",").map((url) => url.trim()).filter((url) => /^turns?:[^\s,@]+$/iu.test(url));
  const sharedSecret = process.env.TURN_SHARED_SECRET;

  if (turnUrls.length && sharedSecret && sharedSecret.length >= 32) {
    const expiresAt = Math.floor(Date.now() / 1000) + TURN_CREDENTIAL_TTL_SECONDS;
    const username = `${expiresAt}:${userId}`;
    const credential = createHmac("sha1", sharedSecret).update(username).digest("base64");
    iceServers.push({ urls: turnUrls, username, credential });
  }
  return { iceServers };
}

export function setParticipantState(userId: string, roomId: string, patch: { handRaised?: boolean; muted?: boolean; cameraOff?: boolean }) {
  const room = roomOrThrow(roomId.toUpperCase());
  if (room.ended) throw new CallError("This meeting has ended.", 410);
  const participant = participantOrThrow(room, userId);
  Object.assign(participant, patch);
  broadcast(room, userId, "PARTICIPANT_STATE", participant);
  return participant;
}

export type CallControlAction = "LOCK" | "UNLOCK" | "REMOVE" | "END" | "ASSIGN_COHOST" | "REVOKE_COHOST" | "RESTRICT_CHAT" | "ALLOW_CHAT" | "RESTRICT_SCREEN_SHARING" | "ALLOW_SCREEN_SHARING";

export function hostControl(userId: string, roomId: string, action: CallControlAction, targetUserId?: string) {
  const room = roomOrThrow(roomId.toUpperCase());
  if (room.ended) throw new CallError("This meeting has ended.", 410);
  participantOrThrow(room, userId);
  const hostOnlyAction = ["LOCK", "UNLOCK", "REMOVE", "END", "ASSIGN_COHOST", "REVOKE_COHOST"].includes(action);
  const restrictionAction = ["RESTRICT_CHAT", "ALLOW_CHAT", "RESTRICT_SCREEN_SHARING", "ALLOW_SCREEN_SHARING"].includes(action);
  if (hostOnlyAction && room.hostId !== userId) throw new CallError("Only the host can manage this meeting.", 403);
  if (restrictionAction && !isModerator(room, userId)) throw new CallError("Only the host or a co-host can change participant restrictions.", 403);
  if (action === "LOCK") room.locked = true;
  if (action === "UNLOCK") room.locked = false;
  if (action === "ASSIGN_COHOST" || action === "REVOKE_COHOST") {
    if (!targetUserId || targetUserId === room.hostId || !room.participants.has(targetUserId)) throw new CallError("Choose another participant in this meeting.", 404);
    if (action === "ASSIGN_COHOST") room.coHostUserIds.add(targetUserId);
    else {
      room.coHostUserIds.delete(targetUserId);
      if (room.screenSharingRestricted && room.screenSharingUsers.delete(targetUserId)) {
        room.signals.push({ seq: ++room.seq, fromUserId: userId, toUserId: targetUserId, kind: "SCREEN_SHARE_STOP", payload: {}, createdAt: new Date().toISOString() });
      }
    }
  }
  if (action === "RESTRICT_CHAT") room.chatRestricted = true;
  if (action === "ALLOW_CHAT") room.chatRestricted = false;
  if (action === "RESTRICT_SCREEN_SHARING") {
    room.screenSharingRestricted = true;
    for (const sharerId of [...room.screenSharingUsers]) {
      if (isModerator(room, sharerId)) continue;
      room.screenSharingUsers.delete(sharerId);
      room.signals.push({ seq: ++room.seq, fromUserId: userId, toUserId: sharerId, kind: "SCREEN_SHARE_STOP", payload: {}, createdAt: new Date().toISOString() });
    }
  }
  if (action === "ALLOW_SCREEN_SHARING") room.screenSharingRestricted = false;
  if (action === "REMOVE" && targetUserId) {
    if (!room.participants.has(targetUserId) || targetUserId === room.hostId) throw new CallError("Participant not found.", 404);
    room.signals.push({ seq: ++room.seq, fromUserId: userId, toUserId: targetUserId, kind: "REMOVED", payload: {}, createdAt: new Date().toISOString() });
    room.participants.delete(targetUserId);
    room.lastSeenAt.delete(targetUserId);
    room.coHostUserIds.delete(targetUserId);
    room.screenSharingUsers.delete(targetUserId);
    room.removedUsers.add(targetUserId);
    for (const toUserId of room.participants.keys()) {
      if (toUserId === userId) continue;
      room.signals.push({ seq: ++room.seq, fromUserId: targetUserId, toUserId, kind: "PARTICIPANT_LEFT", payload: { userId: targetUserId }, createdAt: new Date().toISOString() });
    }
  }
  if (action === "END") {
    broadcast(room, userId, "MEETING_ENDED", {});
    room.ended = true;
    room.endedAt = Date.now();
    const timer = setTimeout(() => {
      if (rooms.get(room.id) === room) rooms.delete(room.id);
    }, ENDED_ROOM_GRACE_MS);
    timer.unref?.();
  }
  return controlState(room);
}

export function setParticipantScreenSharing(userId: string, roomId: string, sharing: boolean) {
  const room = roomOrThrow(roomId.toUpperCase());
  if (room.ended) throw new CallError("This meeting has ended.", 410);
  participantOrThrow(room, userId);
  return setScreenShareState(room, userId, sharing);
}

export function leaveMeeting(userId: string, roomId: string) {
  const room = roomOrThrow(roomId.toUpperCase());
  participantOrThrow(room, userId);
  room.participants.delete(userId);
  room.lastSeenAt.delete(userId);
  room.coHostUserIds.delete(userId);
  room.screenSharingUsers.delete(userId);
  broadcast(room, userId, "PARTICIPANT_LEFT", { userId });
  if (!room.participants.size) rooms.delete(room.id);
  else transferHost(room, userId);
  return { left: true };
}
