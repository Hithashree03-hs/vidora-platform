import { z } from "zod";
import type { Response } from "express";
import type { AuthenticatedRequest } from "../middleware/auth.js";
import { CallError, createMeeting, getCallIceConfig, getCallSignals, getMeetingState, hostControl, joinMeeting, leaveMeeting, sendCallSignal, setParticipantScreenSharing, setParticipantState } from "../services/call.service.js";

function fail(res: Response, error: unknown) {
  if (error instanceof CallError) return void res.status(error.statusCode).json({ success: false, message: error.message });
  console.error("Call API error:", error);
  res.status(500).json({ success: false, message: "Unable to process meeting request." });
}
const roomIdSchema = z.string().trim().min(6).max(32).regex(/^[A-Za-z0-9]+$/u);

export async function createCall(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  const input = z.object({ title: z.string().trim().min(1).max(120).default("Vidora meeting") }).safeParse(req.body ?? {});
  if (!input.success) return void res.status(400).json({ success: false, message: "Meeting title must be 1 to 120 characters." });
  try { res.status(201).json({ success: true, data: await createMeeting(req.userId, input.data.title) }); }
  catch (error) { fail(res, error); }
}

export async function joinCall(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  const id = roomIdSchema.safeParse(req.params.roomId);
  if (!id.success) return void res.status(400).json({ success: false, message: "Meeting code is invalid." });
  try { res.json({ success: true, data: await joinMeeting(req.userId, id.data) }); }
  catch (error) { fail(res, error); }
}

export async function getCallState(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  const id = roomIdSchema.safeParse(req.params.roomId);
  if (!id.success) return void res.status(400).json({ success: false, message: "Meeting code is invalid." });
  try { res.json({ success: true, data: getMeetingState(req.userId, id.data) }); }
  catch (error) { fail(res, error); }
}

export async function getCallIceConfiguration(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  const id = roomIdSchema.safeParse(req.params.roomId);
  if (!id.success) return void res.status(400).json({ success: false, message: "Meeting code is invalid." });
  try { res.json({ success: true, data: getCallIceConfig(req.userId, id.data) }); }
  catch (error) { fail(res, error); }
}

export async function getSignals(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  const id = roomIdSchema.safeParse(req.params.roomId);
  const after = z.coerce.number().int().nonnegative().default(0).safeParse(req.query.after ?? 0);
  if (!id.success || !after.success) return void res.status(400).json({ success: false, message: "Meeting code or signal cursor is invalid." });
  try { res.json({ success: true, data: getCallSignals(req.userId, id.data, after.data) }); }
  catch (error) { fail(res, error); }
}

export async function postSignal(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  const id = roomIdSchema.safeParse(req.params.roomId);
  const input = z.object({ toUserId: z.string().min(1).max(100), kind: z.string().min(1).max(40), payload: z.unknown() }).safeParse(req.body);
  if (!id.success || !input.success) return void res.status(400).json({ success: false, message: "Signal details are invalid." });
  try { res.json({ success: true, data: sendCallSignal(req.userId, id.data, input.data.toUserId, input.data.kind, input.data.payload) }); }
  catch (error) { fail(res, error); }
}

export async function updateCallState(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  const id = roomIdSchema.safeParse(req.params.roomId);
  const input = z.object({ handRaised: z.boolean().optional(), muted: z.boolean().optional(), cameraOff: z.boolean().optional() }).safeParse(req.body);
  if (!id.success || !input.success) return void res.status(400).json({ success: false, message: "Participant state is invalid." });
  try { res.json({ success: true, data: setParticipantState(req.userId, id.data, input.data) }); }
  catch (error) { fail(res, error); }
}

export async function updateScreenSharing(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  const id = roomIdSchema.safeParse(req.params.roomId);
  const input = z.object({ sharing: z.boolean() }).safeParse(req.body);
  if (!id.success || !input.success) return void res.status(400).json({ success: false, message: "Screen-sharing state is invalid." });
  try { res.json({ success: true, data: setParticipantScreenSharing(req.userId, id.data, input.data.sharing) }); }
  catch (error) { fail(res, error); }
}

export async function controlCall(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  const id = roomIdSchema.safeParse(req.params.roomId);
  const input = z.object({ action: z.enum(["LOCK", "UNLOCK", "REMOVE", "END", "ASSIGN_COHOST", "REVOKE_COHOST", "RESTRICT_CHAT", "ALLOW_CHAT", "RESTRICT_SCREEN_SHARING", "ALLOW_SCREEN_SHARING"]), targetUserId: z.string().optional() }).safeParse(req.body);
  if (!id.success || !input.success) return void res.status(400).json({ success: false, message: "Meeting control request is invalid." });
  try { res.json({ success: true, data: hostControl(req.userId, id.data, input.data.action, input.data.targetUserId) }); }
  catch (error) { fail(res, error); }
}

export async function leaveCall(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  const id = roomIdSchema.safeParse(req.params.roomId);
  if (!id.success) return void res.status(400).json({ success: false, message: "Meeting code is invalid." });
  try { res.json({ success: true, data: leaveMeeting(req.userId, id.data) }); }
  catch (error) { fail(res, error); }
}
