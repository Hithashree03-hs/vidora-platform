import fs from "node:fs";
import { z } from "zod";
import type { Response } from "express";
import type { AuthenticatedRequest } from "../middleware/auth.js";
import {
  CallError,
  createMeeting,
  generateParticipantMeetingToken,
  getCallSignals,
  getMeetingChatHistory,
  getMeetingDetails,
  getMeetingFileForDownload,
  getMeetingState,
  hostControl,
  joinMeeting,
  leaveMeeting,
  listMeetingFiles,
  listUserMeetings,
  postMeetingChat,
  resolveCallIceConfig,
  sendCallSignal,
  setParticipantScreenSharing,
  setParticipantState,
  uploadMeetingFile,
  type CallControlAction,
} from "../services/call.service.js";

function fail(res: Response, error: unknown) {
  if (error instanceof CallError) {
    return void res.status(error.statusCode).json({ success: false, message: error.message });
  }
  console.error("Call API error:", error);
  res.status(500).json({ success: false, message: "Unable to process meeting request." });
}

const roomIdSchema = z.string().trim().min(6).max(32).regex(/^[A-Za-z0-9-]+$/u);

export async function createCall(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  const input = z.object({
    title: z.string().trim().min(1).max(120).default("Vidora meeting"),
    description: z.string().trim().max(1000).optional(),
    type: z.enum(["ONE_TO_ONE", "GROUP"]).default("GROUP"),
    maxParticipants: z.number().int().min(2).max(100).optional(),
  }).safeParse(req.body ?? {});

  if (!input.success) {
    return void res.status(400).json({ success: false, message: "Invalid meeting parameters. Title must be 1 to 120 characters." });
  }

  try {
    const data = await createMeeting(req.userId, input.data);
    res.status(201).json({ success: true, data });
  } catch (error) {
    fail(res, error);
  }
}

export async function listCalls(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  try {
    const data = await listUserMeetings(req.userId);
    res.json({ success: true, data });
  } catch (error) {
    fail(res, error);
  }
}

export async function getCallDetails(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  const id = roomIdSchema.safeParse(req.params.roomId);
  if (!id.success) return void res.status(400).json({ success: false, message: "Meeting code is invalid." });
  try {
    const data = await getMeetingDetails(req.userId, id.data);
    res.json({ success: true, data });
  } catch (error) {
    fail(res, error);
  }
}

export async function joinCall(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  const id = roomIdSchema.safeParse(req.params.roomId);
  if (!id.success) return void res.status(400).json({ success: false, message: "Meeting code is invalid." });
  try {
    res.json({ success: true, data: await joinMeeting(req.userId, id.data) });
  } catch (error) {
    fail(res, error);
  }
}

export async function getCallToken(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  const id = roomIdSchema.safeParse(req.params.roomId);
  if (!id.success) return void res.status(400).json({ success: false, message: "Meeting code is invalid." });
  try {
    const data = await generateParticipantMeetingToken(req.userId, id.data);
    res.setHeader("Cache-Control", "no-store");
    res.json({ success: true, data });
  } catch (error) {
    fail(res, error);
  }
}

export async function getCallState(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  const id = roomIdSchema.safeParse(req.params.roomId);
  if (!id.success) return void res.status(400).json({ success: false, message: "Meeting code is invalid." });
  try {
    res.json({ success: true, data: getMeetingState(req.userId, id.data) });
  } catch (error) {
    fail(res, error);
  }
}

export async function getCallIceConfiguration(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  const id = roomIdSchema.safeParse(req.params.roomId);
  if (!id.success) return void res.status(400).json({ success: false, message: "Meeting code is invalid." });
  try {
    res.setHeader("Cache-Control", "no-store");
    res.json({ success: true, data: await resolveCallIceConfig(req.userId, id.data) });
  } catch (error) {
    fail(res, error);
  }
}

export async function getSignals(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  const id = roomIdSchema.safeParse(req.params.roomId);
  const after = z.coerce.number().int().nonnegative().default(0).safeParse(req.query.after ?? 0);
  if (!id.success || !after.success) return void res.status(400).json({ success: false, message: "Meeting code or signal cursor is invalid." });
  try {
    res.json({ success: true, data: getCallSignals(req.userId, id.data, after.data) });
  } catch (error) {
    fail(res, error);
  }
}

export async function postSignal(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  const id = roomIdSchema.safeParse(req.params.roomId);
  const input = z.object({ toUserId: z.string().min(1).max(100), kind: z.string().min(1).max(40), payload: z.unknown() }).safeParse(req.body);
  if (!id.success || !input.success) return void res.status(400).json({ success: false, message: "Signal details are invalid." });
  try {
    res.json({ success: true, data: sendCallSignal(req.userId, id.data, input.data.toUserId, input.data.kind, input.data.payload) });
  } catch (error) {
    fail(res, error);
  }
}

export async function updateCallState(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  const id = roomIdSchema.safeParse(req.params.roomId);
  const input = z.object({ handRaised: z.boolean().optional(), muted: z.boolean().optional(), cameraOff: z.boolean().optional() }).safeParse(req.body);
  if (!id.success || !input.success) return void res.status(400).json({ success: false, message: "Participant state is invalid." });
  try {
    res.json({ success: true, data: setParticipantState(req.userId, id.data, input.data) });
  } catch (error) {
    fail(res, error);
  }
}

export async function updateScreenSharing(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  const id = roomIdSchema.safeParse(req.params.roomId);
  const input = z.object({ sharing: z.boolean() }).safeParse(req.body);
  if (!id.success || !input.success) return void res.status(400).json({ success: false, message: "Screen-sharing state is invalid." });
  try {
    res.json({ success: true, data: setParticipantScreenSharing(req.userId, id.data, input.data.sharing) });
  } catch (error) {
    fail(res, error);
  }
}

export async function controlCall(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  const id = roomIdSchema.safeParse(req.params.roomId);
  const input = z.object({
    action: z.enum([
      "LOCK",
      "UNLOCK",
      "REMOVE",
      "END",
      "CANCEL",
      "ASSIGN_COHOST",
      "REVOKE_COHOST",
      "RESTRICT_CHAT",
      "ALLOW_CHAT",
      "RESTRICT_SCREEN_SHARING",
      "ALLOW_SCREEN_SHARING",
      "MUTE_PARTICIPANT",
    ]),
    targetUserId: z.string().optional(),
  }).safeParse(req.body);

  if (!id.success || !input.success) {
    return void res.status(400).json({ success: false, message: "Meeting control request is invalid." });
  }

  try {
    res.json({
      success: true,
      data: await hostControl(req.userId, id.data, input.data.action as CallControlAction, input.data.targetUserId),
    });
  } catch (error) {
    fail(res, error);
  }
}

export async function leaveCall(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  const id = roomIdSchema.safeParse(req.params.roomId);
  const body = z.object({ reason: z.string().trim().max(32).optional() }).safeParse(req.body ?? {});
  if (!id.success) return void res.status(400).json({ success: false, message: "Meeting code is invalid." });
  try {
    const reason = body.success ? body.data.reason : undefined;
    res.json({ success: true, data: await leaveMeeting(req.userId, id.data, reason) });
  } catch (error) {
    fail(res, error);
  }
}

export async function getCallChat(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  const id = roomIdSchema.safeParse(req.params.roomId);
  if (!id.success) return void res.status(400).json({ success: false, message: "Meeting code is invalid." });
  try {
    const data = await getMeetingChatHistory(req.userId, id.data);
    res.json({ success: true, data });
  } catch (error) {
    fail(res, error);
  }
}

export async function postCallChat(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  const id = roomIdSchema.safeParse(req.params.roomId);
  const input = z.object({
    text: z.string().min(1).max(6000).refine((text) => text.startsWith("enc:v1:")),
  }).safeParse(req.body);
  if (!id.success || !input.success) {
    return void res.status(400).json({ success: false, message: "Chat text must be end-to-end encrypted and no longer than 1,000 characters." });
  }
  try {
    const data = await postMeetingChat(req.userId, id.data, input.data.text);
    res.status(201).json({ success: true, data });
  } catch (error) {
    fail(res, error);
  }
}

export async function listCallFiles(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  const id = roomIdSchema.safeParse(req.params.roomId);
  if (!id.success) return void res.status(400).json({ success: false, message: "Meeting code is invalid." });
  try {
    const data = await listMeetingFiles(req.userId, id.data);
    res.json({ success: true, data });
  } catch (error) {
    fail(res, error);
  }
}

export async function uploadCallFile(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  const id = roomIdSchema.safeParse(req.params.roomId);
  if (!id.success) return void res.status(400).json({ success: false, message: "Meeting code is invalid." });

  let fileName = "";
  let mimeType = "application/octet-stream";
  let buffer: Buffer;

  if (req.body && typeof req.body === "object" && "fileData" in req.body) {
    const parsed = z.object({
      fileName: z.string().min(1).max(255),
      mimeType: z.string().max(100).default("application/octet-stream"),
      fileData: z.string().min(1),
    }).safeParse(req.body);
    if (!parsed.success) {
      return void res.status(400).json({ success: false, message: "Invalid file upload format. fileName and base64 fileData required." });
    }
    fileName = parsed.data.fileName;
    mimeType = parsed.data.mimeType;
    try {
      buffer = Buffer.from(parsed.data.fileData, "base64");
    } catch {
      return void res.status(400).json({ success: false, message: "Invalid base64 encoded file data." });
    }
  } else if (Buffer.isBuffer(req.body)) {
    buffer = req.body;
    fileName = (req.headers["x-file-name"] as string) || "uploaded-file";
    mimeType = (req.headers["content-type"] as string) || "application/octet-stream";
  } else {
    return void res.status(400).json({ success: false, message: "Provide file content as base64 in JSON or raw binary." });
  }

  try {
    const data = await uploadMeetingFile(req.userId, id.data, { fileName, mimeType, buffer });
    res.status(201).json({ success: true, data });
  } catch (error) {
    fail(res, error);
  }
}

export async function downloadCallFile(req: AuthenticatedRequest, res: Response) {
  if (!req.userId) return void res.status(401).json({ success: false, message: "Authentication required." });
  const id = roomIdSchema.safeParse(req.params.roomId);
  const fileId = req.params.fileId;
  if (!id.success || !fileId || typeof fileId !== "string") {
    return void res.status(400).json({ success: false, message: "Meeting code or fileId is invalid." });
  }

  try {
    const fileInfo = await getMeetingFileForDownload(req.userId, id.data, fileId);
    res.setHeader("Content-Type", fileInfo.mimeType || "application/octet-stream");
    res.setHeader("Content-Length", fileInfo.fileSize);
    res.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(fileInfo.fileName)}"`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    const stream = fs.createReadStream(fileInfo.filePath);
    stream.on("error", (streamErr) => {
      if (!res.headersSent) {
        fail(res, new CallError("File content is unavailable on the server.", 404));
      } else {
        res.destroy(streamErr);
      }
    });
    stream.pipe(res);
  } catch (error) {
    fail(res, error);
  }
}
